// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The less common situations of the Stripe page: each connection state shows the
// right page and its next step; a revoked key shows rows as of their time and
// held approvals with no working Approve.
import { afterEach, describe, expect, it } from "bun:test"
import { HomeStates } from "./HomeStates"
import {
  approveState,
  asOfLine,
  buildBalanceView,
  buildPaymentsView,
  buyerLine,
  type HomeLoad,
  hasActivity,
  hasSubscriptions,
  importingView,
  type PaymentItem,
  pageKind,
  paymentRow,
  staleNotice,
  stateCard,
} from "./home-model"

afterEach(() => {
  ;(globalThis as any).__liaisonHost = undefined
})

const sync = (over: Record<string, unknown> = {}) => ({
  importing: false,
  partial: false,
  missing: [] as string[],
  resources: [] as Array<{
    resource: string
    status: string
    done: number
    total: number | null
    error: string | null
  }>,
  ...over,
})
const NO_ROWS = {
  customers: 0,
  subscriptions: 0,
  invoices: 0,
  payments: 0,
  refunds: 0,
  disputes: 0,
}
const load = (state: string, over: Partial<HomeLoad> = {}): HomeLoad => {
  const [base, overlay] = state.split("+")
  return {
    connection: {
      state,
      base: base ?? "",
      overlay: overlay ?? null,
      mode: "test",
      lastEventAt: "2026-11-10T07:42:00.000Z",
      lastEventType: "invoice.paid",
      connectedAt: "2026-11-01T08:00:00.000Z",
    },
    sync: sync(),
    counts: {
      customers: 214,
      subscriptions: 178,
      invoices: 1,
      payments: 1,
      refunds: 0,
      disputes: 0,
    },
    attention: null,
    summary: "",
    ...over,
  }
}

describe("every connection state shows the right page and the next step", () => {
  it("picks the page from the state and the import", () => {
    expect(pageKind(null)).toBe("not_connected")
    expect(pageKind(load("not_connected"))).toBe("not_connected")
    expect(pageKind(load("key_stored"))).toBe("waiting")
    expect(pageKind(load("waiting_first_event"))).toBe("waiting")
    expect(pageKind(load("importing", { sync: sync({ importing: true }) }))).toBe("importing")
    expect(pageKind(load("connected", { sync: sync({ importing: true }) }))).toBe("importing")
    expect(pageKind(load("connected", { counts: NO_ROWS }))).toBe("empty")
    expect(pageKind(load("connected"))).toBe("home")
    expect(pageKind(load("connected+key_invalid"))).toBe("revoked")
    expect(pageKind(load("connected+different_account"))).toBe("other_account")
    expect(pageKind(load("connected+stalled"))).toBe("stalled")
    expect(pageKind(load("connected+partial", { sync: sync({ missing: ["invoices"] }) }))).toBe(
      "partial",
    )
    // A revoked key wins over an import still running: the key is what a person fixes first.
    expect(pageKind(load("connected+key_invalid", { sync: sync({ importing: true }) }))).toBe(
      "revoked",
    )
  })

  it("every state but the healthy one carries a title, a next step and an action", () => {
    const cases: Array<[string, Partial<HomeLoad>]> = [
      ["not_connected", {}],
      ["key_stored", {}],
      ["waiting_first_event", {}],
      [
        "importing",
        {
          sync: sync({
            importing: true,
            resources: [
              { resource: "customers", status: "running", done: 3, total: 10, error: null },
            ],
          }),
        },
      ],
      ["connected+key_invalid", {}],
      ["connected+different_account", {}],
      ["connected+stalled", {}],
      ["connected+partial", { sync: sync({ missing: ["invoices"] }) }],
    ]
    for (const [state, over] of cases) {
      const card = stateCard(load(state, over), "en", new Date("2026-11-10T10:02:00.000Z"))
      expect(card, state).not.toBeNull()
      expect(card?.title.length, state).toBeGreaterThan(5)
      expect(card?.steps.length, state).toBeGreaterThan(0)
      expect(card?.actions.length, state).toBeGreaterThan(0)
    }
    expect(stateCard(load("connected"), "en", new Date())).toBeNull()
    expect(typeof HomeStates).toBe("function")
  })

  it("an empty account with a test key says the test key only sees test data", () => {
    const l = load("connected", { counts: NO_ROWS })
    const card = stateCard(l, "en", new Date())
    expect(card?.steps.join(" ")).toContain("rk_live_")
    const live = stateCard(
      { ...l, connection: { ...l.connection, mode: "live" } },
      "en",
      new Date(),
    )
    expect(live?.steps.join(" ")).not.toContain("rk_live_")
  })

  it("stalled says since when, and that Stripe resends for 72 hours", () => {
    const card = stateCard(
      load("connected+stalled"),
      "en",
      new Date("2026-11-10T10:02:00.000Z"),
      "UTC",
    )
    expect(card?.title).toContain("07:42")
    expect(card?.steps.join(" ")).toContain("72 hours")
  })

  it("partial names the permission the key lost and the fix", () => {
    const card = stateCard(
      load("connected+partial", { sync: sync({ missing: ["invoices"] }) }),
      "en",
      new Date(),
    )
    expect(card?.title).toContain("invoices")
    expect(card?.steps.join(" ")).toContain("Read")
  })
})

describe("importing", () => {
  it("shows each resource's progress and holds MRR until every subscription is read", () => {
    const view = importingView(
      sync({
        importing: true,
        resources: [
          { resource: "customers", status: "done", done: 214, total: 214, error: null },
          { resource: "subscriptions", status: "running", done: 140, total: 178, error: null },
          { resource: "invoices", status: "pending", done: 0, total: null, error: null },
        ],
      }),
    )
    expect(view.rows.map((r) => [r.resource, r.done, r.total, r.percent])).toEqual([
      ["customers", 214, 214, 100],
      ["subscriptions", 140, 178, 79],
      ["invoices", 0, null, 0],
    ])
    expect(view.mrrLine).toBe("MRR shows once all 178 subscriptions are read.")
  })

  it("without a known subscriptions total the line does not invent one", () => {
    const view = importingView(
      sync({
        importing: true,
        resources: [
          { resource: "subscriptions", status: "running", done: 4, total: null, error: null },
        ],
      }),
    )
    expect(view.mrrLine).toBe("MRR shows once every subscription is read.")
  })
})

describe("a revoked key", () => {
  it("shows rows as of their time and Held approvals with no working Approve", () => {
    const l = load("connected+key_invalid")
    const notice = staleNotice(
      { ...l, connection: { ...l.connection, lastEventAt: "2026-11-10T09:08:00.000Z" } },
      "en",
      "UTC",
    )
    expect(notice).toMatch(/as of 09:08/i)
    expect(asOfLine("2026-11-10T09:08:00.000Z", "en", "UTC")).toContain("09:08")
    // The approval stays open for the person; its Approve cannot work until the key does.
    const held = approveState(pageKind(l))
    expect(held.enabled).toBe(false)
    expect(held.label).toBe("Held")
    expect(held.hint).toBe("Waits for the key")
    // A healthy page keeps Approve working.
    expect(approveState("home")).toEqual({ enabled: true, label: "Approve", hint: null })
    // Nothing is read or written while the account is unconfirmed either.
    expect(approveState("other_account").enabled).toBe(false)
  })
})

describe("an account that sells one-off payments, with no Stripe customer or subscription", () => {
  const ONE_OFF = { ...NO_ROWS, payments: 29, refunds: 1 }

  it("is a live account, never the empty page", () => {
    const l = load("connected", { counts: ONE_OFF })
    expect(hasActivity(ONE_OFF)).toBe(true)
    expect(hasActivity(NO_ROWS)).toBe(false)
    expect(pageKind(l)).toBe("home")
    expect(stateCard(l, "en", new Date())).toBeNull()
    expect(hasSubscriptions(l)).toBe(false)
    expect(hasSubscriptions(load("connected"))).toBe(true)
    // Any one table with rows is activity: a refund or a dispute alone is enough.
    expect(pageKind(load("connected", { counts: { ...NO_ROWS, disputes: 1 } }))).toBe("home")
  })

  it("the empty page no longer speaks of subscriptions only", () => {
    const card = stateCard(load("connected", { counts: NO_ROWS }), "en", new Date())
    expect(card?.body).toContain("no payments, customers or subscriptions")
  })

  it("a payment row names the buyer from the checkout, its card and what became of it", () => {
    const p: PaymentItem = {
      id: "ch_1",
      customerId: null,
      invoiceId: null,
      amountMinor: 4900,
      refundedMinor: 0,
      currency: "eur",
      status: "succeeded",
      disputed: false,
      at: "2026-11-28T08:24:42.000Z",
      card: { brand: "visa", last4: "4242", exp: "04/27" },
      buyer: { email: "buyer@example.com", name: "Sam Buyer" },
    }
    const row = paymentRow(p, {}, "en", "UTC")
    expect(row.title).toBe("€49.00, Sam Buyer (buyer@example.com)")
    expect(row.detail).toBe("Paid. Visa ending 4242")
    expect(row.side).toContain("28")
    expect(row.status).toBe("paid")
    expect(paymentRow({ ...p, refundedMinor: 1000 }, {}, "en").detail).toContain("€10.00 refunded")
    expect(paymentRow({ ...p, refundedMinor: 4900 }, {}, "en").status).toBe("refunded")
    expect(paymentRow({ ...p, status: "failed" }, {}, "en").status).toBe("failed")
    expect(paymentRow({ ...p, disputed: true }, {}, "en").status).toBe("disputed")
    // No buyer on the charge: the Stripe customer's name, else a guest.
    expect(
      paymentRow({ ...p, buyer: null, customerId: "cus_A" }, { cus_A: "Aube" }, "en").title,
    ).toBe("€49.00, Aube")
    expect(paymentRow({ ...p, buyer: null }, {}, "en").title).toBe("€49.00, Guest payment")
  })

  it("the payments block shows the net per currency and says when the last payment was", () => {
    const v = buildPaymentsView(
      {
        days: 30,
        since: "2026-10-29T09:00:00.000Z",
        totals: [
          {
            currency: "eur",
            grossMinor: 15000,
            refundedMinor: 2000,
            netMinor: 13000,
            succeeded: 2,
            failed: 1,
            disputed: 0,
          },
        ],
        lastPaymentAt: "2026-11-28T08:24:42.000Z",
        capped: false,
        syncedAt: null,
      },
      "en",
      "UTC",
    )
    expect(v?.title).toBe("Payments, last 30 days")
    expect(v?.lines).toEqual([
      {
        currency: "EUR",
        net: "€130.00",
        detail: "2 payments, €20.00 refunded, 1 failed",
        gross: "€150.00 before refunds",
      },
    ])
    expect(v?.none).toBeNull()
    expect(v?.last).toContain("Nov")
    expect(buildPaymentsView(null, "en")).toBeNull()
  })
})

describe("balance, payouts and buyers on the Stripe pages", () => {
  it("the balance is per currency with what is on the way, and payouts say where they are", () => {
    const v = buildBalanceView(
      {
        available: [{ currency: "eur", amountMinor: 12000 }],
        pending: [{ currency: "eur", amountMinor: 3000 }],
        payouts: [
          {
            id: "po_1",
            amountMinor: 9000,
            currency: "eur",
            status: "in_transit",
            arrivalDate: "2026-11-30T00:00:00.000Z",
          },
        ],
        missing: [],
        error: null,
        readAt: "2026-11-28T09:00:00.000Z",
      },
      "en",
      "UTC",
    )
    expect(v?.lines).toEqual([
      { currency: "EUR", available: "€120.00", pending: "€30.00 on the way" },
    ])
    expect(v?.payouts.map((p) => [p.title, p.detail])).toEqual([["€90.00", "In transit"]])
    expect(v?.missing).toBeNull()
    expect(v?.noPayouts).toBeNull()
  })

  it("a permission the key lacks is said, never shown as a zero; Stripe unreachable shows nothing", () => {
    const v = buildBalanceView(
      {
        available: null,
        pending: null,
        payouts: [],
        missing: ["Balance"],
        error: null,
        readAt: "",
      },
      "en",
    )
    expect(v?.lines).toEqual([])
    expect(v?.missing).toContain("cannot read Balance")
    expect(v?.noPayouts).toBe("No payout yet.")
    expect(
      buildBalanceView(
        {
          available: null,
          pending: null,
          payouts: null,
          missing: [],
          error: "stripe_unreachable",
          readAt: "",
        },
        "en",
      ),
    ).toBeNull()
  })

  it("a buyer row names who paid, how often and what it came to per currency", () => {
    const l = buyerLine(
      {
        email: "sam@example.com",
        name: "Sam",
        customerId: null,
        payments: 2,
        totals: [{ currency: "eur", amountMinor: 5000 }],
        lastPaymentAt: "2026-11-27T09:00:00.000Z",
      },
      "en",
      "UTC",
    )
    expect(l.title).toBe("Sam (sam@example.com)")
    expect(l.detail).toBe("2 payments, €50.00")
    expect(l.side).toContain("27")
  })
})
