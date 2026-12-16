// SPDX-License-Identifier: FSL-1.1-ALv2
//
// When Boxtal refuses a row's quote because of its address, the agent proposes a corrected
// address as an approval card (prep_propose_address_fix). Approving writes the correction to the
// row's prep state (never the order or the contact) and quotes the row again; nothing changes
// without the approval; the correction lapses when the order's address changes.
import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { GoldenCase, GoldenShopifyAddress } from "./__fixtures__/address-golden"
import { docId, goldenCtx } from "./__fixtures__/address-harness"
import {
  type PrepProposeAddressFixInput,
  prepProposeAddressFix,
  prepProposeAddressFixPreflight,
} from "./address-fix"
import * as handlers from "./handlers"
import { shipmentDraftCreate } from "./shipment"
import { summarizeAddressFix, summarizeCreateShipment } from "./summarizers"

const REFUSAL = "code postal 5342 invalide pour le code pays DE"

const ORDER_SITE: GoldenShopifyAddress = {
  name: "Lena Brandt",
  company: "Werkton Distribution GmbH",
  address1: "Werkstr. 6",
  address2: null,
  city: "Remagen",
  zip: "5342",
  countryCode: "DE",
  phone: "+492642111111",
}

function badZipCase(over: Partial<GoldenCase> = {}): GoldenCase {
  return {
    id: "case-701",
    doc: {
      counterparty_country: "DE",
      counterparty_name: "Werkton Distribution GmbH",
      counterparty_email: "orders@werkton.example",
      counterparty_contact_id: "22222222-2222-4222-8222-222222222222",
      counterparty_address: "Werkton Distribution GmbH\nWerkstr. 6\n5342 Remagen",
      shopify_order_id: "7300701",
    },
    order: { shippingAddress: { ...ORDER_SITE }, customerAddress: null, email: null },
    ...over,
  }
}

const OFFER_XML = `<?xml version="1.0"?><cotation><shipment>
  <offer><mode>COM</mode><operator><code>DHLE</code><label>DHL</label></operator><service><code>Express</code><label>DHL Express</label></service><price><currency>EUR</currency><tax-exclusive>20.00</tax-exclusive><tax-inclusive>24.00</tax-inclusive></price><collection><date>2026-12-01</date></collection><delivery><date>2026-12-03</date><type><code>DELIVERY</code></type></delivery></offer>
</shipment></cotation>`

/** The golden context with a Boxtal connection whose cotation answers with one offer, recording
 *  each cotation URL (the destination postal code travels in it). */
async function fixCtx(c: GoldenCase) {
  const base = goldenCtx(c)
  const cotations: string[] = []
  const ctx = {
    ...base.ctx,
    connections: {
      boxtal: {
        getSettings: async () => ({ values: { environment: "sandbox" }, missing: [] }),
        getToken: async () => {
          throw new Error("no")
        },
        getAccounts: async () => [],
      },
    },
    config: { get: async () => "whsecret", has: async () => true },
    fetch: async (url: string) => {
      if (url.includes("/iam/account-app/token")) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({ accessToken: "tok", expiresIn: 3600 }),
        }
      }
      if (url.includes("/cotation")) {
        cotations.push(decodeURIComponent(url))
        return { status: 200, headers: {}, body: OFFER_XML }
      }
      return { status: 200, headers: {}, body: JSON.stringify({ status: 200, content: {} }) }
    },
  } as typeof base.ctx
  // The row's last quote was refused for the address.
  await ctx.db.insert("prep_quote", { document_ref: docId(c), offers: [], quote_error: REFUSAL })
  return { ...base, ctx, cotations }
}

type Ctx = Parameters<typeof prepProposeAddressFix>[0]

async function staged(
  ctx: Ctx,
  input: PrepProposeAddressFixInput,
): Promise<PrepProposeAddressFixInput> {
  const res = await prepProposeAddressFixPreflight(ctx, input)
  if ("error" in res) throw new Error(`the preflight refused: ${res.error.code}`)
  return { ...input, ...res.pinnedParams }
}

const propose = (c: GoldenCase, corrected: PrepProposeAddressFixInput["corrected"]) => ({
  document_ref: docId(c),
  refusal_reason: "postal code invalid",
  corrected,
})

describe("prep_propose_address_fix: staging", () => {
  it("pins the before/after, the changed fields and the row's recorded refusal", async () => {
    const c = badZipCase()
    const { ctx } = await fixCtx(c)
    const res = await prepProposeAddressFixPreflight(ctx, propose(c, { postalCode: "53424" }))
    if ("error" in res) throw new Error(res.error.message)
    const shown = res.pinnedParams.shown_fix
    expect(shown.changed).toEqual(["postalCode"])
    expect(shown.before).toMatchObject({
      postalCode: "5342",
      city: "Remagen",
      countryIsoCode: "DE",
    })
    expect(shown.after).toMatchObject({
      postalCode: "53424",
      city: "Remagen",
      street: "Werkstr. 6",
    })
    // The recorded refusal wins over the caller's paraphrase.
    expect(shown.refusal).toBe(REFUSAL)
  })

  it("refuses, before anyone is asked: a country, an empty field, no change, no refusal, a bad ZIP", async () => {
    const c = badZipCase()
    const { ctx } = await fixCtx(c)
    const code = async (input: unknown) => {
      const r = await prepProposeAddressFixPreflight(ctx, input as PrepProposeAddressFixInput)
      return "error" in r ? r.error.code : "ok"
    }
    expect(await code(propose(c, { countryIsoCode: "AT" } as never))).toBe("invalid_input")
    expect(await code(propose(c, { city: "  " }))).toBe("invalid_input")
    expect(await code(propose(c, { postalCode: "5342" }))).toBe("address_fix_no_change")
    expect(await code({ document_ref: docId(c), corrected: { postalCode: "53424" } })).toBe(
      "invalid_input",
    )
    const us = badZipCase({
      id: "case-702",
      doc: { ...badZipCase().doc, counterparty_country: "US", shopify_order_id: "7300702" },
      order: {
        shippingAddress: { ...ORDER_SITE, countryCode: "US", zip: "1900", city: "Broomall" },
      },
    })
    const usCtx = (await fixCtx(us)).ctx
    const r = await prepProposeAddressFixPreflight(usCtx, propose(us, { postalCode: "ABCDE" }))
    expect("error" in r && r.error.code).toBe("address_fix_invalid")
  })
})

describe("prep_propose_address_fix: approval", () => {
  it("writes the correction to the row only, ships to it and quotes again", async () => {
    const c = badZipCase()
    const { ctx, calls, cotations } = await fixCtx(c)
    // Nothing changes while the proposal waits for a person.
    const params = await staged(ctx, propose(c, { postalCode: "53424" }))
    expect(
      (await shipmentDraftCreate(ctx, { document_ref: docId(c) })).recipient_address,
    ).toMatchObject({ postalCode: "5342" })

    const res = await prepProposeAddressFix(ctx, params)
    expect(res.changed).toEqual(["postalCode"])
    expect(res.recipient_address).toMatchObject({ postalCode: "53424", street: "Werkstr. 6" })
    expect(res.address_check?.fix).toMatchObject({ fields: ["postalCode"], reason: REFUSAL })
    expect(res.quote).toEqual({ offers: 1, error: null })

    const rows = (await ctx.db.findMany("prep_order_state", {
      where: { order_key: "so:7300701" },
      limit: 1,
    })) as Array<{ address_fix?: { fields: Record<string, string> } }>
    expect(rows[0]?.address_fix?.fields).toEqual({ postalCode: "53424" })
    // Tied to what it corrects: the country and the postal code as the card showed them.
    expect((rows[0]?.address_fix as { before?: unknown } | undefined)?.before).toEqual({
      postalCode: "5342",
      countryIsoCode: "DE",
    })
    // The quote went out with the corrected postal code, and the row's refusal is cleared.
    expect(cotations.some((u) => u.includes("53424"))).toBe(true)
    const quoteRow = (await ctx.db.findMany("prep_quote", {
      where: { document_ref: docId(c) },
      limit: 1,
    })) as Array<{ quote_error?: string | null; offers?: unknown[] }>
    expect(quoteRow[0]?.quote_error).toBeNull()
    expect(quoteRow[0]?.offers).toHaveLength(1)
    // Neither the order nor the contact is written.
    expect(
      calls.filter((t) => /orders_update|order_update|contacts_write|address_upsert/.test(t)),
    ).toEqual([])
    // The label path ships to the correction.
    const draft = await shipmentDraftCreate(ctx, { document_ref: docId(c) })
    expect(draft.recipient_address).toMatchObject({ postalCode: "53424", phone: "+492642111111" })
  })

  it("an invoice with no store order behind it ships to the correction and quotes with it", async () => {
    // The row is keyed by the invoice itself (`doc:`), and the address comes from the invoice.
    const c = badZipCase({
      id: "case-703",
      doc: { ...badZipCase().doc, counterparty_contact_id: null, shopify_order_id: null },
      order: undefined,
    })
    const { ctx, cotations } = await fixCtx(c)
    const params = await staged(ctx, propose(c, { postalCode: "53424" }))
    const res = await prepProposeAddressFix(ctx, params)
    expect(res.order_key).toBe(`doc:${docId(c)}`)
    expect(res.recipient_address).toMatchObject({ postalCode: "53424" })
    expect(res.address_check?.fix).toMatchObject({ fields: ["postalCode"] })
    expect(cotations.some((u) => u.includes("53424"))).toBe(true)
    const draft = await shipmentDraftCreate(ctx, { document_ref: docId(c) })
    expect(draft.recipient_address).toMatchObject({ postalCode: "53424" })
  })

  it("refuses when the row's address changed after the card was shown", async () => {
    const c = badZipCase()
    const { ctx } = await fixCtx(c)
    const params = await staged(ctx, propose(c, { postalCode: "53424" }))
    c.order!.shippingAddress = { ...ORDER_SITE, zip: "53425" }
    const err = await prepProposeAddressFix(ctx, params).catch((e: unknown) => e)
    expect((err as { code?: string }).code).toBe("address_fix_stale")
    const rows = await ctx.db.findMany("prep_order_state", { limit: 10 })
    expect(rows.some((r) => (r as { address_fix?: unknown }).address_fix)).toBe(false)
  })

  it("refuses a call nobody saw a card for", async () => {
    const c = badZipCase()
    const { ctx } = await fixCtx(c)
    const err = await prepProposeAddressFix(ctx, propose(c, { postalCode: "53424" })).catch(
      (e: unknown) => e,
    )
    expect((err as { code?: string }).code).toBe("address_fix_stale")
  })

  it("lapses when the order's address is edited in the store", async () => {
    const c = badZipCase()
    const { ctx } = await fixCtx(c)
    await prepProposeAddressFix(ctx, await staged(ctx, propose(c, { postalCode: "53424" })))
    c.order!.shippingAddress = { ...ORDER_SITE, address1: "Werkstr. 9", zip: "53424" }
    const draft = await shipmentDraftCreate(ctx, { document_ref: docId(c) })
    expect(draft.recipient_address).toMatchObject({ street: "Werkstr. 9", postalCode: "53424" })
    expect(draft.address_check?.fix).toBeUndefined()
  })

  it("a second correction builds on the first, against the same order address", async () => {
    const c = badZipCase()
    const { ctx } = await fixCtx(c)
    await prepProposeAddressFix(ctx, await staged(ctx, propose(c, { postalCode: "53424" })))
    const second = await staged(ctx, propose(c, { street: "Werkstrasse 6" }))
    expect(second.shown_fix?.before).toMatchObject({ postalCode: "53424" })
    const res = await prepProposeAddressFix(ctx, second)
    expect(res.recipient_address).toMatchObject({ street: "Werkstrasse 6", postalCode: "53424" })
    expect(res.address_check?.fix?.fields).toEqual(["street", "postalCode"])
  })
})

describe("prep_propose_address_fix: the approval card", () => {
  it("shows the refusal, each changed field before and after, and the resulting address", async () => {
    const c = badZipCase()
    const { ctx } = await fixCtx(c)
    const params = await staged(ctx, propose(c, { postalCode: "53424", city: "Remagen-Kripp" }))
    const card = await summarizeAddressFix(params, undefined, {
      context: { order_name: "#7300701" },
    })
    expect(card.kind).toBe("address_fix")
    expect(card.title).toBe("Correct the shipping address of #7300701")
    expect(card.lines[0]).toBe(`Boxtal refused the quote: ${REFUSAL}`)
    expect(card.lines).toContain("City: Remagen -> Remagen-Kripp")
    expect(card.lines).toContain("Postal code: 5342 -> 53424")
    expect(card.lines.join("\n")).toContain("Werkstr. 6, 53424 Remagen-Kripp, DE")
  })

  it("the label card says the address was corrected after a refusal", async () => {
    const c = badZipCase()
    const { ctx } = await fixCtx(c)
    await prepProposeAddressFix(ctx, await staged(ctx, propose(c, { postalCode: "53424" })))
    const draft = await shipmentDraftCreate(ctx, { document_ref: docId(c) })
    const card = await summarizeCreateShipment(
      { draft_id: docId(c), offer_code: "DHLE-Express", quoted_price_ttc: 24 },
      undefined,
      { context: { ...draft, address_check: { ...draft.address_check, state: "match" } } },
    )
    expect(card.lines.join("\n")).toContain(
      "postal code corrected by a person after Boxtal refused it",
    )
  })
})

describe("prep_propose_address_fix: gated-tool contract", () => {
  const manifest = JSON.parse(
    readFileSync(join(import.meta.dir, "..", "app.manifest.json"), "utf8"),
  )
  const tool = manifest.tools.prep_propose_address_fix

  it("is gated, never auto-approved, preflighted and pinned", () => {
    expect(tool.gated).toBe(true)
    expect(tool.noAutoApprove).toBe(true)
    expect(tool.preflight).toBe("prepProposeAddressFixPreflight")
    expect(tool.pinnedParams).toEqual(["shown_fix"])
    expect(tool.summarizer).toBe("summarizeAddressFix")
    expect(tool.writesToTable).toBe("app_shipping.prep_order_state")
    expect(tool.params.required).toEqual(["document_ref", "refusal_reason", "corrected"])
    expect(tool.params.properties.corrected.additionalProperties).toBe(false)
    expect(Object.keys(tool.params.properties.corrected.properties).sort()).toEqual([
      "city",
      "postalCode",
      "state",
      "street",
    ])
    expect(manifest.schema.prep_order_state.fields.address_fix).toEqual({
      type: "json",
      required: false,
    })
  })

  it("its handler, preflight and summarizer are exported from the bundle entry", () => {
    const h = handlers as Record<string, unknown>
    expect(typeof h[tool.handler]).toBe("function")
    expect(typeof h[tool.preflight]).toBe("function")
    expect(typeof h[tool.summarizer]).toBe("function")
  })

  it("the guidance says when to propose: only from the refusal and the order's own data", () => {
    const text = manifest.agentInstructions.sections
      .filter((s: { tools: string[] }) => s.tools.includes("prep_propose_address_fix"))
      .map((s: { text: string }) => s.text)
      .join("\n")
    expect(tool.description).toContain("Never invent a street")
    expect(text).toContain("never invent a street")
    expect(text).toContain("Never change an address any other way")
  })
})
