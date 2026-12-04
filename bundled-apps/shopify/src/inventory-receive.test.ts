// SPDX-License-Identifier: FSL-1.1-ALv2
//
// inventory_receive / inventory_receive_prepare through a faked Shopify GraphQL boundary (ctx.fetch)
// that keeps stock and honours @idempotent the way the Admin API documents it: a key is remembered
// with its parameters and answer; the same key and parameters get the first answer and apply
// nothing; the same key with other parameters is refused (IDEMPOTENCY_KEY_PARAMETER_MISMATCH); a
// changeFromQuantity that is not the stored quantity is refused (CHANGE_FROM_QUANTITY_STALE).

import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { AppContext } from "@liaison/app-sdk"
import * as handlers from "./handlers"
import { createEnforcingEmit } from "./lib/emit.testutil"
import { inventory_adjust } from "./mutations/inventory"
import {
  inventory_receive,
  inventory_receive_check,
  inventory_receive_preflight,
  inventory_receive_prepare,
  type PreparedReceive,
  parsePreparedReceive,
  receiveMutation,
  SYNC_CHECK_TARGET,
} from "./mutations/inventory-receive"

const ITEM = "gid://shopify/InventoryItem/7"
const VARIANT = "gid://shopify/ProductVariant/70"
const PRODUCT = "gid://shopify/Product/700"
const LOC_A = "gid://shopify/Location/1"
const LOC_B = "gid://shopify/Location/2"
const ROW_URL = "https://liaison.example/tables/t1/rows/r1"

interface Level {
  available: number
  damaged: number
  on_hand: number
}

interface AdjustAnswer {
  inventoryAdjustmentGroup: { id: string } | null
  userErrors: Array<{ field: string[]; message: string; code: string }>
}

interface ShopFake {
  levels: Record<string, Level>
  locations: string[]
  tracked: boolean
  /** Idempotency cache: key -> fingerprint of the parameters + the answer given. */
  keys: Map<string, { fingerprint: string; answer: AdjustAnswer }>
  /** Every mutation request body sent. */
  mutations: Array<{ query: string; variables: Record<string, unknown> }>
  /** Every request body sent (queries included). */
  requests: Array<{ query: string; variables: Record<string, unknown> }>
  /** Number of adjustments actually applied. */
  effects: number
  /** Next mutation: apply it, then lose the answer (a transport failure after Shopify ran it). */
  loseNextAnswer: boolean
  /** Next mutation: refused before anything ran (no `data`, an access error). */
  refuseNextMutation: boolean
  /** Keys answered as still in progress. */
  busyKeys: Set<string>
  groupSeq: number
  /** Variants of PRODUCT (a product link resolves only when it has exactly one). */
  productVariants: number
}

function newShop(over: Partial<ShopFake> = {}): ShopFake {
  return {
    levels: { [`${ITEM}@${LOC_A}`]: { available: 10, damaged: 0, on_hand: 10 } },
    locations: [LOC_A],
    tracked: true,
    keys: new Map(),
    mutations: [],
    requests: [],
    effects: 0,
    loseNextAnswer: false,
    refuseNextMutation: false,
    busyKeys: new Set(),
    groupSeq: 0,
    productVariants: 1,
    ...over,
  }
}

function adjust(shop: ShopFake, input: Record<string, unknown>, key: string): AdjustAnswer {
  const fingerprint = JSON.stringify(input)
  if (shop.busyKeys.has(key)) {
    return {
      inventoryAdjustmentGroup: null,
      userErrors: [{ field: [], message: "in progress", code: "IDEMPOTENCY_CONCURRENT_REQUEST" }],
    }
  }
  const seen = shop.keys.get(key)
  if (seen) {
    if (seen.fingerprint === fingerprint) return seen.answer
    return {
      inventoryAdjustmentGroup: null,
      userErrors: [
        {
          field: [],
          message: "The same idempotency key cannot be used with different operation parameters.",
          code: "IDEMPOTENCY_KEY_PARAMETER_MISMATCH",
        },
      ],
    }
  }
  const name = input.name as "available" | "damaged"
  const changes = input.changes as Array<Record<string, unknown>>
  let answer: AdjustAnswer
  const stale = changes.some((c) => {
    const level = shop.levels[`${c.inventoryItemId}@${c.locationId}`]
    return !level || level[name] !== c.changeFromQuantity
  })
  if (stale) {
    answer = {
      inventoryAdjustmentGroup: null,
      userErrors: [
        {
          field: ["input", "changes", "0", "changeFromQuantity"],
          message: "The changeFromQuantity argument no longer matches the persisted quantity.",
          code: "CHANGE_FROM_QUANTITY_STALE",
        },
      ],
    }
  } else {
    for (const c of changes) {
      const level = shop.levels[`${c.inventoryItemId}@${c.locationId}`] as Level
      level[name] += c.delta as number
      level.on_hand += c.delta as number
      shop.effects += 1
    }
    shop.groupSeq += 1
    answer = {
      inventoryAdjustmentGroup: { id: `gid://shopify/InventoryAdjustmentGroup/${shop.groupSeq}` },
      userErrors: [],
    }
  }
  shop.keys.set(key, { fingerprint, answer })
  return answer
}

function respond(shop: ShopFake, query: string, variables: Record<string, unknown>): unknown {
  if (query.includes("ReceiveProductItem")) {
    if (variables.id !== PRODUCT) return { data: { product: null } }
    const nodes = Array.from({ length: shop.productVariants }, (_, i) => ({
      id: i === 0 ? VARIANT : `${VARIANT}${i}`,
      inventoryItem: { id: i === 0 ? ITEM : `${ITEM}${i}` },
    }))
    return { data: { product: { id: PRODUCT, title: "Kit", variants: { nodes } } } }
  }
  if (query.includes("query ReceiveLocations")) {
    return {
      data: {
        locations: {
          nodes: shop.locations.slice(0, 2).map((id) => ({ id, name: `Store ${id.slice(-1)}` })),
        },
      },
    }
  }
  if (query.includes("ReceiveVariantItem")) {
    return { data: { productVariant: { id: VARIANT, inventoryItem: { id: ITEM } } } }
  }
  if (query.includes("query ReceiveItem")) {
    return {
      data: {
        inventoryItem: { id: variables.id, tracked: shop.tracked },
        locations: {
          nodes: shop.locations.slice(0, 2).map((id) => ({ id, name: `Store ${id.slice(-1)}` })),
        },
      },
    }
  }
  if (query.includes("ReceiveLevel")) {
    const level = shop.levels[`${variables.id}@${variables.loc}`]
    return {
      data: {
        inventoryItem: {
          inventoryLevel: level
            ? {
                quantities: [
                  { name: "available", quantity: level.available },
                  { name: "damaged", quantity: level.damaged },
                ],
              }
            : null,
        },
      },
    }
  }
  if (query.includes("InvLevelNamed")) {
    const level = shop.levels[`${variables.id}@${variables.loc}`] as Level
    return {
      data: {
        inventoryItem: {
          inventoryLevel: { quantities: [{ name: "available", quantity: level.available }] },
        },
      },
    }
  }
  if (query.includes("mutation")) {
    shop.mutations.push({ query, variables })
    if (shop.refuseNextMutation) {
      shop.refuseNextMutation = false
      return { errors: [{ message: "Access denied", extensions: { code: "ACCESS_DENIED" } }] }
    }
    const data: Record<string, unknown> = {}
    // Every aliased field carries its own @idempotent key; one per quantity name.
    for (const m of query.matchAll(
      /(\w+): inventoryAdjustQuantities\(input: \$(\w+)\) @idempotent\(key: \$(\w+)\)/g,
    )) {
      data[m[1] as string] = adjust(
        shop,
        variables[m[2] as string] as Record<string, unknown>,
        variables[m[3] as string] as string,
      )
    }
    if (query.includes("inventoryAdjustQuantities(input: $input)")) {
      data.inventoryAdjustQuantities = adjust(
        shop,
        variables.input as Record<string, unknown>,
        variables.key as string,
      )
    }
    if (shop.loseNextAnswer) {
      shop.loseNextAnswer = false
      throw new Error("socket hang up")
    }
    return { data }
  }
  throw new Error(`unexpected query ${query.slice(0, 60)}`)
}

interface CheckCall {
  target: string
  args: Record<string, unknown>
}

function makeCtx(
  shop: ShopFake,
  opts: { ledgerCurrent?: boolean; approval?: boolean } = {},
): { ctx: AppContext; checks: CheckCall[]; recorded: string[] } {
  const checks: CheckCall[] = []
  const recorded: string[] = []
  const { emit } = createEnforcingEmit()
  const approval = opts.approval
    ? {
        approval: {
          approvalRequestId: "a1",
          approvalDeciderId: "u2",
          toolName: "inventory_receive",
        },
        approval_recordStarted: async () => {
          recorded.push("started")
        },
        approval_recordSucceeded: async () => {
          recorded.push("succeeded")
        },
        approval_recordFailedNoEffect: async () => {
          recorded.push("failed_no_effect")
        },
      }
    : {}
  const ctx = {
    userId: "u",
    orgId: "o",
    db: {
      findMany: async (entity: string) =>
        entity === "install_metadata"
          ? [
              {
                id: "i1",
                shopDomain: "demo.myshopify.com",
                connectionId: "ca1",
                apiVersion: "2026-04",
              },
            ]
          : [],
      findOne: async () => null,
    },
    emit,
    connections: {
      shop: {
        getAccounts: async () => [
          {
            id: "ca1",
            ownerType: "org" as const,
            ownerId: null,
            identifier: "demo.myshopify.com",
            displayName: null,
          },
        ],
        getToken: async () => "test-token",
      },
    },
    fetch: async (_url: string, init?: { body?: string }) => {
      const body = JSON.parse(init?.body ?? "{}") as {
        query: string
        variables: Record<string, unknown>
      }
      shop.requests.push(body)
      return {
        status: 200,
        headers: {},
        body: JSON.stringify(respond(shop, body.query, body.variables)),
      }
    },
    executeTool: async (target: string, args: Record<string, unknown>) => {
      checks.push({ target, args })
      if (target !== SYNC_CHECK_TARGET) throw new Error(`unexpected target ${target}`)
      return { status: "completed", result: { current: opts.ledgerCurrent ?? true } }
    },
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    ...approval,
  } as unknown as AppContext
  return { ctx, checks, recorded }
}

const level = (shop: ShopFake, loc = LOC_A): Level => shop.levels[`${ITEM}@${loc}`] as Level

async function errorOf(
  p: Promise<unknown>,
): Promise<{ code?: string; message: string; retryable?: boolean | undefined }> {
  try {
    await p
  } catch (err) {
    return {
      code: (err as { code?: string }).code,
      message: (err as Error).message,
      retryable: (err as { retryable?: boolean }).retryable,
    }
  }
  throw new Error("expected a refusal")
}

const receipt = (over: Record<string, unknown> = {}) => ({
  variantId: VARIANT,
  delta: 120,
  defects: 3,
  referenceDocumentUri: ROW_URL,
  idempotencyKey: "table-sync:rule1:row1:1",
  ...over,
})

describe("inventory_receive_prepare", () => {
  it("builds the exact request: the only location, live quantities, defects split into damaged", async () => {
    const shop = newShop()
    const { ctx } = makeCtx(shop)
    const { request } = await inventory_receive_prepare(receipt(), ctx)
    expect(request).toEqual({
      v: 1,
      inventoryItemId: ITEM,
      locationId: LOC_A,
      itemRef: `${ITEM}@${LOC_A}`,
      reason: "received",
      referenceDocumentUri: ROW_URL,
      idempotencyKey: "table-sync:rule1:row1:1",
      delta: 120,
      defects: 3,
      parts: [
        {
          name: "available",
          delta: 117,
          changeFromQuantity: 10,
          key: "table-sync:rule1:row1:1:available",
        },
        {
          name: "damaged",
          delta: 3,
          changeFromQuantity: 0,
          key: "table-sync:rule1:row1:1:damaged",
        },
      ],
    })
    expect(shop.mutations).toHaveLength(0)
  })

  it("several locations and none given: LOCATION_REQUIRED; with one named it is used", async () => {
    const shop = newShop({ locations: [LOC_A, LOC_B] })
    shop.levels[`${ITEM}@${LOC_B}`] = { available: 4, damaged: 0, on_hand: 4 }
    const { ctx } = makeCtx(shop)
    const err = await errorOf(inventory_receive_prepare(receipt(), ctx))
    expect(err.code).toBe("LOCATION_REQUIRED")
    expect(err.message).toContain("locationId")
    const { request } = await inventory_receive_prepare(receipt({ locationId: LOC_B }), ctx)
    expect(request.locationId).toBe(LOC_B)
    expect(request.parts[0]?.changeFromQuantity).toBe(4)
  })

  it("an untracked item is refused with the fix, and tracking is never turned on", async () => {
    const shop = newShop({ tracked: false })
    const { ctx } = makeCtx(shop)
    const err = await errorOf(inventory_receive(receipt(), ctx))
    expect(err.code).toBe("UNTRACKED_ITEM")
    expect(err.message).toContain("Track quantity")
    expect(shop.mutations).toHaveLength(0)
    // The preflight refuses it at stage time too, so no card is parked for it.
    const pre = await inventory_receive_preflight(receipt(), ctx)
    expect(pre).toEqual({ error: { code: "UNTRACKED_ITEM", message: err.message } })
  })

  it("an item not stocked at the location is refused with the fix", async () => {
    const shop = newShop()
    const { ctx } = makeCtx(shop)
    const err = await errorOf(inventory_receive(receipt({ locationId: LOC_B }), ctx))
    expect(err.code).toBe("NOT_STOCKED_AT_LOCATION")
    expect(shop.mutations).toHaveLength(0)
  })
})

describe("the item a receipt names (table sync rules)", () => {
  it("a product with exactly one variant resolves to that variant's item", async () => {
    const shop = newShop()
    const { ctx } = makeCtx(shop)
    const { request } = await inventory_receive_prepare(
      receipt({ variantId: undefined, productId: PRODUCT }),
      ctx,
    )
    expect(request.itemRef).toBe(`${ITEM}@${LOC_A}`)
  })

  it("a product with several variants is refused with the fix, nothing sent", async () => {
    const shop = newShop({ productVariants: 2 })
    const { ctx } = makeCtx(shop)
    const err = await errorOf(
      inventory_receive(receipt({ variantId: undefined, productId: PRODUCT }), ctx),
    )
    expect(err.code).toBe("PRODUCT_HAS_VARIANTS")
    expect(err.message).toContain("variant")
    expect(shop.mutations).toHaveLength(0)
  })

  it("an itemRef names the item and its location: no location lookup, a reversal hits the same item", async () => {
    const shop = newShop({ locations: [LOC_A, LOC_B] })
    shop.levels[`${ITEM}@${LOC_B}`] = { available: 4, damaged: 0, on_hand: 4 }
    const { ctx } = makeCtx(shop)
    const r = await inventory_receive(
      receipt({ variantId: undefined, itemRef: `${ITEM}@${LOC_B}`, delta: -2, defects: 0 }),
      ctx,
    )
    expect(r.outcome).toBe("applied")
    expect(level(shop, LOC_B).available).toBe(2)
    expect(level(shop).available).toBe(10)
  })

  it("two item names, or an itemRef whose location differs from locationId, are refused", async () => {
    const { ctx } = makeCtx(newShop())
    expect(
      (await errorOf(inventory_receive_prepare(receipt({ productId: PRODUCT }), ctx))).code,
    ).toBe("BAD_PARAM")
    const mismatch = await errorOf(
      inventory_receive_prepare(
        receipt({ variantId: undefined, itemRef: `${ITEM}@${LOC_A}`, locationId: LOC_B }),
        ctx,
      ),
    )
    expect(mismatch.code).toBe("BAD_PARAM")
  })

  it("inventory_receive_check: one location is it; several need one named", async () => {
    const one = makeCtx(newShop()).ctx
    expect(await inventory_receive_check({}, one)).toEqual({ ok: true, locationId: LOC_A })
    const two = makeCtx(newShop({ locations: [LOC_A, LOC_B] })).ctx
    expect((await errorOf(inventory_receive_check({}, two))).code).toBe("LOCATION_REQUIRED")
    expect(await inventory_receive_check({ locationId: LOC_B }, two)).toEqual({
      ok: true,
      locationId: LOC_B,
    })
  })
})

describe("inventory_receive", () => {
  it("one call moves available by delta - defects and damaged by defects, in one request", async () => {
    const shop = newShop()
    const { ctx } = makeCtx(shop)
    const out = await inventory_receive(receipt(), ctx)
    expect(out.outcome).toBe("applied")
    expect(level(shop)).toEqual({ available: 127, damaged: 3, on_hand: 130 })
    expect(shop.mutations).toHaveLength(1)
    const sent = shop.mutations[0] as { query: string; variables: Record<string, unknown> }
    expect(sent.query).toContain("available: inventoryAdjustQuantities")
    expect(sent.query).toContain("damaged: inventoryAdjustQuantities")
    expect(sent.variables.inputDamaged).toMatchObject({
      name: "damaged",
      reason: "received",
      referenceDocumentUri: ROW_URL,
      changes: [{ delta: 3, changeFromQuantity: 0, ledgerDocumentUri: ROW_URL }],
    })
    // Shopify refuses a ledger document on `available`.
    const avail = sent.variables.inputAvailable as { changes: Array<Record<string, unknown>> }
    expect(avail.changes[0]?.ledgerDocumentUri).toBeUndefined()
    if (out.outcome === "applied") {
      expect(out.applied).toEqual({ available: 117, damaged: 3, onHand: 120 })
      expect(out.adjustmentGroupIds).toHaveLength(2)
    }
  })

  it("sends a stored request byte for byte, whatever key order its storage kept", async () => {
    const shop = newShop()
    const { ctx } = makeCtx(shop)
    const { request } = await inventory_receive_prepare(receipt(), ctx)
    // A JSONB round trip reorders keys; the send rebuilds them in one fixed order.
    const reordered = JSON.parse(
      JSON.stringify(Object.fromEntries(Object.entries(request).reverse())),
    ) as Record<string, unknown>
    await inventory_receive({ request: reordered }, ctx)
    const sent = shop.mutations[0] as { query: string; variables: Record<string, unknown> }
    const expected = receiveMutation(request)
    expect(JSON.stringify(sent.variables)).toBe(JSON.stringify(expected.variables))
    expect(sent.query).toBe(expected.query)
  })

  it("replaying the same request after a lost answer applies it once", async () => {
    const shop = newShop()
    const { ctx } = makeCtx(shop)
    const { request } = await inventory_receive_prepare(receipt(), ctx)
    shop.loseNextAnswer = true
    const lost = await errorOf(inventory_receive({ request }, ctx))
    // A lost answer is never a plain failure: retryable SEND_UNCERTAIN, replay the same request.
    expect(lost.code).toBe("SEND_UNCERTAIN")
    expect(lost.retryable).toBe(true)
    expect(level(shop)).toEqual({ available: 127, damaged: 3, on_hand: 130 })
    // An order takes a unit meanwhile: the replay is still answered from the key, not re-applied.
    level(shop).available -= 1
    const out = await inventory_receive({ request, replay: true }, ctx)
    expect(out.outcome).toBe("applied")
    expect(shop.effects).toBe(2) // one available + one damaged adjustment, never repeated
    expect(level(shop)).toEqual({ available: 126, damaged: 3, on_hand: 130 })
  })

  it("a lost answer or an execution error is SEND_UNCERTAIN (may have landed); a refusal that ran nothing passes as is", async () => {
    const shop = newShop()
    const { ctx } = makeCtx(shop)
    const { request } = await inventory_receive_prepare(receipt({ defects: 0 }), ctx)
    shop.refuseNextMutation = true
    const refused = await errorOf(inventory_receive({ request }, ctx))
    expect(refused.code).not.toBe("SEND_UNCERTAIN")
    expect(shop.effects).toBe(0)
    shop.loseNextAnswer = true
    const lost = await errorOf(inventory_receive({ request }, ctx))
    expect(lost).toMatchObject({ code: "SEND_UNCERTAIN", retryable: true })
    expect(shop.effects).toBe(1)
    // The replay of the same request is answered from the key: still one effect.
    expect((await inventory_receive({ request, replay: true }, ctx)).outcome).toBe("applied")
    expect(shop.effects).toBe(1)
  })

  it("a replay refused as stale (the key expired, the stock moved) is OUTCOME_UNKNOWN, never re-read and re-applied", async () => {
    const shop = newShop()
    const { ctx } = makeCtx(shop)
    const { request } = await inventory_receive_prepare(receipt({ defects: 0 }), ctx)
    shop.loseNextAnswer = true
    await errorOf(inventory_receive({ request }, ctx))
    shop.keys.clear() // more than 24 hours later: Shopify no longer knows the key
    const before = shop.requests.length
    const err = await errorOf(inventory_receive({ request, replay: true }, ctx))
    expect(err.code).toBe("OUTCOME_UNKNOWN")
    expect(err.message).toContain(ROW_URL)
    expect(level(shop).available).toBe(130)
    // Only the replay itself was sent: no fresh read of the quantity.
    expect(shop.requests.length - before).toBe(1)
  })

  it("a first send refused as stale applied nothing: QUANTITY_MOVED", async () => {
    const shop = newShop()
    const { ctx } = makeCtx(shop)
    const { request } = await inventory_receive_prepare(receipt({ defects: 0 }), ctx)
    level(shop).available -= 2 // an order between prepare and send
    const err = await errorOf(inventory_receive({ request }, ctx))
    expect(err.code).toBe("QUANTITY_MOVED")
    expect(shop.effects).toBe(0)
  })

  it("the same key with other parameters is OUTCOME_UNKNOWN", async () => {
    const shop = newShop()
    const { ctx } = makeCtx(shop)
    await inventory_receive(receipt({ defects: 0 }), ctx)
    const err = await errorOf(inventory_receive(receipt({ defects: 0, delta: 5 }), ctx))
    expect(err.code).toBe("OUTCOME_UNKNOWN")
    expect(level(shop).available).toBe(130)
  })

  it("a key still being processed asks for the same request again (IDEMPOTENCY_BUSY, retryable)", async () => {
    const shop = newShop()
    const { ctx } = makeCtx(shop)
    const { request } = await inventory_receive_prepare(receipt({ defects: 0 }), ctx)
    shop.busyKeys.add("table-sync:rule1:row1:1:available")
    const err = await errorOf(inventory_receive({ request, replay: true }, ctx))
    expect(err.code).toBe("IDEMPOTENCY_BUSY")
  })

  it("a negative delta reverses a receipt and may take available below zero", async () => {
    const shop = newShop()
    level(shop).available = 2
    level(shop).on_hand = 2
    level(shop).damaged = 3
    const { ctx } = makeCtx(shop)
    const out = await inventory_receive(receipt({ delta: -120, defects: -3 }), ctx)
    expect(out.outcome).toBe("applied")
    expect(level(shop)).toEqual({ available: -115, damaged: 0, on_hand: -118 })
  })

  it("a change of zero sends nothing", async () => {
    const shop = newShop()
    const { ctx } = makeCtx(shop)
    const out = await inventory_receive(receipt({ delta: 0, defects: 0 }), ctx)
    expect(out.outcome).toBe("noop")
    expect(shop.mutations).toHaveLength(0)
  })

  it("a sync call whose ledger entry is no longer current is a no-op: stale, nothing sent", async () => {
    const shop = newShop()
    const { ctx, checks } = makeCtx(shop, { ledgerCurrent: false })
    const { request } = await inventory_receive_prepare(receipt(), ctx)
    const syncCorrelation = {
      ruleId: "rule1",
      rowId: "row1",
      itemRef: request.itemRef,
      ledgerVersion: 1,
    }
    const out = await inventory_receive({ request, syncCorrelation }, ctx)
    expect(out).toEqual({ outcome: "stale", syncCorrelation })
    expect(checks).toEqual([{ target: SYNC_CHECK_TARGET, args: syncCorrelation }])
    expect(shop.mutations).toHaveLength(0)
  })

  it("a sync call whose ledger entry is current is sent", async () => {
    const shop = newShop()
    const { ctx, checks } = makeCtx(shop, { ledgerCurrent: true })
    const syncCorrelation = {
      ruleId: "rule1",
      rowId: "row1",
      itemRef: `${ITEM}@${LOC_A}`,
      ledgerVersion: 1,
    }
    const out = await inventory_receive(receipt({ syncCorrelation }), ctx)
    expect(out.outcome).toBe("applied")
    expect(checks).toHaveLength(1)
  })

  it("a correlation naming another item than the request is refused before anything is sent", async () => {
    const shop = newShop()
    const { ctx, checks } = makeCtx(shop)
    const { request } = await inventory_receive_prepare(receipt(), ctx)
    const err = await errorOf(
      inventory_receive(
        {
          request,
          syncCorrelation: { ruleId: "r", rowId: "w", itemRef: "other@loc", ledgerVersion: 1 },
        },
        ctx,
      ),
    )
    expect(err.code).toBe("BAD_PARAM")
    expect(checks).toHaveLength(0)
    expect(shop.mutations).toHaveLength(0)
  })

  it("a stored request whose parts were edited is refused", () => {
    const bad: PreparedReceive = {
      v: 1,
      inventoryItemId: ITEM,
      locationId: LOC_A,
      itemRef: `${ITEM}@${LOC_A}`,
      reason: "received",
      referenceDocumentUri: ROW_URL,
      idempotencyKey: "k1",
      delta: 10,
      defects: 0,
      parts: [{ name: "available", delta: 50, changeFromQuantity: 0, key: "k1:available" }],
    }
    expect(() => parsePreparedReceive(bad)).toThrow("parts do not match")
  })
})

describe("inventory_receive under an approval", () => {
  it("OUTCOME_UNKNOWN leaves the execution started (held as ambiguous); QUANTITY_MOVED records no effect", async () => {
    const shop = newShop()
    const prep = makeCtx(shop)
    const { request } = await inventory_receive_prepare(receipt({ defects: 0 }), prep.ctx)
    shop.loseNextAnswer = true
    await errorOf(inventory_receive({ request }, prep.ctx))
    shop.keys.clear()
    const unknown = makeCtx(shop, { approval: true })
    await errorOf(handlers.inventory_receive({ request, replay: true }, unknown.ctx))
    expect(unknown.recorded).toEqual(["started"])

    const fresh = newShop()
    const moved = makeCtx(fresh, { approval: true })
    const prepared = await inventory_receive_prepare(receipt({ defects: 0 }), moved.ctx)
    level(fresh).available -= 1
    await errorOf(handlers.inventory_receive({ request: prepared.request }, moved.ctx))
    expect(moved.recorded).toEqual(["started", "failed_no_effect"])
  })
})

describe("inventory_adjust caller idempotency key", () => {
  it("a retry with the caller's key never applies twice, though the live quantity changed", async () => {
    const shop = newShop()
    const { ctx } = makeCtx(shop)
    const params = {
      idempotencyKey: "receipt-42",
      input: {
        reason: "received",
        name: "available",
        changes: [{ inventoryItemId: ITEM, locationId: LOC_A, delta: 5 }],
      },
    }
    await inventory_adjust(params, ctx)
    expect(level(shop).available).toBe(15)
    const err = await errorOf(inventory_adjust(params, ctx))
    expect(err.message).toContain("idempotency key")
    expect(level(shop).available).toBe(15)
    const sent = shop.mutations.map((m) => m.variables.key)
    expect(sent).toEqual(["inventory-adjust:receipt-42", "inventory-adjust:receipt-42"])
  })

  it("without a key it keeps its input-derived key", async () => {
    const shop = newShop()
    const { ctx } = makeCtx(shop)
    await inventory_adjust(
      {
        input: {
          reason: "correction",
          changes: [{ inventoryItemId: ITEM, locationId: LOC_A, delta: 1 }],
        },
      },
      ctx,
    )
    expect(String(shop.mutations[0]?.variables.key)).toStartWith("inventory-adjust:{")
  })
})

describe("inventory_receive manifest contract", () => {
  const manifest = JSON.parse(
    readFileSync(join(import.meta.dir, "..", "app.manifest.json"), "utf8"),
  ) as {
    tools: Record<string, Record<string, unknown>>
    cross_app_calls: Array<{ target: string }>
  }
  it("is gated like inventory_adjust, takes no payload edit, and declares the stock_receive sync contract", () => {
    const tool = manifest.tools.inventory_receive as Record<string, unknown>
    expect(tool.gated).toBe(true)
    expect(tool.approvalImpact).toBe("internal")
    expect(tool.preflight).toBe("inventory_receive_preflight")
    expect(tool.summarizer).toBe("summarizeInventoryReceive")
    expect(tool.payloadImmutable).toBe(true)
    expect(tool.syncTarget).toEqual({
      contract: "stock_receive",
      version: 1,
      prepareTool: "inventory_receive_prepare",
      checkTool: "inventory_receive_check",
      links: { product: "productId" },
    })
    expect(manifest.tools.inventory_receive_prepare?.readOnly).toBe(true)
    expect(manifest.tools.inventory_receive_check?.readOnly).toBe(true)
    expect(manifest.cross_app_calls.map((c) => c.target)).toContain(SYNC_CHECK_TARGET)
  })
})
