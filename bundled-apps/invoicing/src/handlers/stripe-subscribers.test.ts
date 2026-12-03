// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Stripe invoices in mode A (Liaison issues card payments' invoices) and mode B (Stripe does),
// handled by invoicing's subscribers on the in-memory store. The real Postgres proofs of the
// money paths (one document under replay and concurrency, the legal date) are in the api
// integration suite.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test"
import { seedConfirmedIdentity } from "../einvoicing/test-fixtures"
import { lineTax } from "../money"
import { deferredRetryJobHandler } from "./deferred-dispatch"
import { reconcileStripePayments } from "./reconcile-stripe-payments"
import {
  collectedAtRate,
  onStripeInvoiceFinalized,
  type StripeInvoicePayload,
} from "./stripe-invoice-finalized"
import {
  onStripeInvoiceClosed,
  onStripeInvoicePaid,
  onStripeInvoicePaymentFailed,
} from "./stripe-invoice-paid"
import { CONTACT, finalized, invoices, parks, stripeCtx, stripeDb } from "./stripe-money.testkit"
import { invoiceFromStripePayment, onStripePaymentUnmatched } from "./stripe-payment-unmatched"
import { stripeProductRateDelete, stripeProductRatesList } from "./stripe-product-rates"
import { onStripeRefundCreated } from "./stripe-refund-created"
import { deferredTaxOverride, deferredTaxOverridePreflight } from "./tax-override"

/** VIES confirming every VAT number (the reverse charge needs a validated one). */
const viesConfirmsAll = async () => ({
  status: 200,
  headers: {},
  body: JSON.stringify({ isValid: true, userError: "VALID", name: "---", address: "---" }),
})

afterEach(() => setSystemTime())

describe("Stripe invoices handled by invoicing", () => {
  test("a finalized invoice above zero issues one Liaison invoice and a replay gives one document", async () => {
    const db = stripeDb()
    const ctx = stripeCtx(db)
    const first = await onStripeInvoiceFinalized({ data: finalized() }, ctx)
    expect(first.status).toBe("ok")
    const again = await onStripeInvoiceFinalized({ data: finalized() }, ctx)
    expect(again).toMatchObject({ status: "skipped", reason: "duplicate_document" })
    const docs = invoices(db)
    expect(docs).toHaveLength(1)
    const doc = docs[0] as Record<string, unknown>
    expect(doc.external_ref).toBe("stripe:in_1")
    expect(doc.due_at).toBe(doc.issued_at)
    expect(String(doc.grand_total_minor)).toBe("12000")
    const line = db.__all("document_lines").find((l) => l.document_id === doc.id) as Record<
      string,
      unknown
    >
    expect(String(line.description)).toContain("2026-11-01 to 2026-11-30")
    expect(Number(line.tax_rate_bp)).toBe(2000)
    // The Stripe invoice is told which document it became.
    expect(ctx.calls.some((c) => c.tool === "stripe:invoice_document_link")).toBe(true)
  })

  test("an e-invoice its issuer cannot sign waits on the issuer, never on the buyer, and raises one item for the people who edit the issuer", async () => {
    // The issuer profile has a one-line address and no SIREN; the e-invoicing gate enforces.
    const db = stripeDb("liaison", { siren: null })
    await seedConfirmedIdentity(db, {
      contact_id: CONTACT,
      siren: "900000001",
      name: "Lumen Studio SAS",
      postcode: "69001",
      city: "Lyon",
    })
    const ctx = stripeCtx(db)
    const business = (id: string) =>
      finalized({
        stripe_invoice_id: id,
        customer: {
          name: "Lumen Studio SAS",
          email: "billing@lumen.example",
          country: "FR",
          address: "3 rue Neuve, 69001 Lyon",
          vat_id: "FR68900000001",
        },
      })
    const r = await onStripeInvoiceFinalized({ data: business("in_1") }, ctx)
    expect(r).toMatchObject({ status: "deferred", reason: "awaiting_dependency" })
    expect(invoices(db)).toHaveLength(0)
    expect(parks(db)[0]).toMatchObject({
      status: "awaiting_dependency",
      reason: "issuer_incomplete",
      blocked_on: { kind: "issuer_incomplete", issuer_profile_id: "iss-1" },
    })
    expect(parks(db)[0]?.contact_id ?? null).toBeNull()
    expect(ctx.emitted.filter((e) => e.action === "identity_missing")).toHaveLength(0)
    const items = ctx.emitted.filter(
      (e) => e.entity === "einvoicing" && e.action === "issuer_incomplete",
    )
    expect(items).toHaveLength(1)
    expect(String((items[0]?.data as { text?: string } | undefined)?.text)).toContain(
      "Stripe invoice ST-0001 cannot be issued: your company's SIREN, street address, postcode and city are missing.",
    )
    // A second invoice waits on the same issuer: no second item.
    await onStripeInvoiceFinalized({ data: business("in_2") }, ctx)
    expect(parks(db)).toHaveLength(2)
    expect(
      ctx.emitted.filter((e) => e.entity === "einvoicing" && e.action === "issuer_incomplete"),
    ).toHaveLength(1)
  })

  test("an invoice parked for a missing address issues once the address is in Stripe: the retry reads the invoice again", async () => {
    const db = stripeDb()
    const noAddress = finalized({
      customer: { name: "Lumen Studio", email: "billing@lumen.example", country: "FR" },
    })
    const ctx = stripeCtx(db)
    const parked = await onStripeInvoiceFinalized({ data: noAddress }, ctx)
    expect(parked).toMatchObject({ status: "deferred", reason: "awaiting_data" })
    expect(parks(db)[0]?.reason).toBe("customer_address_missing")

    // The Stripe app cannot answer: the stored payload is retried and still waits.
    const cronCtx = ctx as unknown as Parameters<typeof deferredRetryJobHandler>[1]
    await deferredRetryJobHandler(undefined, cronCtx, { now: new Date(Date.UTC(2030, 0, 1)) })
    expect(invoices(db)).toHaveLength(0)

    // The address was added in Stripe: the Stripe app answers the invoice as it reads now.
    const reads: unknown[] = []
    const fresh = stripeCtx(db, {
      executeTool: (async (tool: string, params: unknown) => {
        if (tool !== "stripe:invoice_payload")
          return { status: "error", error: { code: "tool_not_found", message: "absent" } }
        reads.push(params)
        return { status: "completed", result: { invoice: finalized() } }
      }) as never,
    })
    await deferredRetryJobHandler(
      undefined,
      fresh as unknown as Parameters<typeof deferredRetryJobHandler>[1],
      { now: new Date(Date.UTC(2030, 0, 2)) },
    )
    expect(reads).toEqual([{ stripeInvoiceId: "in_1" }])
    const docs = invoices(db)
    expect(docs).toHaveLength(1)
    expect(String(docs[0]?.external_ref)).toBe("stripe:in_1")
    expect(JSON.stringify(docs[0])).toContain("3 rue Neuve")
  })

  test("a parked invoice voided in Stripe is dropped from the parked list once its buyer is complete, never numbered", async () => {
    const db = stripeDb()
    const ctx = stripeCtx(db)
    const parked = await onStripeInvoiceFinalized(
      {
        data: finalized({
          customer: { name: "Lumen Studio", email: "billing@lumen.example", country: "FR" },
        }),
      },
      ctx,
    )
    expect(parked).toMatchObject({ status: "deferred", reason: "awaiting_data" })

    for (const status of ["void", "uncollectible"]) {
      const fresh = stripeCtx(db, {
        executeTool: (async (tool: string) =>
          tool === "stripe:invoice_payload"
            ? { status: "completed", result: { invoice: finalized({ status }) } }
            : { status: "error", error: { code: "tool_not_found", message: "absent" } }) as never,
      })
      await deferredRetryJobHandler(
        undefined,
        fresh as unknown as Parameters<typeof deferredRetryJobHandler>[1],
        { now: new Date(Date.UTC(2030, 0, 2)) },
      )
      expect(invoices(db)).toHaveLength(0)
    }
    expect(db.__all("__sequences")).toHaveLength(0)
    const park = parks(db)[0] as Record<string, unknown>
    expect(park.status).toBe("resolved")
    expect(park.reason).toBe("not_open_in_stripe")
  })

  describe("a parked invoice past its last automatic retry", () => {
    const noAddress = () =>
      finalized({
        customer: { name: "Lumen Studio", email: "billing@lumen.example", country: "FR" },
      })
    const buyer = finalized().customer
    type Answers = { buyers?: unknown[]; invoice?: unknown }
    /** The Stripe app: `reconcile_candidates` knows `buyers`, `invoice_payload` reads `invoice`. */
    const stripeApp = (answers: Answers, calls: Array<{ tool: string; params: unknown }> = []) =>
      (async (tool: string, params: unknown) => {
        calls.push({ tool, params })
        if (tool === "stripe:reconcile_candidates") {
          const asked = ((params as { buyers?: string[] }).buyers ?? []) as string[]
          return {
            status: "completed",
            result: {
              invoices: [],
              refunds: [],
              buyers: (answers.buyers ?? []).filter((b) =>
                asked.includes((b as { customer_id: string }).customer_id),
              ),
            },
          }
        }
        if (tool === "stripe:invoice_payload" && answers.invoice)
          return { status: "completed", result: { invoice: answers.invoice } }
        return { status: "error", error: { code: "tool_not_found", message: "absent" } }
      }) as never
    const sweep = (ctx: unknown, hour: number) =>
      deferredRetryJobHandler(
        undefined,
        ctx as unknown as Parameters<typeof deferredRetryJobHandler>[1],
        { now: new Date(Date.UTC(2030, 0, 1, hour)) },
      )
    /** Park the invoice and let every automatic retry pass while Stripe still lacks the buyer. */
    async function exhausted(db: ReturnType<typeof stripeDb>, payload = noAddress()) {
      const ctx = stripeCtx(db, { executeTool: stripeApp({ invoice: noAddress() }) })
      await onStripeInvoiceFinalized({ data: payload }, ctx)
      for (let i = 0; i < 12; i++) await sweep(ctx, i * 2)
      expect(parks(db)[0]?.retry_count).toBe(10)
      return ctx
    }

    test("is not retried, and Stripe is not asked for it, while the buyer is still incomplete", async () => {
      const db = stripeDb()
      await exhausted(db)
      const calls: Array<{ tool: string; params: unknown }> = []
      const ctx = stripeCtx(db, {
        executeTool: stripeApp(
          { buyers: [{ customer_id: "cus_1", contact_id: null, customer: noAddress().customer }] },
          calls,
        ),
      })
      for (let i = 0; i < 5; i++) {
        await reconcileStripePayments(ctx)
        await sweep(ctx, 48 + 24 * i)
      }
      expect(calls.filter((c) => c.tool === "stripe:invoice_payload")).toHaveLength(0)
      // Far past the dead-letter age: it still waits, it is never given up on.
      await sweep(ctx, 24 * 60)
      expect(parks(db)[0]?.status).toBe("awaiting_data")
      expect(invoices(db)).toHaveLength(0)
      expect(db.__all("__sequences")).toHaveLength(0)
    })

    test("a person's click issues it with the buyer as Stripe holds it now", async () => {
      const db = stripeDb()
      await exhausted(db)
      const still = stripeCtx(db, { executeTool: stripeApp({ invoice: noAddress() }) })
      const refused = await invoiceFromStripePayment(still, { stripeInvoiceId: "in_1" })
      expect(refused).toMatchObject({ status: "error", error: { code: "not_issued" } })
      expect(JSON.stringify(refused)).toContain("customer_address_missing")

      const ctx = stripeCtx(db, { executeTool: stripeApp({ invoice: finalized() }) })
      expect(await invoiceFromStripePayment(ctx, { stripeInvoiceId: "in_1" })).toMatchObject({
        status: "completed",
      })
      expect(invoices(db)).toHaveLength(1)
      expect(parks(db)[0]?.status).toBe("resolved")
    })

    test("above the issuer's approval threshold the invoice issues by itself, with no card", async () => {
      const db = stripeDb("liaison", { invoice_approval_threshold_minor: "100" })
      const asked: unknown[] = []
      const ctx = stripeCtx(db, {
        requestApproval: (async (r: unknown) => {
          asked.push(r)
          return { approval_id: "ap-1" }
        }) as never,
      })
      expect((await onStripeInvoiceFinalized({ data: finalized() }, ctx)).status).toBe("ok")
      expect(asked).toHaveLength(0)
      expect(invoices(db)).toHaveLength(1)
    })

    test("a buyer completed into another wait leaves one open park, not two", async () => {
      const db = stripeDb()
      await exhausted(db)
      const ctx = stripeCtx(db, {
        executeTool: stripeApp({
          buyers: [{ customer_id: "cus_1", contact_id: null, customer: buyer }],
          // Stripe's own total is far from what its lines come to: a person decides.
          invoice: finalized({ total_minor: "99900" }),
        }),
      })
      await invoiceFromStripePayment(ctx, { stripeInvoiceId: "in_1" })
      const open = parks(db).filter((p) => p.status !== "resolved")
      expect(open.map((p) => p.reason)).toEqual(["stripe_total_mismatch"])
      expect(invoices(db)).toHaveLength(0)
    })
  })

  test("a person is told which invoice waits for its buyer, until it no longer does", async () => {
    const db = stripeDb()
    const ctx = stripeCtx(db)
    const payload = finalized({
      customer: { name: "Lumen Studio", email: "billing@lumen.example", country: "FR" },
    })
    await onStripeInvoiceFinalized({ data: payload }, ctx)
    await onStripeInvoiceFinalized({ data: payload }, ctx)
    const items = () =>
      ctx.emitted.filter((e) => e.entity === "stripe_invoice" && e.action === "needs_person")
    expect(items()).toHaveLength(1)
    const id = String(parks(db)[0]?.id)
    expect(items()[0]).toMatchObject({
      entityId: id,
      data: { stripe_invoice_id: "in_1", resolved: false },
    })
    expect(JSON.stringify(items()[0])).toContain("no billing address in Stripe")

    await onStripeInvoiceFinalized({ data: finalized() }, ctx)
    expect(invoices(db)).toHaveLength(1)
    expect(items().slice(1)).toMatchObject([{ entityId: id, data: { resolved: true } }])
  })

  test("a voided Stripe invoice resolves its park at once", async () => {
    const db = stripeDb()
    const ctx = stripeCtx(db)
    await onStripeInvoiceFinalized(
      {
        data: finalized({
          customer: { name: "Lumen Studio", email: "billing@lumen.example", country: "FR" },
        }),
      },
      ctx,
    )
    await onStripeInvoiceClosed({ data: finalized({ status: "void" }) }, ctx, "voided")
    const park = parks(db)[0] as Record<string, unknown>
    expect(park.status).toBe("resolved")
    expect(park.reason).toBe("not_open_in_stripe")
  })

  test("a tax difference of 2 minor units on a line parks for review and 1 does not", async () => {
    // Inclusive price: 49.99 with 20% inside is 41.66 before tax, on which Liaison computes 8.33.
    const line = (tax: string) => ({
      description: "Seat",
      quantity: 1,
      unit_amount_excl_minor: "4166",
      tax_rate_bp: 2000,
      tax_minor: tax,
    })
    const off1 = stripeDb()
    const r1 = await onStripeInvoiceFinalized(
      finalized({ total_minor: "5000", lines: [line("834")] }),
      stripeCtx(off1),
    )
    expect(r1.status).toBe("ok")
    // Issued at the charge, to the minor unit: the unit Stripe's tax differs by is a rounding line.
    expect(String((invoices(off1)[0] as Record<string, unknown>).grand_total_minor)).toBe("5000")

    const off2 = stripeDb()
    const ctx2 = stripeCtx(off2)
    const r2 = await onStripeInvoiceFinalized(
      finalized({ total_minor: "5001", lines: [line("835")] }),
      ctx2,
    )
    expect(r2).toMatchObject({ status: "deferred" })
    expect(invoices(off2)).toHaveLength(0)
    const park = parks(off2)[0] as Record<string, unknown>
    expect((park.blocked_on as Record<string, unknown>).kind).toBe("tax_check")
    expect(
      ctx2.emitted.some((e) => e.entity === "deferred" && e.action === "stripe_tax_review"),
    ).toBe(true)
    // No number was taken.
    expect(off2.__all("__sequences")).toHaveLength(0)
  })

  describe("a line Stripe charged no tax on is judged at the rate Liaison's own tax rule gives the buyer", () => {
    // What the Stripe app sends for a line with no taxes: the tax charged (none), and no rate.
    const untaxed = (over: Partial<StripeInvoicePayload> = {}) =>
      finalized({
        total_minor: "10000",
        tax_minor: "0",
        lines: [
          {
            description: "Pro plan",
            quantity: 1,
            unit_amount_excl_minor: "10000",
            tax_minor: "0",
            period_start: "2026-11-01",
            period_end: "2026-11-30",
          },
        ],
        ...over,
      })

    test("a French consumer charged no tax parks on the tax mismatch: Liaison's rule says 20 %", async () => {
      const db = stripeDb()
      const ctx = stripeCtx(db)
      const r = await onStripeInvoiceFinalized(untaxed(), ctx)
      expect(r).toMatchObject({ status: "deferred" })
      expect(invoices(db)).toHaveLength(0)
      const park = parks(db)[0] as Record<string, unknown>
      expect(park.reason).toBe("stripe_tax_mismatch")
      const blocked = park.blocked_on as Record<string, unknown>
      expect(blocked.kind).toBe("tax_check")
      expect(blocked.lines).toEqual([
        {
          position: 1,
          description: "Pro plan",
          tax_rate_bp: 2000,
          computed_minor: "2000",
          stripe_minor: "0",
        },
      ])
      expect(
        ctx.emitted.some((e) => e.entity === "deferred" && e.action === "stripe_tax_review"),
      ).toBe(true)
      expect(db.__all("__sequences")).toHaveLength(0)
    })

    test("a business in another member state with its VAT number issues at 0 % (reverse charge)", async () => {
      const db = stripeDb()
      const r = await onStripeInvoiceFinalized(
        untaxed({
          customer: {
            name: "Tonwerk Audio GmbH",
            email: "billing@tonwerk.example",
            country: "DE",
            address: "Industriestrasse 12, 80807 München",
            vat_id: "DE000000000",
          },
        }),
        // VIES confirms the buyer's number: only a validated number earns the reverse charge.
        stripeCtx(db, { fetch: viesConfirmsAll }),
      )
      expect(r.status).toBe("ok")
      const doc = invoices(db)[0] as Record<string, unknown>
      expect(doc.tax_treatment).toBe("eu_reverse_charge")
      expect(String(doc.grand_total_minor)).toBe("10000")
      expect(String(doc.tax_total_minor)).toBe("0")
    })

    test("a buyer outside the EU issues at 0 % (export)", async () => {
      const db = stripeDb()
      const r = await onStripeInvoiceFinalized(
        untaxed({
          customer: {
            name: "Lumen Inc",
            email: "billing@lumen-us.example",
            country: "US",
            address: "1 Main St, Austin TX 78701",
          },
        }),
        stripeCtx(db),
      )
      expect(r.status).toBe("ok")
      expect(String((invoices(db)[0] as Record<string, unknown>).grand_total_minor)).toBe("10000")
    })

    /** One line at an explicit rate, as Stripe states a manual tax rate (0 % included). */
    const rated = (rateBp: number, over: Partial<StripeInvoicePayload> = {}) => {
      const tax = Math.round((10000 * rateBp) / 10000)
      return finalized({
        total_minor: String(10000 + tax),
        tax_minor: String(tax),
        lines: [
          {
            description: "Pro plan",
            quantity: 1,
            unit_amount_excl_minor: "10000",
            tax_rate_bp: rateBp,
            tax_minor: String(tax),
            period_start: "2026-11-01",
            period_end: "2026-11-30",
          },
        ],
        ...over,
      })
    }

    test("an explicit 0 % line (a manual 0 % rate, or Stripe Tax not collecting) for a French consumer parks: Liaison's rate is 20 %", async () => {
      const db = stripeDb()
      const r = await onStripeInvoiceFinalized(rated(0), stripeCtx(db))
      expect(r).toMatchObject({ status: "deferred" })
      expect(invoices(db)).toHaveLength(0)
      const park = parks(db)[0] as Record<string, unknown>
      expect(park.reason).toBe("stripe_tax_mismatch")
      const blocked = park.blocked_on as Record<string, unknown>
      expect(blocked.lines).toEqual([
        {
          position: 1,
          description: "Pro plan",
          tax_rate_bp: 0,
          liaison_rate_bp: 2000,
          computed_minor: "2000",
          stripe_minor: "0",
        },
      ])
      expect(String(blocked.detail)).toContain("Liaison's rate for this customer is 20 %")
      expect(String(blocked.detail)).toContain("deferred_tax_override")
    })

    test("a French reduced rate (5.5 %) parks: nothing in Liaison says the product takes it, and the review says so", async () => {
      const db = stripeDb()
      expect((await onStripeInvoiceFinalized(rated(550), stripeCtx(db))).status).toBe("deferred")
      expect(invoices(db)).toHaveLength(0)
      const park = parks(db)[0] as Record<string, unknown>
      expect(park.reason).toBe("stripe_tax_mismatch")
      const blocked = park.blocked_on as Record<string, unknown>
      expect((blocked.lines as Array<Record<string, unknown>>)[0]).toMatchObject({
        tax_rate_bp: 550,
        liaison_rate_bp: 2000,
        reduced_rate: true,
      })
      expect(String(blocked.detail)).toContain("5.5 % is a French reduced rate")
      expect(String(blocked.detail)).toContain("shopify_reported keeps Stripe's 5.5 %")
    })

    test("another country's rate on a French consumer's line parks too", async () => {
      const db = stripeDb()
      await onStripeInvoiceFinalized(rated(1900), stripeCtx(db))
      expect((parks(db)[0] as Record<string, unknown>).reason).toBe("stripe_tax_mismatch")
    })

    test("an issuer with no VAT number charged no VAT: it parks, saying Liaison cannot issue a franchise or exempt invoice yet and what works", async () => {
      for (const payload of [untaxed(), rated(0)]) {
        const db = stripeDb("liaison", { vat_id: null })
        const r = await onStripeInvoiceFinalized(payload, stripeCtx(db))
        expect(r.status).toBe("deferred")
        expect(invoices(db)).toHaveLength(0)
        const detail = String(
          ((parks(db)[0] as Record<string, unknown>).blocked_on as Record<string, unknown>).detail,
        )
        expect(detail).toContain("art. 293 B du CGI")
        expect(detail).toContain("let Stripe send the invoices of card payments")
        // A VAT-registered issuer that has not entered its number is told that first.
        const addNumber = detail.indexOf("add your VAT number in the issuer profile")
        expect(addNumber).toBeGreaterThan(-1)
        expect(addNumber).toBeLessThan(detail.indexOf("art. 293 B du CGI"))
      }
    })

    test("an issuer under the EU-wide EUR 10,000 threshold, not in the OSS: an Italian consumer at French VAT issues", async () => {
      const itConsumer = {
        customer: {
          name: "Giulia Esempio",
          email: "giulia@esempio.example",
          country: "IT",
          address: "Via Roma 1, 20121 Milano",
        },
      }
      const below = stripeDb("liaison", { vat_eu_b2c_below_threshold: true })
      expect(
        (await onStripeInvoiceFinalized(rated(2000, itConsumer), stripeCtx(below))).status,
      ).toBe("ok")
      // In the OSS, the Italian rate (22 %) is owed: French VAT parks.
      const oss = stripeDb()
      await onStripeInvoiceFinalized(rated(2000, itConsumer), stripeCtx(oss))
      expect((parks(oss)[0] as Record<string, unknown>).reason).toBe("stripe_tax_mismatch")
    })

    test("a customer with no country in Stripe: the park says it was taken as the issuer's and how to fix it", async () => {
      const db = stripeDb()
      await onStripeInvoiceFinalized(
        rated(0, {
          customer: {
            name: "Lumen Studio",
            email: "billing@lumen.example",
            address: "3 rue Neuve, 69001 Lyon",
          },
        }),
        stripeCtx(db),
      )
      const blocked = (parks(db)[0] as Record<string, unknown>).blocked_on as Record<
        string,
        unknown
      >
      expect(String(blocked.detail)).toContain("the customer has no country in Stripe")
      expect(String(blocked.detail)).toContain("add the customer's billing country in Stripe")
    })

    test("deferred_tax_override decides a Stripe tax park: as_computed splits what was collected at Liaison's rate, shopify_reported keeps Stripe's", async () => {
      // The customer paid 100.00 with no VAT. French practice: VAT not collected is taken out of
      // the price paid, never added on top, so the invoice totals 100.00 = 83.33 + 16.67 at 20 %.
      for (const [mode, total, tax] of [
        ["as_computed", "10000", "1667"],
        ["shopify_reported", "10000", "0"],
      ] as const) {
        const db = stripeDb()
        const payload = rated(0)
        const ctx = stripeCtx(db, {
          executeTool: (async (tool: string) =>
            tool === "stripe:invoice_payload"
              ? { status: "completed", result: { invoice: payload } }
              : { status: "error", error: { code: "absent", message: "absent" } }) as never,
        })
        await onStripeInvoiceFinalized(payload, ctx)
        const park = parks(db)[0] as Record<string, unknown>
        // The host's context: the order flow's and the Stripe flow's at once.
        const host = { ...ctx, resolveContact: async () => ({ id: CONTACT }) }
        expect(
          await deferredTaxOverridePreflight(host, { deferred_id: String(park.id), mode }),
        ).toEqual({ ok: true })
        const res = await deferredTaxOverride(host, { deferred_id: String(park.id), mode })
        expect(res.status).toBe("completed")
        const doc = invoices(db)[0] as Record<string, unknown>
        expect(String(doc.grand_total_minor)).toBe(total)
        expect(String(doc.tax_total_minor)).toBe(tax)
        if (mode === "as_computed") expect(String(doc.subtotal_minor)).toBe("8333")
        expect(parks(db).every((p) => p.status === "resolved")).toBe(true)
      }
    })

    test("as_computed keeps every line's collected amount, quantities and discounts included: the invoice totals the charge", async () => {
      const db = stripeDb()
      const payload = finalized({
        total_minor: "25000",
        tax_minor: "0",
        lines: [
          {
            description: "Seat",
            quantity: 3,
            unit_amount_excl_minor: "5000",
            tax_rate_bp: 0,
            tax_minor: "0",
          },
          {
            description: "Setup",
            quantity: 1,
            unit_amount_excl_minor: "12000",
            discount_minor: "2000",
            tax_rate_bp: 0,
            tax_minor: "0",
          },
        ],
      })
      const ctx = stripeCtx(db, {
        executeTool: (async (tool: string) =>
          tool === "stripe:invoice_payload"
            ? { status: "completed", result: { invoice: payload } }
            : { status: "error", error: { code: "absent", message: "absent" } }) as never,
      })
      await onStripeInvoiceFinalized(payload, ctx)
      const park = parks(db)[0] as Record<string, unknown>
      const host = { ...ctx, resolveContact: async () => ({ id: CONTACT }) }
      const res = await deferredTaxOverride(host, {
        deferred_id: String(park.id),
        mode: "as_computed",
      })
      expect(res.status).toBe("completed")
      const doc = invoices(db)[0] as Record<string, unknown>
      expect(String(doc.grand_total_minor)).toBe("25000")
      // 150.00 -> 125.00 + 25.00; 100.00 -> 83.33 + 16.67.
      expect(String(doc.tax_total_minor)).toBe("4167")
      expect(String(doc.subtotal_minor)).toBe("20833")
    })

    test("as_computed splits a negative line (a Stripe proration credit) like a positive one: rounded half up on its size, the sign kept", async () => {
      // Every split is within one minor unit of the tax its net carries at the rate, whatever the
      // sign: issuing accepts the collected tax only that close.
      for (const paid of [-10000, -1, -99999, -12345, 0, 1, 10000, 12345, 99999]) {
        for (const rateBp of [2000, 550, 210, 1000]) {
          const [l] = collectedAtRate(
            [
              {
                description: "x",
                quantity: 1,
                unit_amount_excl_minor: String(paid),
                tax_minor: "0",
              },
            ],
            rateBp,
          ) as NonNullable<ReturnType<typeof collectedAtRate>>
          const excl = BigInt(String(l?.unit_amount_excl_minor))
          const tax = BigInt(String(l?.tax_minor))
          expect(excl + tax).toBe(BigInt(paid))
          const want = lineTax({ subtotal_minor: excl, tax_rate_bp: rateBp })
          const off = tax > want ? tax - want : want - tax
          expect(off <= 1n).toBe(true)
          // The same size splits the same way, positive or negative.
          if (paid < 0) {
            const [pos] = collectedAtRate(
              [
                {
                  description: "x",
                  quantity: 1,
                  unit_amount_excl_minor: String(-paid),
                  tax_minor: "0",
                },
              ],
              rateBp,
            ) as NonNullable<ReturnType<typeof collectedAtRate>>
            expect(String(pos?.unit_amount_excl_minor)).toBe(String(-excl))
          }
        }
      }
      // -100.00 at 20 %: -83.33 + -16.67, as lineTax computes -16.67 on -83.33.
      const [credit] = collectedAtRate(
        [{ description: "x", quantity: 1, unit_amount_excl_minor: "-10000", tax_minor: "0" }],
        2000,
      ) as NonNullable<ReturnType<typeof collectedAtRate>>
      expect(credit).toMatchObject({ unit_amount_excl_minor: "-8333", tax_minor: "-1667" })

      // The invoice of a plan change: the new plan, less a proration credit for the old one.
      const db = stripeDb()
      const payload = finalized({
        total_minor: "10000",
        tax_minor: "0",
        lines: [
          {
            description: "Team plan",
            quantity: 1,
            unit_amount_excl_minor: "20000",
            tax_rate_bp: 0,
            tax_minor: "0",
          },
          {
            description: "Unused time on Pro plan",
            quantity: 1,
            unit_amount_excl_minor: "-10000",
            tax_rate_bp: 0,
            tax_minor: "0",
          },
        ],
      })
      const ctx = stripeCtx(db, {
        executeTool: (async (tool: string) =>
          tool === "stripe:invoice_payload"
            ? { status: "completed", result: { invoice: payload } }
            : { status: "error", error: { code: "absent", message: "absent" } }) as never,
      })
      await onStripeInvoiceFinalized(payload, ctx)
      const park = parks(db)[0] as Record<string, unknown>
      const host = { ...ctx, resolveContact: async () => ({ id: CONTACT }) }
      const res = await deferredTaxOverride(host, {
        deferred_id: String(park.id),
        mode: "as_computed",
      })
      expect(res.status).toBe("completed")
      const doc = invoices(db)[0] as Record<string, unknown>
      // 200.00 -> 166.67 + 33.33; -100.00 -> -83.33 + -16.67.
      expect(String(doc.grand_total_minor)).toBe("10000")
      expect(String(doc.subtotal_minor)).toBe("8334")
      expect(String(doc.tax_total_minor)).toBe("1666")
    })

    describe("a person's decision that a product takes a reduced rate is remembered", () => {
      /** A French press subscription Stripe charged at `rateBp`, with its Stripe product. */
      const press = (id: string, rateBp: number, product = "prod_PRESS") => {
        const p = rated(rateBp, { stripe_invoice_id: id, number: `ST-${id}` })
        return {
          ...p,
          lines: (p.lines ?? []).map((l) => ({
            ...l,
            description: "Le Journal, monthly",
            product_id: product,
            price_id: `price_${product}`,
          })),
        }
      }
      /** The host's context, reading `current()` back from Stripe; who acts is `who`. */
      const hostOf = (
        db: ReturnType<typeof stripeDb>,
        current: () => StripeInvoicePayload,
        who: "person_approved" | "person_click" | "agent",
        // The execution's authority: the person's own scopes (a click), or the requester's
        // joined with the approver's (a card). Remembering a rate writes the invoicing settings.
        scopes: readonly string[] = ["invoicing:documents:write", "invoicing:settings:write"],
      ) => {
        const ctx = stripeCtx(db, {
          executeTool: (async (tool: string) =>
            tool === "stripe:invoice_payload"
              ? { status: "completed", result: { invoice: current() } }
              : { status: "error", error: { code: "absent", message: "absent" } }) as never,
        })
        return {
          ...ctx,
          resolveContact: async () => ({ id: CONTACT }),
          approval:
            who === "person_approved"
              ? {
                  approvalRequestId: "req-1",
                  approvalDeciderId: "person-1",
                  toolName: "invoicing:deferred_tax_override",
                }
              : null,
          turn: {
            get: async () => ({ agentId: who === "agent" ? "agent-1" : null, hasPerson: true }),
          },
          hasScope: async (scope: string) => scopes.includes(scope),
        }
      }

      test("the park offers it; remembered by a person, the product's next invoice at that rate issues, another rate or product still parks, and a removed rule parks again", async () => {
        const db = stripeDb()
        let current = press("in_1", 550)
        const host = hostOf(db, () => current, "person_approved")
        await onStripeInvoiceFinalized(current, host)
        const park = parks(db)[0] as Record<string, unknown>
        const blocked = park.blocked_on as Record<string, unknown>
        expect((blocked.lines as Array<Record<string, unknown>>)[0]).toMatchObject({
          tax_rate_bp: 550,
          liaison_rate_bp: 2000,
          product_ref: "prod_PRESS",
        })
        expect(String(blocked.detail)).toContain("remember_for_product")

        // Remembering is a person's decision: no auto-approve policy may answer it.
        expect(
          await deferredTaxOverridePreflight(host, {
            deferred_id: String(park.id),
            mode: "shopify_reported",
            remember_for_product: true,
          }),
        ).toEqual({ ok: true, noAutoApprove: true })
        // It keeps Stripe's rate: as_computed has nothing to remember.
        expect(
          await deferredTaxOverridePreflight(host, {
            deferred_id: String(park.id),
            mode: "as_computed",
            remember_for_product: true,
          }),
        ).toMatchObject({ error: { code: "invalid_params" } })

        const res = await deferredTaxOverride(host, {
          deferred_id: String(park.id),
          mode: "shopify_reported",
          remember_for_product: true,
        })
        expect(res).toMatchObject({
          status: "completed",
          remembered: [{ product_ref: "prod_PRESS", tax_rate_bp: 550 }],
        })
        expect(String((invoices(db)[0] as Record<string, unknown>).tax_total_minor)).toBe("550")
        expect(db.__all("stripe_product_rates")).toHaveLength(1)

        // Next month: the same product at 5.5 % issues on its own.
        current = press("in_2", 550)
        expect((await onStripeInvoiceFinalized(current, host)).status).toBe("ok")
        // Another rate on that product, or 5.5 % on another product: a person decides again.
        expect((await onStripeInvoiceFinalized(press("in_3", 210), host)).status).toBe("deferred")
        expect(
          (await onStripeInvoiceFinalized(press("in_4", 550, "prod_SOFTWARE"), host)).status,
        ).toBe("deferred")

        // The rule is listed, and once removed the product parks again.
        const listed = (await stripeProductRatesList(host, {})).items
        expect(listed).toMatchObject([
          {
            stripe_product_ref: "prod_PRESS",
            tax_rate_bp: 550,
            liaison_rate_bp: 2000,
            decided_by: "person-1",
          },
        ])
        const removed = await stripeProductRateDelete(host, { id: String(listed[0]?.id) })
        expect(removed).toMatchObject({ status: "completed", deleted: true })
        expect((await stripeProductRatesList(host, {})).items).toEqual([])
        expect((await onStripeInvoiceFinalized(press("in_5", 550), host)).status).toBe("deferred")
      })

      test("a person's own click remembers it too; an agent acting without a person's approval issues but never remembers", async () => {
        const clickDb = stripeDb()
        const one = press("in_1", 550)
        const click = hostOf(clickDb, () => one, "person_click")
        await onStripeInvoiceFinalized(one, click)
        const clicked = await deferredTaxOverride(click, {
          deferred_id: String((parks(clickDb)[0] as Record<string, unknown>).id),
          mode: "shopify_reported",
          remember_for_product: true,
        })
        expect(clicked).toMatchObject({ status: "completed" })
        expect(clickDb.__all("stripe_product_rates")).toHaveLength(1)

        const agentDb = stripeDb()
        const agent = hostOf(agentDb, () => one, "agent")
        await onStripeInvoiceFinalized(one, agent)
        const res = await deferredTaxOverride(agent, {
          deferred_id: String((parks(agentDb)[0] as Record<string, unknown>).id),
          mode: "shopify_reported",
          remember_for_product: true,
        })
        expect(res).toMatchObject({ status: "completed", remembered: [] })
        expect(String((res as { not_remembered?: string }).not_remembered)).toContain(
          "only a person",
        )
        expect(agentDb.__all("stripe_product_rates")).toHaveLength(0)
      })

      test("without invoicing settings access the invoice still issues at Stripe's rate, nothing is remembered, and the answer says why and who can", async () => {
        const documentsOnly = ["invoicing:documents:read", "invoicing:documents:write"]
        for (const who of ["person_click", "person_approved"] as const) {
          const db = stripeDb()
          const one = press("in_1", 550)
          const host = hostOf(db, () => one, who, documentsOnly)
          await onStripeInvoiceFinalized(one, host)
          const res = await deferredTaxOverride(host, {
            deferred_id: String((parks(db)[0] as Record<string, unknown>).id),
            mode: "shopify_reported",
            remember_for_product: true,
          })
          expect(res).toMatchObject({
            status: "completed",
            remembered: [],
            missing_scope: "invoicing:settings:write",
          })
          const why = String((res as { not_remembered?: string }).not_remembered)
          expect(why).toContain("invoicing settings")
          expect(why).toContain("admin")
          expect(why).toContain("kernel__request_scope")
          expect(why).toContain(who === "person_click" ? "you do not hold" : "the approver")
          expect(invoices(db)).toHaveLength(1)
          expect(String((invoices(db)[0] as Record<string, unknown>).tax_total_minor)).toBe("550")
          expect(db.__all("stripe_product_rates")).toHaveLength(0)
        }
      })

      test("a host that cannot say which scopes the person holds remembers nothing (the safe side)", async () => {
        const db = stripeDb()
        const one = press("in_1", 550)
        const { hasScope: _held, ...host } = hostOf(db, () => one, "person_click")
        await onStripeInvoiceFinalized(one, host)
        const res = await deferredTaxOverride(host, {
          deferred_id: String((parks(db)[0] as Record<string, unknown>).id),
          mode: "shopify_reported",
          remember_for_product: true,
        })
        expect(res).toMatchObject({ status: "completed", remembered: [] })
        expect(invoices(db)).toHaveLength(1)
        expect(db.__all("stripe_product_rates")).toHaveLength(0)
      })
    })

    test("a French consumer Stripe taxed at 20 % still issues", async () => {
      const db = stripeDb()
      const r = await onStripeInvoiceFinalized(finalized(), stripeCtx(db))
      expect(r.status).toBe("ok")
      expect(String((invoices(db)[0] as Record<string, unknown>).grand_total_minor)).toBe("12000")
    })
  })

  test("paid sets the charge's date, re-renders and reports collection once, and a paid-before-finalized issues first", async () => {
    setSystemTime(new Date(Date.UTC(2026, 10, 15, 12, 0)))
    const db = stripeDb()
    const ctx = stripeCtx(db)
    await onStripeInvoiceFinalized(finalized(), ctx)
    // Charged at 23:30 UTC on the 17th: the 18th in Paris.
    const paidAt = new Date(Date.UTC(2026, 10, 17, 23, 30)).toISOString()
    const paid = await onStripeInvoicePaid(finalized({ status: "paid", paid_at: paidAt }), ctx)
    expect(paid).toMatchObject({ status: "ok", paid_at: "2026-11-18" })
    await onStripeInvoicePaid(finalized({ status: "paid", paid_at: paidAt }), ctx)
    const doc = invoices(db)[0] as Record<string, unknown>
    expect(doc.payment_status).toBe("paid")
    const log = doc.lifecycle_log as Array<Record<string, unknown>>
    expect(log.filter((e) => e.event === "collection_due")).toHaveLength(1)
    expect(log.filter((e) => e.event === "marked_paid")).toHaveLength(1)

    const early = stripeDb()
    const r = await onStripeInvoicePaid(
      finalized({ status: "paid", paid_at: paidAt }),
      stripeCtx(early),
    )
    expect(r.status).toBe("ok")
    const born = invoices(early)
    expect(born).toHaveLength(1)
    expect((born[0] as Record<string, unknown>).payment_status).toBe("paid")
  })

  test("an invoice already paid when its finalized event is handled still triggers its collection report once on invoice.paid", async () => {
    const db = stripeDb()
    const ctx = stripeCtx(db)
    const paidAt = new Date(Date.UTC(2026, 10, 17, 10, 0)).toISOString()
    // The finalized event re-read the invoice after the card was charged: the document is born paid.
    await onStripeInvoiceFinalized(finalized({ status: "paid", paid_at: paidAt }), ctx)
    expect((invoices(db)[0] as Record<string, unknown>).payment_status).toBe("paid")
    await onStripeInvoicePaid(finalized({ status: "paid", paid_at: paidAt }), ctx)
    await onStripeInvoicePaid(finalized({ status: "paid", paid_at: paidAt }), ctx)
    const log = (invoices(db)[0] as Record<string, unknown>).lifecycle_log as Array<
      Record<string, unknown>
    >
    expect(log.filter((e) => e.event === "collection_due")).toHaveLength(1)
  })

  test("a Stripe payment of an e-invoice where VAT is due on receipt reports its collection to the platform once", async () => {
    setSystemTime(new Date(Date.UTC(2026, 10, 15, 12, 0)))
    const db = stripeDb()
    const reported: Array<Record<string, unknown>> = []
    const contracts = {
      call: async (_c: string, op: string, params: Record<string, unknown>) => {
        reported.push({ op, ...params })
        return { status: "completed", result: { state: "accepted" } }
      },
    }
    const ctx = stripeCtx(db, { contracts } as never)
    await onStripeInvoiceFinalized(finalized(), ctx)
    const doc = invoices(db)[0] as Record<string, unknown>
    await db.update("documents", String(doc.id), {
      tax_treatment: "eu_domestic",
      operation_category: "services",
    })
    await db.insert("einvoice_transmissions", {
      document_id: doc.id,
      action: "send_einvoice",
      idempotency_key: "k-stripe",
      state: "sent",
      provider_app: "fakepa",
      provider_ref: "pa-stripe",
    })
    const paidAt = new Date(Date.UTC(2026, 10, 17, 10, 0)).toISOString()
    await onStripeInvoicePaid(finalized({ status: "paid", paid_at: paidAt }), ctx)
    await onStripeInvoicePaid(finalized({ status: "paid", paid_at: paidAt }), ctx)
    expect(reported).toEqual([
      expect.objectContaining({
        op: "report_collection",
        provider_ref: "pa-stripe",
        date: "2026-11-17",
      }),
    ])
  })

  test("a failed collection report is tried again on the next delivery, and a Stripe refund reports its negative collection", async () => {
    setSystemTime(new Date(Date.UTC(2026, 10, 15, 12, 0)))
    const db = stripeDb()
    const reported: Array<Record<string, unknown>> = []
    let up = false
    const contracts = {
      call: async (_c: string, op: string, params: Record<string, unknown>) => {
        if (!up)
          return { status: "error", error: { code: "provider_unavailable", message: "down" } }
        reported.push({ op, ...params })
        return { status: "completed", result: { state: "accepted" } }
      },
    }
    const ctx = stripeCtx(db, { contracts } as never)
    await onStripeInvoiceFinalized(finalized({ charge_id: "ch_1" }), ctx)
    const doc = invoices(db)[0] as Record<string, unknown>
    await db.update("documents", String(doc.id), {
      tax_treatment: "eu_domestic",
      operation_category: "services",
    })
    await db.insert("einvoice_transmissions", {
      document_id: doc.id,
      action: "send_einvoice",
      idempotency_key: "k-stripe",
      state: "sent",
      provider_app: "fakepa",
      provider_ref: "pa-stripe",
    })
    const paidAt = new Date(Date.UTC(2026, 10, 17, 10, 0)).toISOString()
    await onStripeInvoicePaid(finalized({ status: "paid", paid_at: paidAt }), ctx)
    expect((invoices(db)[0] as Record<string, unknown>).collection_state).toBe("failed")
    up = true
    await onStripeInvoicePaid(finalized({ status: "paid", paid_at: paidAt }), ctx)
    expect(reported).toEqual([
      expect.objectContaining({ op: "report_collection", date: "2026-11-17" }),
    ])
    expect((invoices(db)[0] as Record<string, unknown>).collection_state).toBe("reported")

    await onStripeRefundCreated(
      {
        charge_id: "ch_1",
        invoice_id: "in_1",
        refunds: [{ id: "re_1", amount_minor: "6000", status: "succeeded" }],
      },
      ctx,
    )
    const back = reported.at(-1) as {
      amounts_by_vat_rate: Array<{ rate_bp: number; net_minor: string; vat_minor: string }>
    }
    expect(reported).toHaveLength(2)
    expect(back.amounts_by_vat_rate).toEqual([
      { rate_bp: 2000, net_minor: "-5000", vat_minor: "-1000" },
    ])
  })

  test("a failed payment leaves the document equal and raises attention only when actionable", async () => {
    const db = stripeDb()
    const ctx = stripeCtx(db)
    await onStripeInvoiceFinalized(finalized(), ctx)
    const before = JSON.stringify(invoices(db))
    const retrying = await onStripeInvoicePaymentFailed(
      finalized({ next_payment_attempt: "2026-11-20", failure_code: "card_declined" }),
      ctx,
    )
    expect(retrying.status).toBe("in_retries")
    expect(ctx.emitted.filter((e) => e.action === "payment_failed")).toHaveLength(0)
    await onStripeInvoicePaymentFailed(
      finalized({ next_payment_attempt: "2026-11-20", failure_code: "expired_card" }),
      ctx,
    )
    await onStripeInvoicePaymentFailed(
      finalized({ next_payment_attempt: null, failure_code: "card_declined" }),
      ctx,
    )
    expect(ctx.emitted.filter((e) => e.action === "payment_failed")).toHaveLength(2)
    expect(JSON.stringify(invoices(db))).toBe(before)
  })

  test("void, uncollectible, zero and negative totals change no document", async () => {
    const db = stripeDb()
    const ctx = stripeCtx(db)
    await onStripeInvoiceFinalized(finalized(), ctx)
    const before = JSON.stringify(invoices(db))
    await onStripeInvoiceClosed(finalized(), ctx, "voided")
    await onStripeInvoiceClosed(finalized(), ctx, "uncollectible")
    expect(JSON.stringify(invoices(db))).toBe(before)
    expect(
      ctx.emitted.filter(
        (e) => e.entity === "stripe_invoice" && ["voided", "uncollectible"].includes(e.action),
      ),
    ).toHaveLength(2)

    const zero = await onStripeInvoiceFinalized(
      finalized({ stripe_invoice_id: "in_0", total_minor: "0" }),
      ctx,
    )
    expect(zero).toMatchObject({ status: "skipped", reason: "zero_total" })
    const neg = await onStripeInvoiceFinalized(
      finalized({ stripe_invoice_id: "in_neg", total_minor: "-500" }),
      ctx,
    )
    expect(neg).toMatchObject({ status: "deferred" })
    expect(ctx.emitted.some((e) => e.action === "needs_person")).toBe(true)
    expect(invoices(db)).toHaveLength(1)
  })

  test("mode B writes only the mirror and shows Issued by Stripe", async () => {
    const db = stripeDb("stripe")
    const ctx = stripeCtx(db)
    const r = await onStripeInvoiceFinalized(finalized(), ctx)
    expect(r).toMatchObject({ status: "skipped", reason: "issued_by_stripe" })
    await onStripeInvoicePaid(finalized({ status: "paid", paid_at: "2026-11-16" }), ctx)
    expect(db.__all("documents")).toHaveLength(0)
    expect(parks(db)).toHaveLength(0)
  })

  test("a payment with no invoice raises one unmatched row, never silently, and a replay adds none", async () => {
    const db = stripeDb()
    const ctx = stripeCtx(db)
    const charge = {
      charge_id: "ch_9",
      amount_minor: "4500",
      currency: "eur",
      created: new Date(Date.UTC(2026, 10, 12, 10)).toISOString(),
    }
    const first = await onStripePaymentUnmatched({ data: charge }, ctx)
    expect(first).toMatchObject({ status: "deferred", created: true })
    await onStripePaymentUnmatched({ data: charge }, ctx)
    expect(parks(db)).toHaveLength(1)
    expect(
      ctx.emitted.filter((e) => e.entity === "stripe_payment" && e.action === "unmatched"),
    ).toHaveLength(1)
    // Before the connection it is Stripe's history, not a queue row.
    const old = await onStripePaymentUnmatched(
      { data: { ...charge, charge_id: "ch_old", created: "2026-10-01" } },
      ctx,
    )
    expect(old).toMatchObject({ status: "skipped", reason: "before_connection" })
  })

  test("the safety job tightens payment status only and issues nothing itself", async () => {
    const db = stripeDb()
    let listed = {
      invoices: [finalized({ status: "paid", paid_at: "2026-11-16" })],
      refunds: [] as unknown[],
    }
    const ctx = stripeCtx(db, {
      executeTool: (async (tool: string) =>
        tool === "stripe:reconcile_candidates"
          ? { status: "completed", result: listed }
          : { status: "error", error: { code: "tool_not_found", message: "absent" } }) as never,
    })
    await onStripeInvoiceFinalized(finalized(), ctx)
    const r = await reconcileStripePayments(ctx)
    expect(r).toMatchObject({ issued: 0, marked_paid: 1 })
    expect((invoices(db)[0] as Record<string, unknown>).payment_status).toBe("paid")
    // A Stripe invoice that is not Liaison's to issue (mode B) stays without a document: the job
    // hands it to the handler, which decides; the job never issues around it.
    const modeB = stripeDb("stripe")
    listed = { invoices: [finalized({ stripe_invoice_id: "in_b" })], refunds: [] }
    const rb = await reconcileStripePayments(stripeCtx(modeB, { executeTool: ctx.executeTool }))
    expect(rb.issued).toBe(0)
    expect(modeB.__all("documents")).toHaveLength(0)
  })

  test("a charge of a Stripe invoice is refused on its own, and the invoice's finalized event leaves one document", async () => {
    const db = stripeDb()
    const ctx = stripeCtx(db)
    // The charge belongs to invoice in_1: a person clicks on it in the queue first.
    await onStripePaymentUnmatched(
      { charge_id: "ch_1", amount_minor: "12000", currency: "eur", created: "2026-11-15" },
      ctx,
    )
    const { invoiceFromStripePayment } = await import("./stripe-payment-unmatched")
    await db.update("deferred_events", String(parks(db)[0]?.id), {
      event_payload_json: {
        charge_id: "ch_1",
        invoice_id: "in_1",
        amount_minor: "12000",
        currency: "eur",
        created: "2026-11-15",
        customer: finalized().customer,
      },
    })
    const refused = await invoiceFromStripePayment(
      { ...ctx, approval: { approvalRequestId: "a", approvalDeciderId: "u", toolName: "t" } },
      { chargeId: "ch_1", vatRateBp: 2000 },
    )
    expect(refused).toMatchObject({ status: "error", error: { code: "not_issued" } })
    expect(invoices(db)).toHaveLength(0)
    expect(await onStripeInvoiceFinalized(finalized(), ctx)).toMatchObject({ status: "ok" })
    expect(await onStripeInvoiceFinalized(finalized(), ctx)).toMatchObject({
      reason: "duplicate_document",
    })
    expect(invoices(db)).toHaveLength(1)
  })

  test("a finalized event delivered after midnight issues with that day's date and number series, and the sequence's dates never decrease", async () => {
    const db = stripeDb()
    const ctx = stripeCtx(db)
    // Finalized at 23:50 Paris on 31 December, delivered at 00:20 Paris on 1 January.
    const finalizedAt = new Date(Date.UTC(2026, 11, 31, 22, 50)).toISOString()
    setSystemTime(new Date(Date.UTC(2026, 11, 31, 22, 55)))
    await onStripeInvoiceFinalized(finalized({ stripe_invoice_id: "in_a" }), ctx)
    setSystemTime(new Date(Date.UTC(2026, 11, 31, 23, 20)))
    await onStripeInvoiceFinalized(
      finalized({ stripe_invoice_id: "in_b", finalized_at: finalizedAt }),
      ctx,
    )
    const docs = invoices(db).map((d) => ({
      n: String(d.number),
      at: String(d.issued_at),
      y: Number(d.year_of_issue),
    }))
    expect(docs.find((d) => d.n.startsWith("INV-2026"))?.at).toBe("2026-12-31")
    const late = docs.find((d) => d.n.startsWith("INV-2027"))
    expect(late).toMatchObject({ at: "2027-01-01", y: 2027 })
    const dates = docs.map((d) => d.at)
    expect([...dates].sort()).toEqual(dates)
  })

  test("invoices finalized while undecided are listed at the decision and issue only on a person's click", async () => {
    const db = stripeDb("undecided")
    const ctx = stripeCtx(db, {
      executeTool: (async () => ({
        status: "completed",
        result: { invoices: [], refunds: [], invoice: finalized() },
      })) as never,
    })
    const r = await onStripeInvoiceFinalized(finalized(), ctx)
    expect(r).toMatchObject({ status: "deferred" })
    expect(ctx.emitted.filter((e) => e.action === "issuer_undecided")).toHaveLength(1)
    // Nothing lists before the decision; a person then picks Liaison.
    expect((await reconcileStripePayments(ctx)).listed_undecided).toBe(0)
    await db.update("stripe_streams", "st-1", {
      issuer: "liaison",
      decided_at: new Date().toISOString(),
    })
    expect((await reconcileStripePayments(ctx)).listed_undecided).toBe(1)
    expect((await reconcileStripePayments(ctx)).listed_undecided).toBe(0)
    expect(invoices(db)).toHaveLength(0)
    const { invoiceFromStripePayment } = await import("./stripe-payment-unmatched")
    const done = await invoiceFromStripePayment(
      {
        ...ctx,
        approval: {
          approvalRequestId: "a",
          approvalDeciderId: "u",
          toolName: "invoicing:invoice_from_stripe_payment",
        },
      },
      { stripeInvoiceId: "in_1" },
    )
    expect(done.status).toBe("completed")
    expect(invoices(db)).toHaveLength(1)
  })
})
