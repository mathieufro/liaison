// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The lively tier's add-on plan (pure, from the seed's `now`): the recurring schedules, the
// supplier e-invoices received, the agreements and the card customers `addons.ts` writes.
import type { AgreementSeed, AgreementStaff } from "~/seed/factories/agreements/agreements"
import type {
  MirrorCard,
  MirrorCustomer,
  MirrorDispute,
  MirrorInvoice,
  MirrorMovement,
  MirrorPayment,
  MirrorSubscription,
  PaymentsMirrorSpec,
} from "~/seed/factories/payments/mirror"

const DAY_MS = 86_400_000

/** `days` days (and `hours` hours) after `base`; negative for before. */
const shiftTime = (base: Date, days: number, hours = 0) =>
  new Date(base.getTime() + days * DAY_MS + hours * 3_600_000)

// ── Civil dates (UTC days, the app's own `YYYY-MM-DD`) ───────────────────────

const pad = (n: number) => String(n).padStart(2, "0")
export const civil = (d: Date) =>
  `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
const addDays = (d: Date, days: number) => new Date(d.getTime() + days * DAY_MS)
const lastOfMonth = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))

/** The app's draft day: three days before the issue day, a weekend moved back to Friday. */
export function draftDayOf(issue: Date): Date {
  const draft = addDays(issue, -3)
  const weekday = draft.getUTCDay()
  if (weekday === 6) return addDays(draft, -1)
  if (weekday === 0) return addDays(draft, -2)
  return draft
}

/**
 * A monthly schedule billed tomorrow, so its draft day has come: the day of the month when it
 * is 1 to 28, else the month's last day (at most three days on).
 */
export function dueNowCadence(now: Date): { billingDay: string; issue: Date } {
  const tomorrow = addDays(now, 1)
  if (tomorrow.getUTCDate() <= 28)
    return { billingDay: String(tomorrow.getUTCDate()), issue: tomorrow }
  return { billingDay: "last", issue: lastOfMonth(tomorrow) }
}

/** The month-end issue day ahead of `now` (next month's when this one's draft day has passed). */
function monthEndAhead(now: Date): Date {
  const end = lastOfMonth(now)
  return draftDayOf(end) > now ? end : lastOfMonth(addDays(end, 1))
}

// ── The plan ──────────────────────────────────────────────────────────────────

export interface LivelyScheduleSpec {
  key: string
  /** The commerce party billed (`dealer-eu-de`). */
  party: string
  status: "active" | "paused"
  billingDay: string
  issue: Date | null
  line: { description: string; qty: number; unitPriceMinor: number; vatBp: number }
}

export function livelySchedules(now: Date): LivelyScheduleSpec[] {
  const due = dueNowCadence(now)
  return [
    {
      // Intra-EU to a VAT-registered dealer: reverse charge, no French VAT.
      key: "lively:demo-fleet-klangwerk",
      party: "dealer-eu-de",
      status: "active",
      billingDay: due.billingDay,
      issue: due.issue,
      line: {
        description: "Showroom demo fleet, 4 units, {period}",
        qty: 4,
        unitPriceMinor: 18_000,
        vatBp: 0,
      },
    },
    {
      key: "lively:calibration-atelier-sonore",
      party: "dealer-fr-lyo",
      status: "active",
      billingDay: "last",
      issue: monthEndAhead(now),
      line: {
        description: "Showroom calibration and service plan, {period}",
        qty: 1,
        unitPriceMinor: 42_000,
        vatBp: 2000,
      },
    },
    {
      key: "lively:demo-fleet-northfield",
      party: "dealer-uk-ldn",
      status: "paused",
      billingDay: "last",
      issue: null,
      line: {
        description: "Showroom demo fleet, 2 units, {period}",
        qty: 2,
        unitPriceMinor: 18_000,
        vatBp: 0,
      },
    },
  ]
}

export interface LivelyReceivedSpec {
  key: string
  supplier: string
  number: string
  issuedDaysAgo: number
  termsDays: number
  beforeTaxMinor: number
  vatBp: number
  status: "received" | "approved" | "collected"
  receivedDaysAgo: number
}

export const LIVELY_RECEIVED: readonly LivelyReceivedSpec[] = [
  {
    key: "duval-chassis-batch",
    supplier: "sup-chassis",
    number: "AMD-2026-0412",
    issuedDaysAgo: 3,
    termsDays: 45,
    beforeTaxMinor: 1_846_000,
    vatBp: 2000,
    status: "received",
    receivedDaysAgo: 2,
  },
  {
    key: "rhone-cartons",
    supplier: "sup-cartons",
    number: "CDR-F26-0987",
    issuedDaysAgo: 12,
    termsDays: 30,
    beforeTaxMinor: 312_450,
    vatBp: 2000,
    status: "approved",
    receivedDaysAgo: 12,
  },
  {
    key: "duval-front-panels",
    supplier: "sup-chassis",
    number: "AMD-2026-0371",
    issuedDaysAgo: 41,
    termsDays: 30,
    beforeTaxMinor: 624_800,
    vatBp: 2000,
    status: "collected",
    receivedDaysAgo: 40,
  },
]

export const decimal = (minor: number) => (minor / 100).toFixed(2)

export interface LivelyParty {
  companyId: string | null
  contactId: string
  email: string
}

/** The agreements: a signed dealer agreement, an NDA a supplier has yet to sign, a loan waiting. */
export function livelyAgreements(
  now: Date,
  author: AgreementStaff,
  parties: { dealer: (key: string) => LivelyParty; supplier: (key: string) => LivelyParty },
): AgreementSeed[] {
  const ago = (days: number, hours = 0) => shiftTime(now, -days, -hours)
  const founder = (at: Date | null) => ({
    staff: author,
    contactId: null,
    name: author.name,
    email: author.email,
    capacity: "Founder",
    at,
  })
  const klangwerk = parties.dealer("eu-de")
  const duval = parties.supplier("sup-chassis")
  const kanaal = parties.dealer("nl-ams")
  return [
    {
      key: "lively:dealer-klangwerk",
      series: "AG",
      seq: 1,
      kind: "msa",
      status: "signed",
      title: "Dealer agreement, Klangwerk GmbH (Germany and Austria)",
      companyId: klangwerk.companyId,
      contactId: klangwerk.contactId,
      sentAt: ago(62),
      closedAt: ago(58, 3),
      signers: [
        founder(ago(61, 2)),
        {
          staff: null,
          contactId: klangwerk.contactId,
          name: "Klangwerk GmbH sales",
          email: klangwerk.email,
          capacity: "Managing director",
          at: ago(58, 3),
        },
      ],
      text: [
        "Dealer agreement, Klangwerk GmbH",
        "1. Parties: Resonant Audio Labs SAS, Lyon, and Klangwerk GmbH, Berlin.",
        "2. Territory: Germany and Austria, non-exclusive, for the studio monitor and interface range.",
        "3. Prices: the dealer price list in force, ex works Lyon, payment at 30 days.",
        "4. Showroom: the dealer keeps a demo fleet of four units, rented monthly.",
        "5. Term: twelve months from signature, renewed yearly unless ended with 60 days' notice.",
      ].join("\n"),
      author,
      columns: {
        starts_on: ago(58).toISOString().slice(0, 10),
        ends_on: shiftTime(ago(58), 365).toISOString().slice(0, 10),
        notice_days: 60,
      },
    },
    {
      key: "lively:nda-duval",
      series: "AG",
      seq: 2,
      kind: "nda",
      status: "partly_signed",
      title: "Mutual NDA, Atelier Mecanique Duval (new enclosure tooling)",
      companyId: duval.companyId,
      contactId: duval.contactId,
      sentAt: ago(4),
      closedAt: null,
      signers: [
        founder(ago(4)),
        {
          staff: null,
          contactId: duval.contactId,
          name: "Atelier Mecanique Duval orders",
          email: duval.email,
          capacity: "Director",
          at: null,
        },
      ],
      text: [
        "Mutual non-disclosure agreement, Atelier Mecanique Duval SARL",
        "1. Purpose: the drawings and tooling of the next monitor enclosure.",
        "2. Confidential information: anything marked or said to be confidential, for three years.",
        "3. Exclusions: what is public, already known, or independently developed.",
      ].join("\n"),
      author,
    },
    {
      key: "lively:loan-kanaal",
      series: "AG",
      seq: 3,
      kind: "other",
      status: "sent",
      title: "Demo unit loan, Kanaal Audio BV (trade show)",
      companyId: kanaal.companyId,
      contactId: kanaal.contactId,
      sentAt: ago(1, 5),
      closedAt: null,
      signers: [
        {
          staff: null,
          contactId: kanaal.contactId,
          name: "Kanaal Audio BV sales",
          email: kanaal.email,
          capacity: "Store manager",
          at: null,
        },
        founder(null),
      ],
      text: [
        "Demo unit loan, Kanaal Audio BV",
        "1. Units: two studio monitors and one interface, lent for the Amsterdam trade show.",
        "2. Return: within ten days of the show, in the original cartons.",
        "3. Damage: repaired at the dealer price list's service rates.",
      ].join("\n"),
      author,
    },
  ]
}

/** The "Resonant Care" protection plan, sold by card to end customers. */
export function livelyPaymentsMirror(
  now: Date,
  customers: ReadonlyArray<{ key: string; name: string; email: string; contactId: string | null }>,
): PaymentsMirrorSpec {
  // The processor counts in whole seconds.
  const at = (daysAgo: number) =>
    new Date(Math.floor((now.getTime() - daysAgo * DAY_MS) / 1000) * 1000)
  const brands: MirrorCard[] = [
    { brand: "visa", last4: "4242", exp: "08/28" },
    { brand: "mastercard", last4: "4444", exp: "03/27" },
    { brand: "visa", last4: "1881", exp: "11/29" },
  ]
  const plans = [
    { status: "active" as const, interval: "year" as const, unitMinor: 8_900, startedDaysAgo: 140 },
    { status: "active" as const, interval: "month" as const, unitMinor: 900, startedDaysAgo: 75 },
    { status: "past_due" as const, interval: "month" as const, unitMinor: 900, startedDaysAgo: 50 },
    { status: "active" as const, interval: "year" as const, unitMinor: 8_900, startedDaysAgo: 20 },
    { status: "trialing" as const, interval: "month" as const, unitMinor: 900, startedDaysAgo: 6 },
    {
      status: "canceled" as const,
      interval: "month" as const,
      unitMinor: 900,
      startedDaysAgo: 110,
    },
  ]
  const spec = {
    currency: "eur",
    customers: [] as MirrorCustomer[],
    subscriptions: [] as MirrorSubscription[],
    invoices: [] as MirrorInvoice[],
    payments: [] as MirrorPayment[],
    disputes: [] as MirrorDispute[],
    movements: [] as MirrorMovement[],
    install: {
      accountId: "acct_1ResonantDemoAcct",
      accountName: "Resonant Audio Labs",
      connectedAt: at(150),
      lastEventAt: at(1),
      lastEventType: "invoice.paid",
    },
    syncedAt: at(0),
  }
  customers.slice(0, plans.length).forEach((c, i) => {
    const p = plans[i] as (typeof plans)[number]
    const card = brands[i % brands.length] as MirrorCard
    const tag = `Lively${String(i + 1).padStart(2, "0")}`
    const cus = `cus_${tag}Care`
    const sub = `sub_${tag}Care`
    const period = p.interval === "year" ? 365 : 30
    const periodStart = at(p.startedDaysAgo % period)
    const periodEnd = new Date(periodStart.getTime() + period * DAY_MS)
    spec.customers.push({
      id: cus,
      email: c.email,
      name: c.name,
      createdAt: at(p.startedDaysAgo + 1),
      delinquent: p.status === "past_due",
      companyId: null,
      contactId: c.contactId,
    })
    spec.subscriptions.push({
      id: sub,
      customerId: cus,
      status: p.status,
      planName: p.interval === "year" ? "Resonant Care, yearly" : "Resonant Care, monthly",
      unitMinor: p.unitMinor,
      interval: p.interval,
      taxPercent: 20,
      periodStart,
      periodEnd,
      trialEnd: p.status === "trialing" ? at(-8) : null,
      canceledAt: p.status === "canceled" ? at(12) : null,
      pastDueSince: p.status === "past_due" ? at(3) : null,
      startedAt: at(p.startedDaysAgo),
      card,
    })
    spec.movements.push({
      eventId: `evt_${tag}New`,
      subscriptionId: sub,
      customerId: cus,
      at: at(p.startedDaysAgo),
      kind: "new",
      beforeMinor: 0,
      afterMinor: p.interval === "year" ? Math.round(p.unitMinor / 12) : p.unitMinor,
    })
    if (p.status === "trialing") return
    const net = p.unitMinor
    const tax = Math.round(net * 0.2)
    const paid = p.status !== "past_due"
    const invoiceAt = p.status === "canceled" ? at(40) : periodStart
    const inv = `in_${tag}Care`
    spec.invoices.push({
      id: inv,
      customerId: cus,
      subscriptionId: sub,
      status: paid ? "paid" : "open",
      netMinor: net,
      taxMinor: tax,
      periodStart: invoiceAt,
      periodEnd: new Date(invoiceAt.getTime() + period * DAY_MS),
      finalizedAt: invoiceAt,
      paidAt: paid ? invoiceAt : null,
      nextPaymentAttempt: paid ? null : at(-1),
      billingReason: "subscription_cycle",
      documentId: null,
    })
    spec.payments.push({
      id: `ch_${tag}Care`,
      invoiceId: inv,
      customerId: cus,
      amountMinor: net + tax,
      status: paid ? "succeeded" : "failed",
      failureCode: paid ? null : "card_declined",
      failureMessage: paid ? null : "Your card was declined.",
      card,
      at: invoiceAt,
      disputed: false,
    })
    if (p.status === "canceled") {
      spec.movements.push({
        eventId: `evt_${tag}Cancel`,
        subscriptionId: sub,
        customerId: cus,
        at: at(12),
        kind: "cancelled",
        beforeMinor: p.unitMinor,
        afterMinor: 0,
      })
    }
  })
  return spec
}
