// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The WORKLIST SCAN itself (orders.ts), straight at `openOrdersScan` rather than through prep_list.
//
// Each case here pins a defect the scan actually shipped with, and the pins are deliberately at
// this level because they are about what the scan ASKS Shopify and what it does with a Shopify
// answer it does not like: the queue's definition (which fulfillment states are shipping work), the
// fail-soft rule (a read failure returns the cached rows, never an empty queue), the row-scoped
// read's parity with the list read, the pending-proforma re-key, money scaling, anchor determinism
// and the untrusted order number that reaches a Shopify search query.

import { describe, expect, it } from "bun:test"
import type { BoxtalToolCtx, CrossAppEnvelope } from "./ctx"
import { orderKeyForShopifyOrder } from "./order-state"
import {
  customerShippingFromHit,
  lineItemsFromHit,
  lookupOrderForPrefill,
  OPEN_ORDER_FULFILLMENT_VALUES,
  OPEN_ORDERS_QUERY,
  type OrderDocumentLink,
  openOrdersScan,
  pickGoodsInvoice,
  salesChannelOfTags,
} from "./orders"
import { prepSync } from "./prep"
import { createMockDb } from "./test-db"

interface OrderFixture {
  order_id: string
  name?: string
  customer?: string
  email?: string
  fulfillmentStatus?: string
  financialStatus?: string | null
  cancelledAt?: string | null
  currency?: string
  totalAmount?: string | number
  createdAt?: string
  tags?: string[]
  note?: string | null
  /** Shopify's order-level requiresShipping (undefined: absent from the hit). */
  requiresShipping?: boolean
  lineItems?: Array<Record<string, unknown>>
}

function hitFor(o: OrderFixture): Record<string, unknown> {
  return {
    id: `gid://shopify/Order/${o.order_id}`,
    name: o.name ?? `#${o.order_id}`,
    title: o.name ?? `#${o.order_id}`,
    currency: o.currency ?? "EUR",
    attributes: {
      tags: o.tags ?? [],
      note: o.note ?? null,
      financialStatus: o.financialStatus === undefined ? "PAID" : o.financialStatus,
      fulfillmentStatus: o.fulfillmentStatus ?? "UNFULFILLED",
      cancelledAt: o.cancelledAt ?? null,
      createdAt: o.createdAt ?? "2026-08-01T10:00:00.000Z",
      totalAmount: o.totalAmount ?? "100.00",
      shippingCountryCode: "FR",
      shippingAddress1: "12 rue de la Paix",
      shippingCity: "Paris",
      shippingZip: "75002",
      customer: { displayName: o.customer ?? "Customer", email: o.email ?? "buyer@example.com" },
      ...(o.requiresShipping !== undefined ? { requiresShipping: o.requiresShipping } : {}),
      lineItems: o.lineItems ?? [],
    },
  }
}

/** Which `fulfillment_status` search term matches which displayFulfillmentStatus (shopify.dev). */
const TERM_MATCHES: Record<string, Set<string>> = {
  unfulfilled: new Set(["UNFULFILLED"]),
  unshipped: new Set(["UNFULFILLED", "PARTIALLY_FULFILLED", "IN_PROGRESS", "PENDING_FULFILLMENT"]),
  partial: new Set(["PARTIALLY_FULFILLED"]),
  on_hold: new Set(["ON_HOLD"]),
  scheduled: new Set(["SCHEDULED"]),
  request_declined: new Set(["REQUEST_DECLINED"]),
  fulfilled: new Set(["FULFILLED"]),
  shipped: new Set(["FULFILLED"]),
}

interface ScanCtxOpts {
  orders?: OrderFixture[]
  seed?: Record<string, Array<Record<string, unknown>>>
  /** Documents per numeric order id. */
  documents?: Record<string, OrderDocumentLink[]>
  ordersSearchError?: string
  ordersGetError?: string
  /** Order ids Shopify answers about with a null result (the order is gone). */
  ordersGetAbsent?: string[]
  issuedProformas?: Array<Record<string, unknown>>
  /** The order detail's priced lines (orders_get `lineItems`), per order id. */
  detailLines?: Record<string, Array<Record<string, unknown>>>
  /** orders_get `taxesIncluded` per order id (absent: Shopify did not say). */
  detailTaxesIncluded?: Record<string, boolean>
  /** What invoicing answers to a proforma issue. */
  proformaIssue?: CrossAppEnvelope
}

function makeCtx(opts: ScanCtxOpts = {}): {
  ctx: BoxtalToolCtx
  db: ReturnType<typeof createMockDb>
  calls: Array<{ target: string; args: unknown }>
} {
  const db = createMockDb({ seed: opts.seed ?? {} })
  const calls: Array<{ target: string; args: unknown }> = []
  const byId = new Map((opts.orders ?? []).map((o) => [o.order_id, o] as const))
  const executeTool = async (target: string, rawArgs: unknown): Promise<CrossAppEnvelope> => {
    calls.push({ target, args: rawArgs })
    const args = (typeof rawArgs === "string" ? {} : rawArgs) as Record<string, unknown>
    if (target === "shopify:orders_search") {
      if (opts.ordersSearchError) {
        return { status: "error", error: { code: "upstream", message: opts.ordersSearchError } }
      }
      const query = String(args.query ?? "")
      const wanted = [...query.matchAll(/fulfillment_status:([a-z_]+)/g)].map((m) => m[1]!)
      const nameTerm = /name:"?(#[0-9]+)"?/.exec(query)?.[1] ?? null
      const results = (opts.orders ?? [])
        .filter((o) => {
          if (nameTerm) return (o.name ?? `#${o.order_id}`) === nameTerm
          if (wanted.length > 0) {
            const status = o.fulfillmentStatus ?? "UNFULFILLED"
            if (!wanted.some((t) => TERM_MATCHES[t]?.has(status))) return false
          }
          if (query.includes("status:open") && o.cancelledAt) return false
          return true
        })
        .map(hitFor)
      return { status: "completed", result: { results, nextCursor: null } }
    }
    if (target === "shopify:orders_get") {
      if (opts.ordersGetError) {
        return { status: "error", error: { code: "upstream", message: opts.ordersGetError } }
      }
      const id = String(args.id ?? "").replace(/^.*\//, "")
      if (opts.ordersGetAbsent?.includes(id)) return { status: "completed", result: null }
      const found = byId.get(id)
      const lines = opts.detailLines?.[id]
      return {
        status: "completed",
        result: found
          ? {
              ...hitFor(found),
              ...(lines ? { lineItems: lines } : {}),
              ...(opts.detailTaxesIncluded?.[id] !== undefined
                ? { taxesIncluded: opts.detailTaxesIncluded[id] }
                : {}),
            }
          : null,
      }
    }
    if (target === "invoicing:documents_for_orders") {
      const ids = (args.shopify_order_ids as string[] | undefined) ?? []
      const links = ids.flatMap((id) => opts.documents?.[id] ?? [])
      return { status: "completed", result: { links } }
    }
    if (target === "invoicing:settings_issuer_profile_list") {
      return { status: "completed", result: { items: [{ id: "issuer-1" }] } }
    }
    if (target === "invoicing:proforma_create_and_issue" && opts.proformaIssue) {
      return opts.proformaIssue
    }
    if (target === "invoicing:documents_search") {
      return { status: "completed", result: { results: opts.issuedProformas ?? [] } }
    }
    return { status: "error", error: { code: "unmocked", message: `no stub for ${target}` } }
  }
  return {
    ctx: {
      orgId: "org-1",
      db,
      fetch: (async () => ({ status: 200, headers: {}, body: "{}" })) as never,
      connections: {},
      config: { get: async () => null, has: async () => false },
      executeTool,
    } as unknown as BoxtalToolCtx,
    db,
    calls,
  }
}

const GOODS = (id: string, number: string, orderId = "5001"): OrderDocumentLink => ({
  shopify_order_id: orderId,
  id,
  number,
  type: "invoice",
  scope: "goods",
  status: "issued",
  payment_status: "paid",
})

describe("the worklist query", () => {
  it("asks for every fulfillment state that still has units to pack, not only UNFULFILLED", () => {
    // fulfillment_status is a DISTINCT-VALUE filter on the real API, so the old single
    // `fulfillment_status:unfulfilled` term provably excluded ON_HOLD, SCHEDULED and
    // PARTIALLY_FULFILLED orders: a Shopify-held order and a half-packed order left the queue.
    expect(OPEN_ORDERS_QUERY).toContain("status:open")
    for (const value of ["unfulfilled", "partial", "on_hold", "scheduled"] as const) {
      expect(OPEN_ORDER_FULFILLMENT_VALUES).toContain(value)
      expect(OPEN_ORDERS_QUERY).toContain(`fulfillment_status:${value}`)
    }
    // Grouped with the documented connectives, so the states are alternatives of ONE open-order set.
    expect(OPEN_ORDERS_QUERY).toBe(
      `status:open AND (${OPEN_ORDER_FULFILLMENT_VALUES.map((v) => `fulfillment_status:${v}`).join(" OR ")})`,
    )
    expect(OPEN_ORDERS_QUERY).not.toContain("fulfillment_status:fulfilled")
  })

  it("lists an ON_HOLD and a PARTIALLY_FULFILLED order, and never a FULFILLED one", async () => {
    const { ctx } = makeCtx({
      orders: [
        { order_id: "5001", fulfillmentStatus: "UNFULFILLED" },
        { order_id: "5002", fulfillmentStatus: "ON_HOLD" },
        { order_id: "5003", fulfillmentStatus: "PARTIALLY_FULFILLED" },
        { order_id: "5004", fulfillmentStatus: "SCHEDULED" },
        { order_id: "5005", fulfillmentStatus: "FULFILLED" },
      ],
    })
    const scan = await openOrdersScan(ctx)
    expect(scan.candidates.map((c) => c.order_key).sort()).toEqual([
      "so:5001",
      "so:5002",
      "so:5003",
      "so:5004",
    ])
  })
})

describe("which orders the worklist keeps", () => {
  const goods = (n: number, shipped = 0) => ({
    sku: "GOODS",
    title: "Instrument",
    quantity: n,
    currentQuantity: n,
    unfulfilledQuantity: n - shipped,
    requiresShipping: true,
  })
  const software = (current: number) => ({
    sku: "SOFT",
    title: "Sound pack",
    quantity: 1,
    currentQuantity: current,
    unfulfilledQuantity: current,
    requiresShipping: false,
  })

  // A refund of the software line must not hide the goods line still to ship.
  it("keeps a partially refunded order whose goods line has not shipped", async () => {
    const { ctx } = makeCtx({
      orders: [
        {
          order_id: "5101",
          financialStatus: "PARTIALLY_REFUNDED",
          requiresShipping: true,
          lineItems: [goods(1), software(0)],
        },
      ],
    })
    const scan = await openOrdersScan(ctx)
    expect(scan.candidates.map((c) => c.order_key)).toEqual(["so:5101"])
    // The row-scoped re-read (orders_get) agrees.
    const scoped = await openOrdersScan(ctx, { order_keys: ["so:5101"] })
    expect(scoped.candidates.map((c) => c.order_key)).toEqual(["so:5101"])
  })

  it("drops a partially refunded order whose goods were refunded", async () => {
    const { ctx } = makeCtx({
      orders: [
        {
          order_id: "5102",
          financialStatus: "PARTIALLY_REFUNDED",
          lineItems: [{ ...goods(1), currentQuantity: 0, unfulfilledQuantity: 0 }, software(1)],
        },
      ],
    })
    expect((await openOrdersScan(ctx)).candidates).toHaveLength(0)
  })

  it("drops a digital-only order and keeps a mixed one", async () => {
    const { ctx } = makeCtx({
      orders: [
        { order_id: "5201", requiresShipping: false, lineItems: [software(1)] },
        { order_id: "5202", requiresShipping: true, lineItems: [goods(1), software(1)] },
        // No order-level flag: every line digital decides.
        { order_id: "5203", lineItems: [software(1), software(1)] },
      ],
    })
    const scan = await openOrdersScan(ctx)
    expect(scan.candidates.map((c) => c.order_key)).toEqual(["so:5202"])
    const scoped = await openOrdersScan(ctx, { order_keys: ["so:5201"] })
    expect(scoped.candidates).toHaveLength(0)
  })
})

describe("the Shopify staff note rides on the row", () => {
  it("maps the search hit's attributes.note onto staff_note, null when the order carries none", async () => {
    const { ctx } = makeCtx({
      orders: [
        { order_id: "5001", note: "Add the free strap, customer asked twice" },
        { order_id: "5002" },
      ],
    })
    const scan = await openOrdersScan(ctx)
    const byKey = new Map(scan.candidates.map((c) => [c.order_key, c]))
    expect(byKey.get("so:5001")!.staff_note).toBe("Add the free strap, customer asked twice")
    expect(byKey.get("so:5002")!.staff_note).toBeNull()
  })

  it("a row asked for by the order's name or gid reads under the order's own id, with its invoice", async () => {
    const { ctx } = makeCtx({
      orders: [{ order_id: "5001", name: "#1042" }],
      documents: { "5001": [GOODS("inv-1", "F-2026-0001")] },
    })
    // orders_get resolves an order by its name as well as by its id.
    const base = ctx.executeTool
    ctx.executeTool = async (target, args) => {
      if (target === "shopify:orders_get" && (args as { id?: string }).id === "#1042") {
        return base(target, { id: "5001" })
      }
      return base(target, args)
    }
    for (const key of ["so:#1042", "so:gid://shopify/Order/5001"]) {
      const scan = await openOrdersScan(ctx, { order_keys: [key] })
      expect(
        scan.candidates.map((c) => c.order_key),
        key,
      ).toEqual(["so:5001"])
      expect(scan.candidates[0]!.anchor_ref, key).toBe("inv-1")
      expect(scan.key_aliases?.get(key)).toBe("so:5001")
    }
  })

  it("a scoped re-read takes the note from orders_get's top-level `note`", async () => {
    const { ctx } = makeCtx({ orders: [{ order_id: "5001" }] })
    // orders_get puts the note at the top level, not under attributes; the fixture only fills
    // attributes.note, so answer this read by hand.
    const base = ctx.executeTool
    ctx.executeTool = async (target, args) => {
      if (target === "shopify:orders_get") {
        return {
          status: "completed",
          result: { id: "gid://shopify/Order/5001", name: "#5001", note: "Ship Friday" },
        }
      }
      return base(target, args)
    }
    const scan = await openOrdersScan(ctx, { order_keys: ["so:5001"] })
    expect(scan.candidates[0]!.staff_note).toBe("Ship Friday")
  })

  it("falls back to the cached note when Shopify cannot be read", async () => {
    const { ctx } = makeCtx({
      ordersSearchError: "Shopify is unreachable",
      seed: {
        prep_meta: [
          {
            id: "m1",
            document_ref: "inv-1",
            shopify_order_id: "5001",
            order_name: "#1042",
            order_tags: [],
            staff_note: "Gift wrap",
            financial_status: "PAID",
            fetched_at: new Date().toISOString(),
          },
        ],
      },
      documents: { "5001": [GOODS("inv-1", "F-2026-0001")] },
    })
    const scan = await openOrdersScan(ctx)
    expect(scan.candidates[0]!.staff_note).toBe("Gift wrap")
  })
})

describe("fail soft: a Shopify read failure never empties the worklist", () => {
  it("returns the CACHED rows plus last_sync_error when orders_search fails", async () => {
    const { ctx } = makeCtx({
      ordersSearchError: "Shopify is unreachable",
      seed: {
        prep_meta: [
          {
            id: "m1",
            document_ref: "inv-1",
            shopify_order_id: "5001",
            order_name: "#1042",
            order_tags: ["dealer"],
            order_created_at: "2026-08-01T10:00:00.000Z",
            financial_status: "PAID",
            fetched_at: new Date().toISOString(),
          },
        ],
      },
      documents: { "5001": [GOODS("inv-1", "F-2026-0001")] },
    })
    const scan = await openOrdersScan(ctx)
    expect(scan.last_sync_error).toBe("Shopify is unreachable")
    // The whole point: the operator's queue is still there, stale and saying so.
    expect(scan.candidates.map((c) => c.order_key)).toEqual(["so:5001"])
    const row = scan.candidates[0]!
    expect(row.order_name).toBe("#1042")
    expect(row.order_tags).toEqual(["dealer"])
    expect(row.anchor_ref).toBe("inv-1")
  })

  it("does not resurrect a cached row that is refunded, cancelled or long stale", async () => {
    const old = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString()
    const { ctx } = makeCtx({
      ordersSearchError: "Shopify is unreachable",
      seed: {
        prep_meta: [
          {
            id: "m1",
            document_ref: "inv-1",
            shopify_order_id: "5001",
            financial_status: "REFUNDED",
            fetched_at: new Date().toISOString(),
          },
          {
            id: "m2",
            document_ref: "inv-2",
            shopify_order_id: "5002",
            cancelled_at: "2026-08-02T00:00:00Z",
            fetched_at: new Date().toISOString(),
          },
          { id: "m3", document_ref: "inv-3", shopify_order_id: "5003", fetched_at: old },
        ],
      },
    })
    const scan = await openOrdersScan(ctx)
    expect(scan.candidates.map((c) => c.order_key)).toEqual([])
    expect(scan.last_sync_error).toBe("Shopify is unreachable")
  })
})

describe("the row-scoped read agrees with the list read", () => {
  it("keeps the row, its order name and its error when orders_get fails", async () => {
    const { ctx } = makeCtx({
      ordersGetError: "Shopify timed out",
      seed: {
        prep_meta: [
          {
            id: "m1",
            document_ref: "inv-1",
            shopify_order_id: "5001",
            order_name: "#1042",
            order_tags: ["dealer"],
            fetched_at: new Date().toISOString(),
          },
        ],
      },
      documents: { "5001": [GOODS("inv-1", "F-2026-0001")] },
    })
    const scan = await openOrdersScan(ctx, { order_keys: ["so:5001"] })
    // The row is NOT dropped (dropping it removes it from the grid) and NOT blanked either.
    expect(scan.candidates.map((c) => c.order_key)).toEqual(["so:5001"])
    expect(scan.candidates[0]!.order_name).toBe("#1042")
    expect(scan.candidates[0]!.order_tags).toEqual(["dealer"])
    expect(scan.last_sync_error).toBe("Shopify did not answer, so these rows were not refreshed.")
  })

  it("drops a row whose order came back REFUNDED since the list read", async () => {
    const { ctx } = makeCtx({ orders: [{ order_id: "5001", financialStatus: "REFUNDED" }] })
    const scan = await openOrdersScan(ctx, { order_keys: ["so:5001"] })
    expect(scan.candidates).toEqual([])
    // A refused row is not a read failure: nothing to report.
    expect(scan.last_sync_error).toBeNull()
  })

  it("drops a row Shopify no longer knows about, and says nothing failed", async () => {
    const { ctx } = makeCtx({ orders: [{ order_id: "5001" }], ordersGetAbsent: ["5001"] })
    const scan = await openOrdersScan(ctx, { order_keys: ["so:5001"] })
    expect(scan.candidates).toEqual([])
    expect(scan.last_sync_error).toBeNull()
  })

  it("follows the re-key when the row's pending proforma settles during this very read", async () => {
    const { ctx, db } = makeCtx({
      seed: {
        prep_order_state: [
          {
            id: "s1",
            order_key: "pending:tok9",
            status: "to_prepare",
            category: "repair",
            excluded: false,
            proforma_pending_approval_id: "ap-1",
            recipient: { name: "Repair Owner", countryIsoCode: "FR" },
          },
        ],
      },
      issuedProformas: [{ id: "prof-9", number: "PF-9", shipment_ref: "prep:pending:tok9" }],
    })
    const scan = await openOrdersScan(ctx, { order_keys: ["pending:tok9"] })
    // Asked for the OLD key: the answer must be the row under its NEW identity, not a phantom
    // document-less sale row (no anchor, category sale, customer "-").
    expect(scan.candidates.map((c) => c.order_key)).toEqual(["doc:prof-9"])
    const row = scan.candidates[0]!
    expect(row.anchor_ref).toBe("prof-9")
    expect(row.anchor_kind).toBe("proforma")
    expect(row.category).toBe("repair")
    expect(row.customer).toBe("Repair Owner")
    expect(db.__all("prep_order_state")[0]!.order_key).toBe("doc:prof-9")
  })

  it("a read's scan (bestEffortWrites) still answers with the settled row when recording it fails", async () => {
    const seed = {
      prep_order_state: [
        {
          id: "s1",
          order_key: "pending:tok9",
          status: "to_prepare",
          category: "repair",
          excluded: false,
          proforma_pending_approval_id: "ap-1",
          recipient: { name: "Repair Owner", countryIsoCode: "FR" },
        },
      ],
    }
    const issuedProformas = [{ id: "prof-9", number: "PF-9", shipment_ref: "prep:pending:tok9" }]
    const { ctx, db } = makeCtx({ seed, issuedProformas })
    db.update = async () => {
      throw new Error("E_READ_ONLY_RUN_BLOCKED: ctx.db.update would write")
    }
    const scan = await openOrdersScan(ctx, { order_keys: ["pending:tok9"], bestEffortWrites: true })
    expect(scan.candidates.map((c) => c.order_key)).toEqual(["doc:prof-9"])
    // Not recorded: the next scan settles it again.
    expect(db.__all("prep_order_state")[0]!.order_key).toBe("pending:tok9")
    // Any other caller of the scan still fails loudly on the same write.
    const strict = makeCtx({ seed, issuedProformas })
    strict.db.update = db.update
    await expect(openOrdersScan(strict.ctx, { order_keys: ["pending:tok9"] })).rejects.toThrow(
      "E_READ_ONLY_RUN_BLOCKED",
    )
  })
})

describe("money and anchor determinism", () => {
  it("scales the order total by the currency exponent, not by a hardcoded 100", async () => {
    const { ctx } = makeCtx({
      orders: [
        { order_id: "5001", currency: "JPY", totalAmount: "5000" },
        { order_id: "5002", currency: "EUR", totalAmount: "50.00" },
      ],
    })
    const scan = await openOrdersScan(ctx)
    const byKey = new Map(scan.candidates.map((c) => [c.order_key, c]))
    // JPY is zero-decimal: 5000 JPY is 5000 minor units, not 500000.
    expect(byKey.get("so:5001")!.order_total_minor).toBe(5000)
    expect(byKey.get("so:5002")!.order_total_minor).toBe(5000)
  })

  it("picks the same goods invoice whatever order documents_for_orders happens to return them in", () => {
    const older = GOODS("inv-a", "F-2026-0007")
    const newer = GOODS("inv-b", "F-2026-0008")
    // documents_for_orders reads with no orderBy, so postgres row order is arbitrary and can flip
    // between two reads: the anchor must not move with it.
    expect(pickGoodsInvoice([older, newer])!.id).toBe("inv-b")
    expect(pickGoodsInvoice([newer, older])!.id).toBe("inv-b")
  })
})

describe("order-number prefill lookup", () => {
  it("refuses an order number carrying extra search syntax instead of running it", async () => {
    const { ctx, calls } = makeCtx({ orders: [{ order_id: "5001", name: "#1042" }] })
    expect(await lookupOrderForPrefill(ctx, "1042 tag:vip")).toBeNull()
    expect(await lookupOrderForPrefill(ctx, 'x" OR name:#1043')).toBeNull()
    // Nothing was asked of Shopify at all: the input is not an order number.
    expect(calls.filter((c) => c.target === "shopify:orders_search")).toHaveLength(0)
  })

  it("quotes the order name and returns nothing when no hit matches it exactly", async () => {
    const { ctx, calls } = makeCtx({ orders: [{ order_id: "5001", name: "#1042" }] })
    const found = await lookupOrderForPrefill(ctx, "1042")
    expect(found?.shopify_order_id).toBe("5001")
    expect((calls[0]!.args as { query: string }).query).toBe('name:"#1042"')
    // A near miss must NOT silently prefill a different customer's address and items.
    const { ctx: ctx2 } = makeCtx({ orders: [{ order_id: "5001", name: "#1042" }] })
    expect(await lookupOrderForPrefill(ctx2, "9999")).toBeNull()
  })
})

describe("customerShippingFromHit: what the customer paid for shipping", () => {
  it("reads the order's shipping line in its own currency, exponent-aware", () => {
    expect(
      customerShippingFromHit({
        currency: "USD",
        attributes: { shippingAmount: "45.50", shippingCurrency: "USD" },
      }),
    ).toEqual({ customer_shipping_minor: 4550, customer_shipping_currency: "USD" })
    expect(
      customerShippingFromHit({ currency: "JPY", attributes: { shippingAmount: "1200" } }),
    ).toEqual({
      customer_shipping_minor: 1200,
      customer_shipping_currency: "JPY",
    })
  })

  it("an order with no shipping line, or no hit at all, is unknown, never free", () => {
    const unknown = { customer_shipping_minor: null, customer_shipping_currency: null }
    expect(
      customerShippingFromHit({ currency: "EUR", attributes: { shippingAmount: null } }),
    ).toEqual(unknown)
    expect(customerShippingFromHit(undefined)).toEqual(unknown)
  })
})

describe("line items count the units still on the order", () => {
  it("after a variant swap the emptied legacy line is dropped and the new line counts once", () => {
    // An order edit moved 2 units of K1-OLD onto ACME-K1: the old line keeps quantity 2 (what was
    // first ordered) but currentQuantity 0.
    const lines = lineItemsFromHit({
      lineItems: [
        {
          title: "K1 keyboard",
          quantity: 2,
          currentQuantity: 0,
          variant: { id: "v2", sku: "K1-OLD" },
        },
        {
          title: "K1 keyboard",
          quantity: 2,
          currentQuantity: 2,
          variant: { id: "v1", sku: "ACME-K1" },
        },
      ],
    })
    expect(lines).toEqual([{ title: "K1 keyboard", sku: "ACME-K1", quantity: 2, variant_id: "v1" }])
  })

  it("a partly shipped swapped line keeps its shipped units; the search summary reads the same", () => {
    const lines = lineItemsFromHit({
      attributes: {
        lineItems: [
          { sku: "K1-OLD", title: "K1 keyboard", quantity: 3, currentQuantity: 1 },
          { sku: "ACME-K1", title: "K1 keyboard", quantity: 2, currentQuantity: 2 },
          { sku: "CASE-1", title: "Case", quantity: 1 },
        ],
      },
    })
    expect(lines.map((l) => [l.sku, l.quantity])).toEqual([
      ["K1-OLD", 1],
      ["ACME-K1", 2],
      ["CASE-1", 1],
    ])
  })
})

// ── orders another sales channel took (orders_mirror_external) ─────────────────────────────────

const MERCHANT_TAGS = [
  "liaison-mirror",
  "channel:amazon",
  "external:402-1",
  "fulfilled-by:merchant",
]
const MARKETPLACE_TAGS = [
  "liaison-mirror",
  "channel:amazon",
  "external:402-2",
  "fulfilled-by:marketplace",
]

describe("channel orders on the worklist", () => {
  it("reads the channel from the mirror tags only", () => {
    expect(salesChannelOfTags(MERCHANT_TAGS)).toEqual({
      channel: "amazon",
      fulfilledBy: "merchant",
    })
    expect(salesChannelOfTags(MARKETPLACE_TAGS)?.fulfilledBy).toBe("marketplace")
    expect(salesChannelOfTags(["channel:amazon"])).toBeNull()
  })

  it("a merchant-fulfilled channel order is on the worklist with no invoice and says why; a marketplace-fulfilled one never is", async () => {
    const { ctx } = makeCtx({
      orders: [
        { order_id: "7001", tags: MERCHANT_TAGS },
        { order_id: "7002", tags: MARKETPLACE_TAGS },
        { order_id: "7003" },
      ],
    })
    const scan = await openOrdersScan(ctx)
    const ids = scan.candidates.map((c) => c.shopify_order_id)
    expect(ids).toContain("7001")
    expect(ids).toContain("7003")
    expect(ids).not.toContain("7002")
    const channel = scan.candidates.find((c) => c.shopify_order_id === "7001")!
    expect(channel.sales_channel).toBe("amazon")
    expect(channel.anchor_ref).toBeNull()
    expect(channel.no_anchor_reason).toContain("Sold on amazon")
    const own = scan.candidates.find((c) => c.shopify_order_id === "7003")!
    expect(own.sales_channel).toBeUndefined()
    expect(own.no_anchor_reason).toBeNull()
  })

  it("a channel order with its channel proforma is anchored on it, like an invoice", async () => {
    const { ctx } = makeCtx({
      orders: [{ order_id: "7001", tags: MERCHANT_TAGS }],
      seed: {
        prep_order_state: [
          {
            id: "st-1",
            order_key: orderKeyForShopifyOrder("7001"),
            shopify_order_id: "7001",
            category: "sale",
            proforma_document_ref: "pf-1",
            proforma_number: "PF-0001",
          },
        ],
      },
    })
    const scan = await openOrdersScan(ctx)
    const row = scan.candidates.find((c) => c.shopify_order_id === "7001")!
    expect(row).toMatchObject({
      anchor_ref: "pf-1",
      anchor_kind: "proforma",
      anchor_number: "PF-0001",
    })
  })

  it("an issued invoice still wins when the channel is invoiced in Liaison", async () => {
    const { ctx } = makeCtx({
      orders: [{ order_id: "7001", tags: MERCHANT_TAGS }],
      documents: { "7001": [GOODS("inv-1", "INV-1", "7001")] },
    })
    const scan = await openOrdersScan(ctx)
    expect(scan.candidates[0]).toMatchObject({ anchor_ref: "inv-1", anchor_kind: "invoice" })
  })

  it("prep_sync issues the channel proforma at the price the buyer paid and anchors the row", async () => {
    const { ctx, calls, db } = makeCtx({
      orders: [{ order_id: "7001", tags: MERCHANT_TAGS, email: "buyer@example.com" }],
      detailLines: {
        "7001": [
          {
            title: "Desk lamp",
            quantity: 2,
            variant: { id: "gid://shopify/ProductVariant/11", sku: "LAMP-1" },
            discountedUnitPriceSet: { amount: "49.90", currencyCode: "EUR" },
          },
        ],
      },
      proformaIssue: {
        status: "completed",
        result: { status: "completed", document_id: "pf-9", number: "PF-0009" },
      },
    })
    await prepSync(ctx, { order_keys: [orderKeyForShopifyOrder("7001")] })
    const issue = calls.find((c) => c.target === "invoicing:proforma_create_and_issue")
    expect(issue).toBeDefined()
    const args = issue!.args as Record<string, unknown>
    expect(args.items).toEqual([
      {
        description: "2x Desk lamp: SOLD ON AMAZON - INVOICED BY AMAZON",
        quantity: 2,
        unit_price_minor: 4990,
        external_id: "gid://shopify/ProductVariant/11",
        product_source: "shopify",
      },
    ])
    expect(args).toMatchObject({
      currency: "EUR",
      declared_value_minor: 9980,
      shipment_ref: `prep:${orderKeyForShopifyOrder("7001")}`,
    })
    const state = db
      .__all("prep_order_state")
      .find((r) => r.order_key === orderKeyForShopifyOrder("7001"))
    expect(state?.proforma_document_ref).toBe("pf-9")
    // The next read anchors the row on it.
    const scan = await openOrdersScan(ctx)
    expect(scan.candidates[0]).toMatchObject({ anchor_ref: "pf-9", anchor_kind: "proforma" })
    // A second sync issues nothing more.
    const before = calls.filter((c) => c.target === "invoicing:proforma_create_and_issue").length
    await prepSync(ctx, { order_keys: [orderKeyForShopifyOrder("7001")] })
    expect(calls.filter((c) => c.target === "invoicing:proforma_create_and_issue")).toHaveLength(
      before,
    )
  })

  it("a channel order priced VAT-inclusive is declared gross, never taxed on top", async () => {
    const { ctx, calls } = makeCtx({
      orders: [{ order_id: "7001", tags: MERCHANT_TAGS, email: "buyer@example.com" }],
      detailLines: {
        "7001": [
          {
            title: "Desk lamp",
            quantity: 2,
            variant: { id: "gid://shopify/ProductVariant/11", sku: "LAMP-1" },
            discountedUnitPriceSet: { amount: "59.88", currencyCode: "EUR" },
          },
        ],
      },
      detailTaxesIncluded: { "7001": true },
      proformaIssue: {
        status: "completed",
        result: { status: "completed", document_id: "pf-9", number: "PF-0009" },
      },
    })
    await prepSync(ctx, { order_keys: [orderKeyForShopifyOrder("7001")] })
    const issue = calls.find((c) => c.target === "invoicing:proforma_create_and_issue")
    // Invoicing nets gross lines once (prices_include_tax), so the total is the sale's 119.76.
    expect(issue?.args).toMatchObject({ prices_include_tax: true, declared_value_minor: 11976 })
  })

  it("prep_sync never issues a proforma for the shop's own orders", async () => {
    const { ctx, calls } = makeCtx({ orders: [{ order_id: "7003" }] })
    await prepSync(ctx, { order_keys: [orderKeyForShopifyOrder("7003")] })
    expect(calls.some((c) => c.target === "invoicing:proforma_create_and_issue")).toBe(false)
  })
})
