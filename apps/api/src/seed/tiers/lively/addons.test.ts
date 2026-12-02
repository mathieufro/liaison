// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import {
  draftDayOf,
  dueNowCadence,
  livelyAgreements,
  livelyPaymentsMirror,
  livelySchedules,
} from "./addon-specs"

const day = (iso: string) => new Date(`${iso}T09:00:00Z`)
const civil = (d: Date) => d.toISOString().slice(0, 10)

describe("the lively add-on plan", () => {
  it("bills a schedule whose draft day has come, whatever the day of the month", () => {
    for (let d = 0; d < 400; d++) {
      const now = new Date(Date.UTC(2026, 0, 1, 9) + d * 86_400_000)
      const { billingDay, issue } = dueNowCadence(now)
      expect(issue.getTime()).toBeGreaterThan(now.getTime())
      expect(civil(draftDayOf(issue)) <= civil(now)).toBe(true)
      if (billingDay === "last") {
        expect(new Date(issue.getTime() + 86_400_000).getUTCDate()).toBe(1)
      } else {
        expect(Number(billingDay)).toBe(issue.getUTCDate())
        expect(Number(billingDay)).toBeLessThanOrEqual(28)
      }
    }
  })

  it("moves a draft day off the weekend, as the app does", () => {
    // Monday 7 December 2026: three days before is a Friday, kept.
    expect(civil(draftDayOf(day("2026-12-07")))).toBe("2026-12-04")
    // Tuesday 8 December: three days before is a Saturday, moved to Friday.
    expect(civil(draftDayOf(day("2026-12-08")))).toBe("2026-12-04")
    // Wednesday 9 December: a Sunday, moved to Friday.
    expect(civil(draftDayOf(day("2026-12-09")))).toBe("2026-12-04")
  })

  it("has one schedule due now, one at month end ahead, one paused", () => {
    const now = day("2026-12-02")
    const s = livelySchedules(now)
    expect(s.map((x) => x.status)).toEqual(["active", "active", "paused"])
    expect(civil(draftDayOf(s[0]?.issue as Date)) <= civil(now)).toBe(true)
    expect(civil(draftDayOf(s[1]?.issue as Date)) > civil(now)).toBe(true)
    expect(s[2]?.issue).toBeNull()
  })

  it("numbers the agreements in one series and signs only what the story signed", () => {
    const author = { userId: "u1", name: "Elodie Vasseur", email: "elodie@example.test" }
    const party = (key: string) => ({
      companyId: null,
      contactId: `c-${key}`,
      email: `${key}@x.example`,
    })
    const a = livelyAgreements(day("2026-12-02"), author, { dealer: party, supplier: party })
    expect(a.map((x) => x.seq)).toEqual([1, 2, 3])
    expect(a.map((x) => x.status)).toEqual(["signed", "partly_signed", "sent"])
    expect(a[0]?.signers.every((s) => s.at !== null)).toBe(true)
    expect(a[1]?.signers.map((s) => s.at !== null)).toEqual([true, false])
    expect(a[2]?.signers.every((s) => s.at === null)).toBe(true)
  })

  it("keeps the card mirror consistent: every invoice and charge names a seeded customer", () => {
    const customers = ["a", "b", "c", "d", "e", "f", "g"].map((k) => ({
      key: k,
      name: k.toUpperCase(),
      email: `${k}@x.example`,
      contactId: null,
    }))
    const m = livelyPaymentsMirror(day("2026-12-02"), customers)
    const ids = new Set(m.customers.map((c) => c.id))
    expect(ids.size).toBe(6)
    expect(m.subscriptions.every((s) => ids.has(s.customerId))).toBe(true)
    expect(m.invoices.every((i) => ids.has(i.customerId))).toBe(true)
    expect(m.payments.every((p) => m.invoices.some((i) => i.id === p.invoiceId))).toBe(true)
    // A trial has not been billed yet.
    const trial = m.subscriptions.find((s) => s.status === "trialing")
    expect(m.invoices.some((i) => i.subscriptionId === trial?.id)).toBe(false)
    expect(m.customers.every((c) => c.createdAt.getMilliseconds() === 0)).toBe(true)
  })
})
