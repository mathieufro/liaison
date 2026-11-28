// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Every reader names its record, says when the mirror last wrote what it
// answers, and returns masked rows.
import { describe, expect, it } from "bun:test"
import { MemDb } from "./mem-db.testkit"
import { newTally, paymentRow } from "./mirror"
import { balanceRead, buyersList, paymentsInvoices } from "./tools/account-money"
import { customersGet, customersSearch } from "./tools/customers"
import { disputesList } from "./tools/disputes"
import { invoicesSearch } from "./tools/invoices"
import { paymentsSearch, paymentsSummary } from "./tools/payments"
import { subscriptionsSearch } from "./tools/subscriptions"

const AT = "2026-11-09T10:00:00.000Z"

function world() {
  const db = new MemDb()
  db.seed("stripe_customers", [
    {
      stripe_id: "cus_A",
      email: "ana@maison.example",
      name: "Aube Lune",
      address: { line1: "12 rue des Lilas" },
      tax_ids: [{ value: "FR123" }],
      stripe_updated: AT,
    },
    {
      stripe_id: "cus_B",
      email: "bo@gmail.com",
      name: "Bo Durand",
      company_id: null,
      contact_id: null,
      stripe_updated: "2026-11-01T00:00:00.000Z",
    },
  ])
  db.seed("stripe_subscriptions", [
    {
      stripe_id: "sub_1",
      customer_id: "cus_A",
      status: "past_due",
      plan_name: "Studio Pro",
      card_brand: "visa",
      card_last4: "4242",
      card_exp: "04/27",
      stripe_updated: AT,
    },
  ])
  db.seed("stripe_invoices", [
    {
      stripe_id: "in_1",
      customer_id: "cus_A",
      number: "LUNE-0042",
      status: "open",
      stripe_updated: AT,
    },
  ])
  db.seed("stripe_payments", [
    {
      stripe_id: "ch_1",
      customer_id: "cus_A",
      invoice_id: null,
      status: "succeeded",
      amount_minor: 100,
      card_brand: "visa",
      card_last4: "4242",
      stripe_updated: AT,
    },
  ])
  db.seed("stripe_disputes", [
    {
      stripe_id: "dp_1",
      payment_id: "ch_1",
      reason: "fraudulent",
      status: "needs_response",
      stripe_updated: AT,
    },
  ])
  return { db }
}

describe("a customer page's address", () => {
  it("a customer is read by the row id its page carries, and the lists name that row id", async () => {
    const db = new MemDb()
    const ROW = "5b1f0c2e-7a64-4f0e-9d0a-2f0a1b7c9e01"
    db.seed("stripe_customers", [
      {
        id: ROW,
        stripe_id: "cus_Z",
        email: "zoe@maison.example",
        name: "Zoe Marin",
        stripe_updated: AT,
      },
    ])
    const byRow = (await customersGet({ id: ROW }, { db })) as {
      customer: { id: string; rowId: string }
    }
    expect(byRow.customer).toMatchObject({ id: "cus_Z", rowId: ROW })
    const listed = (await customersSearch({ query: "zoe" }, { db })) as {
      items: Array<{ rowId: string }>
    }
    expect(listed.items[0]?.rowId).toBe(ROW)
  })
})

describe("a contact or company with no Stripe customer", () => {
  const PROSPECT = "0b6a7c1e-3f52-4d8e-9a10-5c2e4b7d9f11"
  it("a company with no Stripe customer is an answer that says so, not a failed read", async () => {
    const { db } = world()
    const r = (await customersGet({ companyId: PROSPECT }, { db })) as Record<string, unknown>
    expect(r.error).toBeUndefined()
    expect(r.customer).toBeNull()
    expect(r.subscriptions).toEqual([])
    expect(String(r.summary)).toStartWith("No Stripe customer is linked to this company")
  })

  it("a contact with no Stripe customer says so too", async () => {
    const { db } = world()
    const r = (await customersGet({ contactId: PROSPECT }, { db })) as Record<string, unknown>
    expect(r.customer).toBeNull()
    expect(String(r.summary)).toStartWith("No Stripe customer is linked to this contact")
  })

  it("a named Stripe id that matches nothing is still refused", async () => {
    const { db } = world()
    const r = (await customersGet({ id: "cus_missing" }, { db })) as { error?: { code?: string } }
    expect(r.error?.code).toBe("customer_not_found")
  })
})

describe("the Stripe mirror readers", () => {
  it("a reader's result names its record and says when the mirror was last synced", async () => {
    const ctx = world()
    const reads: Array<[string, Record<string, unknown>]> = [
      ["cus_A", (await customersSearch({ query: "aube" }, ctx)) as Record<string, unknown>],
      ["sub_1", (await subscriptionsSearch({ id: "sub_1" }, ctx)) as Record<string, unknown>],
      ["in_1", (await invoicesSearch({ customerId: "cus_A" }, ctx)) as Record<string, unknown>],
      ["ch_1", (await paymentsSearch({ unmatched: true }, ctx)) as Record<string, unknown>],
      ["dp_1", (await disputesList({ customerId: "cus_A" }, ctx)) as Record<string, unknown>],
    ]
    for (const [id, out] of reads) {
      expect((out.items as Array<{ id: string }>).map((r) => r.id)).toEqual([id])
      expect(out.syncedAt).toBe(AT)
      expect(String(out.summary)).toContain(`last synced ${AT}`)
    }
    const one = (await customersGet({ id: "cus_A" }, ctx)) as Record<string, unknown>
    expect(String(one.summary)).toContain("Stripe customer cus_A (Aube Lune)")
    expect(one.syncedAt).toBe(AT)
    const none = (await customersSearch({ query: "nobody@x.example" }, ctx)) as Record<
      string,
      unknown
    >
    expect(none.items).toEqual([])
    expect(String(none.summary)).toContain("No customers")
  })

  it("rows are masked: no address, no tax id, a card is brand, last 4 and expiry", async () => {
    const ctx = world()
    const all = JSON.stringify([
      await customersSearch({}, ctx),
      await customersGet({ id: "cus_A" }, ctx),
      await subscriptionsSearch({}, ctx),
      await paymentsSearch({}, ctx),
    ])
    expect(all).not.toContain("rue des Lilas")
    expect(all).not.toContain("FR123")
    expect(all).toContain('"card":{"brand":"visa","last4":"4242","exp":"04/27"}')
  })

  it("the unlinked filter, an email, an id and a page cursor each read the mirror", async () => {
    const ctx = world()
    const ids = async (p: Record<string, unknown>) =>
      ((await customersSearch(p, ctx)) as { items: Array<{ id: string }> }).items.map((r) => r.id)
    expect(await ids({ filter: "unlinked" })).toEqual(["cus_A", "cus_B"])
    expect(await ids({ filter: "past_due" })).toEqual(["cus_A"])
    expect(await ids({ query: "bo@gmail.com" })).toEqual(["cus_B"])
    expect(await ids({ query: "cus_B" })).toEqual(["cus_B"])
    const first = (await customersSearch({ limit: 1 }, ctx)) as {
      items: unknown[]
      nextCursor: string
    }
    expect(first.nextCursor).toBe("1")
    expect(await ids({ limit: 1, cursor: first.nextCursor })).toEqual(["cus_B"])
  })

  it("an unlinked customer whose email names a contact shows that contact as a suggestion to confirm", async () => {
    const { db } = world()
    const ANA = "33333333-3333-4333-8333-333333333333"
    const ctx = {
      db,
      executeTool: async (tool: string) =>
        tool === "kernel:contacts_search"
          ? {
              status: "completed" as const,
              result: { items: [{ id: ANA, primaryEmail: "ana@maison.example" }] },
            }
          : { status: "completed" as const, result: { items: [] } },
    }
    const one = (await customersGet({ id: "cus_A" }, ctx)) as Record<string, unknown>
    expect(one.contactSuggestion).toEqual({ contactId: ANA, email: "ana@maison.example" })
    expect(String(one.summary)).toContain(`contact ${ANA} has this email`)
    expect(String(one.summary)).toContain("customer_link")
  })
})

describe("an account that sells one-off payments through Checkout", () => {
  const NOW = new Date("2026-11-28T09:00:00.000Z")
  const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString()
  const charge = (id: string, over: Record<string, unknown> = {}) => ({
    stripe_id: id,
    customer_id: null,
    invoice_id: null,
    amount_minor: 4900,
    refunded_minor: 0,
    currency: "eur",
    status: "succeeded",
    disputed: false,
    created_at_stripe: daysAgo(1),
    stripe_updated: NOW.toISOString(),
    ...over,
  })

  it("a guest charge keeps the buyer as the checkout named them, and the reader shows them", async () => {
    const row = paymentRow(
      {
        id: "ch_guest",
        object: "charge",
        amount: 4900,
        currency: "eur",
        status: "succeeded",
        customer: null,
        created: Math.floor(NOW.getTime() / 1000),
        billing_details: { email: "buyer@example.com", name: "Sam Buyer", address: { line1: "x" } },
      },
      newTally(),
    )
    expect(row).toMatchObject({ billing_email: "buyer@example.com", billing_name: "Sam Buyer" })
    expect(JSON.stringify(row)).not.toContain("line1")
    // No billing email: the receipt email stands in.
    expect(
      paymentRow({ id: "ch_r", receipt_email: "r@example.com", created: 1 }, newTally()),
    ).toMatchObject({ billing_email: "r@example.com", billing_name: null })

    const db = new MemDb()
    db.seed("stripe_payments", [
      charge("ch_guest", { billing_email: "buyer@example.com", billing_name: "Sam Buyer" }),
      charge("ch_anon", { created_at_stripe: daysAgo(2) }),
    ])
    const r = await paymentsSearch({}, { db })
    expect(r.items.map((i) => [i.id, i.buyer])).toEqual([
      ["ch_guest", { email: "buyer@example.com", name: "Sam Buyer" }],
      ["ch_anon", null],
    ])
  })

  it("the summary totals the period per currency, never converted, and names the newest payment", async () => {
    const db = new MemDb()
    db.seed("stripe_payments", [
      charge("ch_1", { amount_minor: 10000, created_at_stripe: daysAgo(1) }),
      charge("ch_2", { amount_minor: 5000, refunded_minor: 2000, created_at_stripe: daysAgo(3) }),
      charge("ch_3", { status: "failed", amount_minor: 7000, created_at_stripe: daysAgo(4) }),
      charge("ch_4", {
        amount_minor: 3000,
        currency: "usd",
        disputed: true,
        created_at_stripe: daysAgo(5),
      }),
      // Outside the 30 days: not counted.
      charge("ch_old", { amount_minor: 99999, created_at_stripe: daysAgo(45) }),
    ])
    const r = await paymentsSummary({}, { db, now: () => NOW })
    expect(r.days).toBe(30)
    expect(r.totals).toEqual([
      {
        currency: "eur",
        grossMinor: 15000,
        refundedMinor: 2000,
        netMinor: 13000,
        succeeded: 2,
        failed: 1,
        disputed: 0,
      },
      {
        currency: "usd",
        grossMinor: 3000,
        refundedMinor: 0,
        netMinor: 3000,
        succeeded: 1,
        failed: 0,
        disputed: 1,
      },
    ])
    expect(r.lastPaymentAt).toBe(daysAgo(1))
    expect(r.capped).toBe(false)
  })

  it("a quiet period still says when the last payment was", async () => {
    const db = new MemDb()
    db.seed("stripe_payments", [
      charge("ch_failed", { status: "failed", created_at_stripe: daysAgo(40) }),
      charge("ch_paid", { created_at_stripe: daysAgo(50) }),
    ])
    const r = await paymentsSummary({ days: 7 }, { db, now: () => NOW })
    expect(r.totals).toEqual([])
    expect(r.lastPaymentAt).toBe(daysAgo(50))
    expect(r.summary).toContain("No payment in the last 7 days")
  })
})

describe("balance, payouts, invoices and buyers of a one-off payments account", () => {
  const NOW = new Date("2026-11-28T09:00:00.000Z")
  type Answer = { status: number; body: unknown }
  const fakeFetch = (answers: Record<string, Answer>) => ({
    now: () => NOW,
    fetch: async (url: string) => {
      const path = new URL(url).pathname
      const a = answers[path] ?? { status: 404, body: { error: { message: "no" } } }
      return { status: a.status, headers: {}, body: JSON.stringify(a.body) }
    },
  })

  it("the balance and payouts come per currency, never converted", async () => {
    const r = await balanceRead(
      {},
      fakeFetch({
        "/v1/balance": {
          status: 200,
          body: {
            available: [{ amount: 12000, currency: "eur" }],
            pending: [
              { amount: 3000, currency: "eur" },
              { amount: 500, currency: "usd" },
            ],
          },
        },
        "/v1/payouts": {
          status: 200,
          body: {
            data: [
              {
                id: "po_1",
                amount: 9000,
                currency: "eur",
                status: "paid",
                arrival_date: 1795000000,
                created: 1794900000,
              },
            ],
          },
        },
      }) as never,
    )
    expect(r.error).toBeNull()
    expect(r.missing).toEqual([])
    expect(r.available).toEqual([{ currency: "eur", amountMinor: 12000 }])
    expect(r.pending).toEqual([
      { currency: "eur", amountMinor: 3000 },
      { currency: "usd", amountMinor: 500 },
    ])
    expect(r.payouts?.[0]).toMatchObject({ id: "po_1", amountMinor: 9000, status: "paid" })
  })

  it("a key without Balance or Payouts Read says which permission is missing, never a zero", async () => {
    const forbidden = {
      status: 403,
      body: { error: { message: "restricted key lacks rak_balance_read" } },
    }
    const r = await balanceRead(
      {},
      fakeFetch({ "/v1/balance": forbidden, "/v1/payouts": forbidden }) as never,
    )
    expect(r.missing).toEqual(["Balance", "Payouts"])
    expect(r.available).toBeNull()
    expect(r.payouts).toBeNull()
    expect(r.summary).toContain("cannot read Balance or Payouts")
  })

  it("a payment's Liaison invoice comes from invoicing, asked by charge and PaymentIntent", async () => {
    const db = new MemDb()
    db.seed("stripe_payments", [
      { stripe_id: "ch_1", payment_intent: "pi_1" },
      { stripe_id: "ch_2", payment_intent: null },
    ])
    const asked: unknown[] = []
    const r = await paymentsInvoices(
      { ids: ["ch_1", "ch_2", "in_not_a_charge"] },
      {
        db,
        executeTool: async (tool, params) => {
          asked.push([tool, params])
          return {
            status: "completed",
            result: {
              links: [{ chargeId: "ch_1", id: "doc-1", number: "F-0001", status: "issued" }],
            },
          }
        },
      },
    )
    expect(asked).toEqual([
      [
        "invoicing:documents_for_card_payments",
        {
          payments: [
            { chargeId: "ch_1", paymentIntent: "pi_1" },
            { chargeId: "ch_2", paymentIntent: null },
          ],
        },
      ],
    ])
    expect(r.links).toEqual({ ch_1: { documentId: "doc-1", number: "F-0001", status: "issued" } })
    // Invoicing absent: no link, and the answer says why.
    const off = await paymentsInvoices(
      { ids: ["ch_1"] },
      {
        db,
        executeTool: async () => ({
          status: "error",
          error: { code: "tool_not_found", message: "x" },
        }),
      },
    )
    expect(off.links).toEqual({})
    expect(off.summary).toContain("Invoicing is not on")
  })

  it("buyers come from paid payments by email, newest first, net per currency", async () => {
    const db = new MemDb()
    const at = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString()
    db.seed("stripe_payments", [
      {
        stripe_id: "ch_1",
        status: "succeeded",
        billing_email: "Sam@Example.com",
        billing_name: "Sam",
        amount_minor: 4900,
        refunded_minor: 900,
        currency: "eur",
        created_at_stripe: at(1),
      },
      {
        stripe_id: "ch_2",
        status: "succeeded",
        billing_email: "sam@example.com",
        billing_name: null,
        amount_minor: 1000,
        refunded_minor: 0,
        currency: "eur",
        created_at_stripe: at(5),
      },
      {
        stripe_id: "ch_3",
        status: "succeeded",
        billing_email: "lee@example.com",
        billing_name: "Lee",
        amount_minor: 2000,
        refunded_minor: 0,
        currency: "usd",
        created_at_stripe: at(3),
      },
      {
        stripe_id: "ch_4",
        status: "failed",
        billing_email: "x@example.com",
        amount_minor: 2000,
        currency: "eur",
        created_at_stripe: at(2),
      },
      {
        stripe_id: "ch_5",
        status: "succeeded",
        billing_email: null,
        amount_minor: 100,
        currency: "eur",
        created_at_stripe: at(2),
      },
    ])
    const r = await buyersList({}, { db })
    expect(r.items).toEqual([
      {
        email: "sam@example.com",
        name: "Sam",
        customerId: null,
        payments: 2,
        totals: [{ currency: "eur", amountMinor: 5000 }],
        lastPaymentAt: at(1),
      },
      {
        email: "lee@example.com",
        name: "Lee",
        customerId: null,
        payments: 1,
        totals: [{ currency: "usd", amountMinor: 2000 }],
        lastPaymentAt: at(3),
      },
    ])
    expect((await buyersList({ query: "lee" }, { db })).items.map((b) => b.email)).toEqual([
      "lee@example.com",
    ])
  })
})
