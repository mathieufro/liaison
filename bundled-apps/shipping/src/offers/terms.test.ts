// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The terms of a buy, from the approval card to the row: the card of a DHL
// Express buy names the seller, who pays duties and the insured value, built from the same
// request and settings the create posts; the row keeps the terms the create bought; the
// per-shipment `insured` choice beats the insurance setting either way. A Boxtal card is today's
// unless the call names the seller, and a Boxtal buy writes no terms.
import { afterEach, describe, expect, it } from "bun:test"
import { boxtalFetch, CREATE_INPUT, makeCtx } from "../backends/create-test-kit"
import { DhlBackendTestAccess, dhlBackend } from "../backends/dhl/index"
import { DHL_INPUT, detailsOf, dhlHarness, shipmentRow } from "../backends/dhl-create-test-kit"
import { BackendsTestAccess } from "../backends/index"
import type { BoxtalToolCtx } from "../ctx"
import { createCardContext } from "../reads"
import {
  CreateBudgetTestAccess,
  createShipment,
  createShipmentPreflight,
  shipmentDraftCreate,
} from "../shipment"
import { summarizeCreateShipment } from "../summarizers"

afterEach(() => {
  BackendsTestAccess.reset()
  DhlBackendTestAccess.reset()
  CreateBudgetTestAccess.reset()
})

const DHL_BUY = { ...DHL_INPUT, backend: "dhl_express" }
const DDP_LINE = "Duties and taxes: paid by you (DDP), billed to your DHL account"

function harness(settings: Record<string, unknown>) {
  BackendsTestAccess.set([dhlBackend])
  const h = dhlHarness()
  h.db.__seed(
    "app_config",
    Object.entries(settings).map(([key, value]) => ({ id: `cfg-${key}`, key, value })),
  )
  return h
}

/** The card the approver sees for `params`, with the context the manifest maps for it. */
async function card(ctx: BoxtalToolCtx, params: Record<string, unknown>) {
  const context = await createCardContext(ctx, {
    draft_id: String(params.draft_id),
    ...(typeof params.backend === "string" ? { backend: params.backend } : {}),
    ...(typeof params.insured === "boolean" ? { insured: params.insured } : {}),
    ...(typeof params.offer_code === "string" ? { offer_code: params.offer_code } : {}),
  })
  const summary = await summarizeCreateShipment(params, undefined, {
    context: JSON.parse(JSON.stringify(context)),
  })
  return { context, lines: summary.lines ?? [] }
}

function postedVas(h: ReturnType<typeof dhlHarness>): string[] {
  const body: unknown = JSON.parse(h.calls.shipments[0]?.body ?? "{}")
  const vas =
    typeof body === "object" && body !== null && "valueAddedServices" in body
      ? body.valueAddedServices
      : []
  return Array.isArray(vas) ? vas.map((v: { serviceCode?: string }) => String(v.serviceCode)) : []
}

describe("a DHL Express buy: card and row", () => {
  it("a DDP market -> the card says DDP on the DHL account, the row bought DDP", async () => {
    const h = harness({ dhl_ddp_markets: ["US"] })
    const { context, lines } = await card(h.ctx, DHL_BUY)
    expect("terms_preview" in context && context.terms_preview).toEqual({
      seller: "DHL Express direct",
      incoterm: "DDP",
      duties_account: true,
      insured_value: null,
    })
    expect(lines).toContain("Seller: DHL Express direct")
    expect(lines).toContain(DDP_LINE)
    expect(lines).toContain("Insurance: not insured")

    const res = await createShipment(h.ctx, DHL_BUY)
    expect(res.error).toBeUndefined()
    expect(postedVas(h)).toContain("DD")
    expect(detailsOf(shipmentRow(h.db)).terms).toEqual({ incoterm: "DDP", insured_value: null })
  })

  it("insured true below the threshold -> II posted, the card's value is the row's", async () => {
    const h = harness({
      dhl_insurance: { mode: "above_threshold", threshold: 500, currency: "EUR" },
    })
    const buy = { ...DHL_BUY, insured: true }
    const { lines } = await card(h.ctx, buy)
    expect(lines).toContain("Insurance: 100.00 EUR")
    expect(lines).toContain("Duties and taxes: paid by the recipient (DAP)")

    const res = await createShipment(h.ctx, buy)
    expect(res.error).toBeUndefined()
    expect(postedVas(h)).toContain("II")
    expect(detailsOf(shipmentRow(h.db)).terms).toEqual({
      incoterm: "DAP",
      insured_value: { value: 100, currency: "EUR" },
    })
  })

  it("insured false above the threshold -> no II, the card says not insured", async () => {
    const h = harness({ dhl_insurance: { mode: "above_threshold", threshold: 1, currency: "EUR" } })
    const buy = { ...DHL_BUY, insured: false }
    const { lines } = await card(h.ctx, buy)
    expect(lines).toContain("Insurance: not insured")

    const res = await createShipment(h.ctx, buy)
    expect(res.error).toBeUndefined()
    expect(postedVas(h)).not.toContain("II")
    expect(detailsOf(shipmentRow(h.db)).terms).toEqual({ incoterm: "DAP", insured_value: null })
  })

  it("the setting applies when the call does not choose (threshold met)", async () => {
    const h = harness({
      dhl_insurance: { mode: "above_threshold", threshold: 50, currency: "EUR" },
    })
    const { lines } = await card(h.ctx, DHL_BUY)
    expect(lines).toContain("Insurance: 100.00 EUR")
  })

  it("discriminator: the same card without terms_preview has no DDP line", async () => {
    const h = harness({ dhl_ddp_markets: ["US"] })
    const { context } = await card(h.ctx, DHL_BUY)
    const { terms_preview: _dropped, ...bare } = { terms_preview: null, ...context }
    const summary = await summarizeCreateShipment(DHL_BUY, undefined, {
      context: JSON.parse(JSON.stringify(bare)),
    })
    expect(summary.lines).not.toContain(DDP_LINE)
    expect(summary.lines).toContain("Seller: DHL Express direct")
  })

  it("names the DHL product on the card, never DHL's one-letter product code", async () => {
    const h = harness({})
    const params = { ...DHL_BUY, offer_code: "P", quoted_price_ttc: 58.8, quoted_currency: "EUR" }
    const { context } = await card(h.ctx, params)
    const summary = await summarizeCreateShipment(params, undefined, {
      context: JSON.parse(JSON.stringify(context)),
    })
    expect(summary.lines).toContain("Carrier: DHL Express Worldwide, 58.80 EUR TTC")
    expect(summary.title).toEndWith("via DHL Express Worldwide")
    expect(JSON.stringify(summary)).not.toContain("via P")
  })
})

describe("a Boxtal buy", () => {
  it("without backend the card is shipment_draft_get's card, byte for byte", async () => {
    const { ctx } = makeCtx({ fetch: boxtalFetch([]).fetch })
    const draft = await shipmentDraftCreate(ctx, { document_ref: "doc-1" })
    const today = await summarizeCreateShipment(CREATE_INPUT, undefined, {
      context: JSON.parse(JSON.stringify(draft)),
    })
    const now = await card(ctx, CREATE_INPUT)
    expect(now.context).toEqual(draft)
    expect(JSON.stringify(now.lines)).toBe(JSON.stringify(today.lines ?? []))
  })

  it("with backend boxtal the card adds only the seller line", async () => {
    const { ctx } = makeCtx({ fetch: boxtalFetch([]).fetch })
    const without = await card(ctx, CREATE_INPUT)
    const withSeller = await card(ctx, { ...CREATE_INPUT, backend: "boxtal" })
    expect(withSeller.context).toEqual(without.context)
    expect(withSeller.lines.filter((l) => l !== "Seller: via Boxtal")).toEqual(without.lines)
    expect(withSeller.lines.filter((l) => l === "Seller: via Boxtal")).toHaveLength(1)
  })

  it("a Boxtal create writes no terms key", async () => {
    const { ctx, db } = makeCtx({ fetch: boxtalFetch([]).fetch })
    const res = await createShipment(ctx, CREATE_INPUT)
    expect(res.error).toBeUndefined()
    const row = db.__all("shipment").find((r) => r.document_ref === "doc-1")
    expect(row).toBeDefined()
    expect("terms" in detailsOf(row)).toBe(false)
  })
})

describe("the card of a DHL buy staged without backend", () => {
  it("the preflight pins DHL, so the card names the seller and DDP", async () => {
    const h = harness({ dhl_ddp_markets: ["US"] })
    const staged = await createShipmentPreflight(h.ctx, DHL_INPUT)
    expect(staged).toEqual({ ok: true, pinnedParams: { backend: "dhl_express" } })
    const pinned = "pinnedParams" in staged ? (staged.pinnedParams ?? {}) : {}
    const { lines } = await card(h.ctx, { ...DHL_INPUT, ...pinned })
    expect(lines).toContain("Seller: DHL Express direct")
    expect(lines).toContain(DDP_LINE)
  })

  it("a preview that fails keeps the draft and says the terms were not previewed", async () => {
    const h = harness({ dhl_ddp_markets: ["US"] })
    const findMany = h.ctx.db.findMany.bind(h.ctx.db)
    h.ctx.db.findMany = async (table, opts) => {
      const key = (opts?.where as { key?: unknown } | undefined)?.key
      if (table === "app_config" && key === "dhl_ddp_markets") throw new Error("no rate")
      return findMany(table, opts)
    }
    const { context, lines } = await card(h.ctx, DHL_BUY)
    expect("terms_preview" in context).toBe(false)
    expect(context.document_ref).toBeDefined()
    expect(lines).toContain("Seller: DHL Express direct")
    expect(lines).toContain(
      "Terms: could not be previewed. Check duties and insurance before approving",
    )
  })
})
