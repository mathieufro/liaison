// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The lively tier's add-on layer: what a private box needs so every add-on view has a record
// to open, on top of the demo world's commerce. The demo tier leaves these out on purpose (a
// visitor's workspace shows the products world's own apps); a walk box shows every app, so
// each one holds the history the company would have:
//
// - recurring billing on (`invoicing.recurring`) and three schedules to dealers: the showroom
//   demo fleet, due now, so the app's own draft job opens this month's run (the run and its
//   drafts are the app's, never written here; the seed hands that job to the server at once
//   rather than waiting for its hourly tick); a calibration plan billed at month end; a paused
//   one;
// - the supplier e-invoices received through the books' e-invoicing platform, as the app's
//   ingest mirrors them: one waiting, one approved, one paid;
// - the agreements with the dealer network and a supplier: a signed dealer agreement, a
//   mutual NDA the supplier has not signed yet, a demo-unit loan waiting on the dealer;
// - the "Resonant Care" protection plan sold by card: the payments mirror and its stand-in
//   connection (the fixture connection answered in-process, never the processor);
// - the paid social: the Meta ads connection whose stand-in answers the world's ad account
//   (`modules/demo/meta`), reads only, so nothing can be spent.
//
// Every row is keyed on (org, kind, key) and every date is a distance from the seed's `now`,
// so a re-run adopts what is there.

import { withSystemDb } from "~/db/privileged"
import type { UserContext } from "~/db/rls"
import { enqueueAppJobForServer } from "~/infra/jobs/jobs"
import { installDemoMetaConnection } from "~/modules/demo/meta/connection"
import { installDemoPaymentsConnection } from "~/modules/demo/worlds/saas/payments/connection"
import type { SeedContext } from "~/seed/context"
import {
  type AgreementSeed,
  type AgreementStaff,
  seedAgreementHistory,
} from "~/seed/factories/agreements/agreements"
import { iso, jsonCell, shiftTime, upsertAppRow } from "~/seed/factories/app-tables"
import {
  type RecurringScheduleSpec,
  seedRecurringSchedules,
} from "~/seed/factories/commerce/invoicing"
import { installApps } from "~/seed/factories/org/apps"
import {
  type MirrorCard,
  type MirrorCustomer,
  type MirrorDispute,
  type MirrorInvoice,
  type MirrorMovement,
  type MirrorPayment,
  type MirrorSubscription,
  type PaymentsMirrorSpec,
  seedPaymentsMirror,
} from "~/seed/factories/payments/mirror"
import { seedCompanies } from "~/seed/factories/people/companies"
import { DEMO_SUPPLIERS } from "~/seed/world/fiction"
import { turnOnSeedFeatures } from "~/seed/worlds/services-features"
import type { SeedDemoWorldResult } from "../demo/seed-demo"
import {
  civil,
  decimal,
  draftDayOf,
  LIVELY_RECEIVED,
  livelyAgreements,
  livelyPaymentsMirror,
  livelySchedules,
} from "./addon-specs"

/** The apps of the layer the products world does not install. */
export const LIVELY_ADDON_APPS = ["agreements", "stripe", "ads"] as const

// ── The seeder ────────────────────────────────────────────────────────────────

export interface LivelyAddonsResult {
  schedules: string[]
  received: string[]
  agreements: string[]
  cardCustomers: number
}

/** Write the layer. Needs the world's commerce (its issuer, dealers, suppliers and customers). */
export async function seedLivelyAddons(
  ctx: SeedContext,
  world: SeedDemoWorldResult,
  admin: UserContext,
): Promise<LivelyAddonsResult> {
  const { org, commerce } = world
  if (!commerce) throw new Error("lively add-ons: the world has no commerce")
  const contactOf = (party: string): string => {
    const id = commerce.contactIdsByKey[party]
    if (!id) throw new Error(`lively add-ons: no contact for ${party}`)
    return id
  }
  const apps = await installApps(org.orgId, org.adminUserId, LIVELY_ADDON_APPS, ctx.log)
  // Catalog apps: enabled without an install would have no tables to write.
  const refused = apps.filter((a) => !a.enabled || !a.installed)
  if (refused.length > 0) {
    throw new Error(
      `lively add-ons: ${refused.map((a) => `${a.name} (${a.error ?? (a.installed ? "not enabled" : "not in this server's app catalog")})`).join(", ")}`,
    )
  }
  await turnOnSeedFeatures(org.orgId, [{ app: "invoicing", feature: "recurring" }])

  // The dealers' companies, written by the support layer: found by name, none created.
  const companyIds = await seedCompanies(
    ctx,
    admin,
    org.world.dealers.map((d) => ({ key: `dealer-${d.key}`, name: d.name })),
    {},
    { onlyExisting: true },
  )

  // ── Recurring schedules
  const schedules = livelySchedules(ctx.now)
  const scheduleSpecs: RecurringScheduleSpec[] = schedules.map((s) => ({
    key: s.key,
    contactId: contactOf(s.party),
    companyId: companyIds[s.party] ?? null,
    repeats: "month",
    billingDay: s.billingDay,
    status: s.status,
    lines: [s.line],
    nextIssueOn: s.issue ? civil(s.issue) : null,
    nextDraftOn: s.issue ? civil(draftDayOf(s.issue)) : null,
  }))
  await seedRecurringSchedules(ctx, commerce.issuerProfileId, scheduleSpecs)
  // The month-end run is the app's own `recurring-draft` job's to open, and that job ticks at the
  // top of each hour: a box seeded at :05 had no run to open for 55 minutes. Hand the job to the
  // server now (the seed never hosts it), once per org, so the schedule due today opens its run
  // within seconds of the seed.
  await enqueueAppJobForServer(
    "invoicing",
    "recurring-draft",
    { orgId: org.orgId },
    { jobId: livelyDraftJobId(org.orgId) },
  )

  // ── Received supplier e-invoices, as the ingest mirrors them
  await withSystemDb("seed-lively-received-einvoices", async (tx) => {
    for (const r of LIVELY_RECEIVED) {
      const supplier = DEMO_SUPPLIERS.find((s) => s.key === r.supplier)
      if (!supplier) throw new Error(`lively add-ons: no supplier ${r.supplier}`)
      const issued = shiftTime(ctx.now, -r.issuedDaysAgo)
      const received = shiftTime(ctx.now, -r.receivedDaysAgo, 2)
      const taxMinor = Math.round((r.beforeTaxMinor * r.vatBp) / 10_000)
      const log = [
        { raw: "received", mapped: "received", code: null, at: iso(received) },
        ...(r.status === "received"
          ? []
          : [
              {
                raw: r.status,
                mapped: r.status,
                code: r.status === "approved" ? 205 : 212,
                at: iso(shiftTime(received, 1)),
              },
            ]),
      ].map((e) => ({
        raw: e.raw,
        mapped: e.mapped,
        code: e.code,
        provider_ts: e.at,
        observed_at: e.at,
        source: "catch_up",
        reason_text: null,
      }))
      await upsertAppRow(tx, "invoicing", "received_einvoices", {
        id: ctx.id("received_einvoice", r.key),
        org_id: ctx.orgId,
        provider_app: "pennylane",
        provider_ref: `rcv_${ctx.id("received_ref", r.key).replace(/-/g, "").slice(0, 20)}`,
        supplier_name: supplier.name,
        supplier_siren: null,
        supplier_vat_id: supplier.vat,
        invoice_number: r.number,
        issue_date: civil(issued),
        due_date: civil(shiftTime(issued, r.termsDays)),
        currency: "EUR",
        total_before_tax: decimal(r.beforeTaxMinor),
        total_tax: decimal(taxMinor),
        total: decimal(r.beforeTaxMinor + taxMinor),
        status: r.status,
        status_raw: r.status,
        status_code: r.status === "received" ? null : r.status === "approved" ? 205 : 212,
        status_reason: null,
        lifecycle_log: jsonCell(log),
        actions: jsonCell([]),
        payment_linked: r.status === "collected",
        routing_address: null,
        flow_id: null,
        provider_ts: iso(received),
        received_at: iso(received),
        last_synced_at: iso(shiftTime(ctx.now, 0, -1)),
        files_pending: false,
        created_at: iso(received),
        updated_at: iso(shiftTime(ctx.now, 0, -1)),
      })
    }
  })

  // ── Agreements
  const founder = org.peopleByKey.elodie
  if (!founder) throw new Error("lively add-ons: no founder")
  const author: AgreementStaff = {
    userId: founder.userId,
    name: founder.name,
    email: founder.email,
  }
  const agreements = livelyAgreements(ctx.now, author, {
    dealer: (key) => ({
      companyId: companyIds[`dealer-${key}`] ?? null,
      contactId: contactOf(`dealer-${key}`),
      email: `sales@${slugOf(org.world.dealers.find((d) => d.key === key)?.name ?? key)}.example`,
    }),
    supplier: (key) => ({
      companyId: null,
      contactId: contactOf(key),
      email: `orders@${slugOf(DEMO_SUPPLIERS.find((s) => s.key === key)?.name ?? key)}.example`,
    }),
  })
  await seedAgreementHistory(ctx, { year: ctx.now.getUTCFullYear(), agreements })

  // ── Card payments: the protection plan, and its stand-in connection
  const mirror = livelyPaymentsMirror(
    ctx.now,
    org.world.customers.slice(0, 6).map((c) => ({
      key: c.key,
      name: c.name,
      email: c.email,
      contactId: commerce.contactIdsByKey[`customer-${c.key}`] ?? null,
    })),
  )
  await installDemoPaymentsConnection({ orgId: org.orgId, createdByUserId: org.adminUserId })
  await seedPaymentsMirror(ctx, mirror)

  // ── Paid social: the stand-in ad account, dated from this seed
  await installDemoMetaConnection({
    orgId: org.orgId,
    createdByUserId: org.adminUserId,
    anchor: ctx.now,
  })

  ctx.log(
    `lively add-ons: ${schedules.length} schedules, ${LIVELY_RECEIVED.length} received e-invoices, ${agreements.length} agreements, ${mirror.customers.length} card customers`,
  )
  return {
    schedules: scheduleSpecs.map((s) => ctx.id("recurring_schedule", s.key)),
    received: LIVELY_RECEIVED.map((r) => ctx.id("received_einvoice", r.key)),
    agreements: agreements.map((a) => ctx.id("agreement", a.key)),
    cardCustomers: mirror.customers.length,
  }
}

/** The seed's one hand-off of the month-end draft job per org (BullMQ drops a repeat add). */
function livelyDraftJobId(orgId: string): string {
  return `lively-recurring-draft-${orgId}`
}

function slugOf(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}
