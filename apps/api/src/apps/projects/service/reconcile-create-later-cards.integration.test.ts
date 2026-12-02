// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Create invoice and Undo on a reconcile card, on the real database, with the invoicing app
// registered from source: the projects handler runs each step in its own short transaction (as
// the core host runs it) around invoicing's preview, draft and discard. No number is ever taken
// here; a person issues the draft.
//
// This file: later cards of a month, credited and left-out work, and a retainer's last month. The world (org, people, companies, issuer, helpers) is
// __tests__/reconcile-world.ts; the cases are split over several files so no one file holds a unit
// shard for minutes.

import { describe, expect, it } from "bun:test"
import { sql as drizzleSql } from "drizzle-orm"
import {
  reconcileCreateInvoice,
  reconcileFacts,
  reconcilePropose,
  reconcileUndo,
} from "~/apps/projects/handlers"
import { extractRows } from "~/db"
import { __privileged_db__ as db } from "~/db/connection"
import { withRlsContext } from "~/db/rls"
import type { AppCell } from "~/seed/factories/app-tables"
import {
  actorOf,
  addTime,
  approveIssue,
  call,
  closedTask,
  create,
  dailyProject,
  day,
  docsOf,
  draftedOn,
  draftLinesOf,
  FINANCE,
  issuedAdvance,
  keys,
  lineOf,
  offFrom,
  orgId,
  otherLead,
  proposal,
  retainerProject,
  retainerSchedule,
  retainerTimebox,
  run,
  setSchedule,
  stateOf,
  useReconcileWorld,
} from "./__tests__/reconcile-world"
import { reserveClaims } from "./claims"

useReconcileWorld()

describe("two cards of one month", () => {
  it("never hold the same task's month, whatever key each is drafted under", async () => {
    const r = await retainerProject(["2026-09"])
    const a = await closedTask(r.id, "Upkeep", null, [["2026-09-03", 600]])
    const mine = await proposal(r.key, "2026-09", [lineOf("Upkeep", [a])])
    const theirs = await run(
      reconcilePropose,
      { project: r.key, month: "2026-09", lines: [lineOf("Upkeep", [a])] },
      { userId: otherLead.userId },
    )
    expect((await create(mine)).error).toBeUndefined()
    const second = await withRlsContext(actorOf(otherLead.userId, FINANCE), (tx) =>
      reserveClaims(tx as never, {
        orgId,
        reconciliationId: theirs.reconciliationId,
        documentRef: "retainer:another:2026-09",
      }),
    ).then(
      () => "reserved",
      (e) => (e as { code?: string }).code,
    )
    expect(second).toBe("already_on")
  }, 120_000)
})

describe("a task billed by its time whose invoice was credited", () => {
  it("is billed whole again on a new card, whatever was left out of a card since", async () => {
    const p = await dailyProject()
    await call("projects_timePlanSet", { projectId: p.id, basis: "hourly" })
    const a = await closedTask(p.id, "Support", "2026-09-10", [["2026-09-09", 120]])
    const sep = await proposal(p.key, "2026-09", [lineOf("Support", [a])])
    expect((await create(sep)).error).toBeUndefined()
    await addTime(p.id, a, [["2026-09-20", 60]])
    const now = await closedTask(p.id, "October", "2026-10-10", [["2026-10-09", 60]])
    const oct = await proposal(p.key, "2026-10", [lineOf("October", [now])], {
      excluded: [{ taskId: a, reason: "client_own" }],
    })
    expect(oct.lines.map((l: any) => l.taskIds)).toEqual([[now]])
    expect((await create(oct)).error).toBeUndefined()
    expect(
      (await run(reconcileFacts, { project: p.key, month: "2026-11" })).unbilledEarlier,
    ).toEqual([])
    await db.execute(drizzleSql`
      UPDATE app_projects.billing_claims SET state = 'credited'
       WHERE reconciliation_id = ${sep.reconciliationId}::uuid`)
    await db.execute(drizzleSql`
      UPDATE app_projects.reconciliations SET state = 'credited'
       WHERE id = ${sep.reconciliationId}::uuid`)
    const again = await proposal(p.key, "2026-09", [lineOf("Support", [a])])
    expect(again.lines.map((l: any) => l.billMinutes)).toEqual([180])
    const made = await create(again)
    expect(made.error).toBeUndefined()
    expect((await draftLinesOf(made.documentId)).map((l) => l.slice(1))).toEqual([[3, 93000]])
  }, 120_000)
})

describe("time entered after a parent and its subtask were billed by their time", () => {
  it("is listed once, on the task it was entered on", async () => {
    const p = await dailyProject()
    await call("projects_timePlanSet", { projectId: p.id, basis: "hourly" })
    const parent = await closedTask(p.id, "Whole", "2026-09-10", [["2026-09-09", 120]])
    const child = await call<{ id: string }>("projects_createTask", {
      projectId: p.id,
      title: "Part",
      statusLabel: "done",
      parentTaskId: parent,
    })
    await db.execute(
      drizzleSql`UPDATE app_projects.tasks SET completed_at = '2026-09-11 10:00+00'::timestamptz WHERE id = ${child.id}::uuid`,
    )
    await addTime(p.id, child.id, [["2026-09-11", 60]])
    const sep = await proposal(p.key, "2026-09", [lineOf("Both", [parent, child.id])])
    expect(sep.lines[0].billMinutes).toBe(180)
    expect((await create(sep)).error).toBeUndefined()
    await addTime(p.id, child.id, [["2026-09-20", 60]])
    const oct = await proposal(p.key, "2026-10", [])
    expect(oct.lines.map((l: any) => [l.taskIds, l.billMinutes])).toEqual([[[child.id], 60]])
    expect((await create(oct)).error).toBeUndefined()
    await addTime(p.id, parent, [["2026-09-21", 30]])
    const nov = await proposal(p.key, "2026-11", [])
    expect(nov.lines.map((l: any) => [l.taskIds, l.billMinutes])).toEqual([[[parent], 30]])
  }, 120_000)
})

describe("work left out of a card on purpose", () => {
  it("late hours left out of a retainer card stay out, what is entered later does not, and naming the task adds them back", async () => {
    const r = await retainerProject(["2026-09", "2026-10", "2026-11", "2026-12"])
    const a = await closedTask(r.id, "Upkeep", null, [["2026-09-03", 41 * 60]])
    const sep = await proposal(r.key, "2026-09", [lineOf("Upkeep", [a])])
    expect((await create(sep)).error).toBeUndefined()
    const b = await closedTask(r.id, "Theirs", null, [["2026-09-20", 600]])
    const oct = await proposal(r.key, "2026-10", [], {
      excluded: [{ taskId: b, reason: "client_own" }],
    })
    expect(oct.lines).toEqual([])
    expect((await create(oct)).error).toBeUndefined()
    const facts = await run(reconcileFacts, { project: r.key, month: "2026-11" })
    expect(facts.unbilledEarlier).toEqual([])
    expect(facts.leftOff).toEqual([])
    await addTime(r.id, b, [["2026-09-21", 120]])
    const later = await run(reconcileFacts, { project: r.key, month: "2026-11" })
    expect(later.unbilledEarlier.map((t: any) => [t.id, t.realMinutes])).toEqual([[b, 120]])
    const nov = await proposal(r.key, "2026-11", [lineOf("Theirs after all", [b])])
    expect(nov.lines.map((l: any) => [l.workMonth, l.billMinutes])).toEqual([["2026-09", 720]])
    const made = await create(nov)
    expect((await draftLinesOf(made.documentId)).map((l) => l.slice(1))).toEqual([
      [1, 450000],
      [12, 12000],
    ])
    expect(
      (await run(reconcileFacts, { project: r.key, month: "2026-12" })).unbilledEarlier,
    ).toEqual([])
  }, 120_000)

  it("the month's own card keeps the client's own work out of every later one, and an undone card forgets it", async () => {
    const r = await retainerProject(["2026-09", "2026-10", "2026-11"])
    const a = await closedTask(r.id, "Upkeep", null, [["2026-09-03", 41 * 60]])
    const b = await closedTask(r.id, "Theirs", null, [["2026-09-04", 600]])
    const sep = await proposal(r.key, "2026-09", [lineOf("Upkeep", [a])], {
      excluded: [{ taskId: b, reason: "client_own" }],
    })
    expect((await create(sep)).error).toBeUndefined()
    await addTime(r.id, b, [["2026-09-20", 60]])
    expect(
      (await run(reconcileFacts, { project: r.key, month: "2026-10" })).unbilledEarlier,
    ).toEqual([])
    const c = await closedTask(r.id, "Late", null, [["2026-09-22", 60]])
    const oct = await proposal(r.key, "2026-10", [], {
      excluded: [{ taskId: c, reason: "client_own" }],
    })
    expect((await create(oct)).error).toBeUndefined()
    expect(
      (await run(reconcileFacts, { project: r.key, month: "2026-11" })).unbilledEarlier,
    ).toEqual([])
    expect((await run(reconcileUndo, { reconciliationId: oct.reconciliationId })).undone).toBe(true)
    expect(
      (await run(reconcileFacts, { project: r.key, month: "2026-11" })).unbilledEarlier.map(
        (t: any) => t.id,
      ),
    ).toEqual([c])
  }, 120_000)

  it("a closed task left out of a later card by the day stays out of the ones after it, unless a line names it", async () => {
    const p = await dailyProject()
    const a = await closedTask(p.id, "First", "2026-09-04", [], "1 day")
    const sep = await proposal(p.key, "2026-09", [lineOf("First", [a])])
    expect((await create(sep)).error).toBeUndefined()
    await draftedOn(sep, "2026-09-05")
    const theirs = await closedTask(p.id, "Theirs", "2026-09-20", [], "2 days")
    const now = await closedTask(p.id, "October", "2026-10-10", [], "1 day")
    const oct = await proposal(p.key, "2026-10", [lineOf("October", [now])], {
      excluded: [{ taskId: theirs, reason: "client_own" }],
    })
    expect((await create(oct)).error).toBeUndefined()
    expect(
      (await run(reconcileFacts, { project: p.key, month: "2026-11" })).unbilledEarlier,
    ).toEqual([])
    expect((await proposal(p.key, "2026-11", [])).lines).toEqual([])
    const named = await proposal(p.key, "2026-11", [lineOf("Theirs after all", [theirs])])
    expect(named.lines.map((l: any) => l.billMinutes)).toEqual([day(2)])
    expect((await create(named)).error).toBeUndefined()
  }, 120_000)
})

describe("the last month of a retainer, and a project billed another way since", () => {
  /** September invoiced at 47 h of 40, then 18 h more told of it. */
  async function lastMonth(months: string[] = ["2026-09"], extra: Record<string, AppCell> = {}) {
    const r = await retainerProject(months, extra)
    const a = await closedTask(r.id, "Upkeep", null, [["2026-09-03", 47 * 60]])
    const sep = await proposal(r.key, "2026-09", [lineOf("Upkeep", [a])])
    const made = await create(sep)
    expect(made.error).toBeUndefined()
    await approveIssue(made.documentId)
    await addTime(r.id, a, [["2026-09-18", 18 * 60]])
    return { ...r, a }
  }

  it("turned off from the next month, its later hours bill alone from that month's card, once", async () => {
    const r = await lastMonth()
    await setSchedule(r.schedule, { terms: offFrom("2026-10") })
    const c = await closedTask(r.id, "October", "2026-10-08", [["2026-10-07", 300]])
    const oct = await proposal(r.key, "2026-10", [lineOf("October", [c])])
    expect(oct.notice?.title).toBe("Earlier hours only")
    expect(oct.createInvoice).toBe("yes")
    expect(oct.tot[0]).toMatchObject({ k: "Excl. VAT" })
    const made = await create(oct)
    expect(made.error).toBeUndefined()
    expect((await draftLinesOf(made.documentId)).map((l) => l.slice(1))).toEqual([[18, 12000]])
    expect((await stateOf(oct.reconciliationId))?.document_ref).toBe(
      `reconcile:${oct.reconciliationId}:${oct.revision}`,
    )
    // Only the earlier hours are claimed: October's are the schedule's.
    const claims = extractRows<{ k: string; n: number }>(
      await db.execute(drizzleSql`
        SELECT period_key AS k, counted_minutes AS n FROM app_projects.billing_claims
         WHERE reconciliation_id = ${oct.reconciliationId}::uuid AND state = 'reserved'`),
    )
    expect(claims).toEqual([{ k: "2026-09+2", n: 1080 }])
    // Pressed again: the same draft. Undone and made again: one draft still.
    expect((await create(oct)).documentId).toBe(made.documentId)
    expect((await run(reconcileUndo, { reconciliationId: oct.reconciliationId })).undone).toBe(true)
    const again = await create(oct)
    expect(again.error).toBeUndefined()
    expect((await approveIssue(again.documentId)).status).toBe("approved")
    expect((await stateOf(oct.reconciliationId))?.state).toBe("invoiced")
    // October's own hours are not a retainer month's later hours, on any card after.
    await addTime(r.id, c, [["2026-10-09", 600]])
    await closedTask(r.id, "More October", "2026-10-21", [["2026-10-20", 60]])
    const nov = await run(reconcileFacts, { project: r.key, month: "2026-11" })
    expect(nov.unbilledEarlier.filter((t: any) => t.workMonth)).toEqual([])
    // More of September still goes on the next card.
    await addTime(r.id, r.a, [["2026-09-19", 60]])
    const novCard = await proposal(r.key, "2026-11", [])
    const novMade = await create(novCard)
    expect((await draftLinesOf(novMade.documentId)).map((l) => l.slice(1))).toEqual([[1, 12000]])
  }, 180_000)

  it("with its schedule ended, they bill alone too", async () => {
    const r = await lastMonth()
    await setSchedule(r.schedule, { terms: offFrom("2026-10"), status: "ended" })
    const oct = await proposal(r.key, "2026-10", [])
    const made = await create(oct)
    expect(made.error).toBeUndefined()
    expect((await draftLinesOf(made.documentId)).map((l) => l.slice(1))).toEqual([[18, 12000]])
  }, 120_000)

  it("with a new schedule from the next month, they bill at the old one's rate and hours beside its fee", async () => {
    const r = await lastMonth()
    await setSchedule(r.schedule, { terms: offFrom("2026-10"), status: "ended" })
    const next = await retainerSchedule(r.id, "2026-10", {
      retainer_minutes: 6000,
      retainer_overage_rate_minor: 15000,
    })
    await retainerTimebox(r.id, next, "2026-10-01", "2026-10-31")
    const oct = await proposal(r.key, "2026-10", [])
    const made = await create(oct)
    expect(made.error).toBeUndefined()
    expect((await draftLinesOf(made.documentId)).map((l) => l.slice(1))).toEqual([
      [1, 450000],
      [18, 12000],
    ])
  }, 120_000)

  it("on a project billed by the hour since, they bill as the retainer's beside its own lines", async () => {
    const r = await lastMonth()
    await setSchedule(r.schedule, { terms: offFrom("2026-10"), status: "ended" })
    await call("projects_timePlanSet", { projectId: r.id, basis: "hourly" })
    await call("projects_billingTermsSet", { projectId: r.id, rate: 90, currency: "EUR" })
    // Closed in October, with time of September's fee on it: only October's is billed by the hour.
    const c = await closedTask(r.id, "October", "2026-10-08", [
      ["2026-09-10", 240],
      ["2026-10-07", 120],
    ])
    const oct = await proposal(r.key, "2026-10", [lineOf("October", [c])])
    expect(oct.lines.map((l: any) => [l.workMonth ?? null, l.billMinutes])).toEqual([
      [null, 120],
      ["2026-09", 22 * 60],
    ])
    const made = await create(oct)
    expect(made.error).toBeUndefined()
    expect((await draftLinesOf(made.documentId)).map((l) => l.slice(1))).toEqual([
      [2, 9000],
      [22, 12000],
    ])
    const doc = extractRows<{ total: string; n: number }>(
      await db.execute(drizzleSql`
        SELECT subtotal_minor::text AS total,
               (external_refs->'retainer'->'late'->0->>'overage_minutes')::int AS n
          FROM app_invoicing.documents WHERE id = ${made.documentId}::uuid`),
    )[0]
    expect(doc).toEqual({ total: "282000", n: 1320 })
    await approveIssue(made.documentId)
    expect(
      (await run(reconcileFacts, { project: r.key, month: "2026-11" })).unbilledEarlier,
    ).toEqual([])
  }, 120_000)

  it("on a project with a fixed price since, the card says what it cannot bill and how to", async () => {
    const r = await lastMonth()
    await setSchedule(r.schedule, { terms: offFrom("2026-10"), status: "ended" })
    await call("projects_timePlanSet", { projectId: r.id, basis: "fixed" })
    const oct = await proposal(r.key, "2026-10", [])
    const said = JSON.stringify(oct.cardNotes)
    expect(oct.lines).toEqual([])
    expect(said).toContain("18 h of 2026-09")
    expect(said).toContain("bill it by hand")
    expect(oct.createInvoice ?? null).toBeNull()
    const facts = await run(reconcileFacts, { project: r.key, month: "2026-10" })
    expect(facts.message).toContain("bill it by hand")
  }, 120_000)

  it("a closed task inside the fee is not billed by the day since, and hours within the fee are said to be nothing", async () => {
    const r = await retainerProject(["2026-09"])
    const a = await closedTask(r.id, "Upkeep", null, [["2026-09-03", 600]])
    const sep = await proposal(r.key, "2026-09", [lineOf("Upkeep", [a])])
    expect((await create(sep)).error).toBeUndefined()
    const b = await closedTask(r.id, "Closed late", "2026-09-25", [["2026-09-24", 300]])
    await setSchedule(r.schedule, { terms: offFrom("2026-10"), status: "ended" })
    const alone = await proposal(r.key, "2026-10", [])
    expect(alone.createInvoice ?? null).toBeNull()
    // Nothing to set: the hours are inside the fee, and it says so.
    expect(alone.notice).toMatchObject({ title: "Nothing to bill" })
    const refused = await create(alone)
    expect(refused.error).toMatchObject({ code: "nothing_to_bill" })
    expect(refused.error.message).toContain("there is nothing to bill")
    expect(JSON.stringify([alone.notice, refused.error])).not.toContain("recurring schedule")
    expect(await docsOf(r.id)).toHaveLength(1)
    await call("projects_timePlanSet", { projectId: r.id, basis: "daily" })
    await call("projects_billingTermsSet", { projectId: r.id, rate: 930, currency: "EUR" })
    const c = await closedTask(r.id, "October", "2026-10-08", [], "1 day")
    const oct = await proposal(r.key, "2026-10", [lineOf("October", [c])])
    expect(oct.lines.map((l: any) => [l.taskIds[0], l.workMonth ?? null, l.billMinutes])).toEqual([
      [c, null, day(1)],
      [b, "2026-09", 300],
    ])
    const made = await create(oct)
    expect(made.error).toBeUndefined()
    // 10 h and 5 h of 40: nothing above the fee, and the day.
    expect((await draftLinesOf(made.documentId)).map((l) => l.slice(1))).toEqual([[1, 93000]])
    expect(
      (await run(reconcileFacts, { project: r.key, month: "2026-11" })).unbilledEarlier,
    ).toEqual([])
  }, 120_000)

  it("work of a period billed by the day is said on a retainer's card, which cannot bill it", async () => {
    const p = await dailyProject()
    const a = await closedTask(p.id, "First", "2026-09-04", [], "1 day")
    const sep = await proposal(p.key, "2026-09", [lineOf("First", [a])])
    expect((await create(sep)).error).toBeUndefined()
    await closedTask(p.id, "Closed after", "2026-09-20", [], "2 days")
    await call("projects_timePlanSet", { projectId: p.id, basis: "retainer" })
    const schedule = await retainerSchedule(p.id, "2026-10")
    await retainerTimebox(p.id, schedule, "2026-10-01", "2026-10-31")
    const oct = await proposal(p.key, "2026-10", [])
    const said = JSON.stringify(oct.cardNotes)
    expect(said).toContain("Closed after")
    expect(said).toContain("bill it by hand")
    expect(oct.lines).toEqual([])
  }, 120_000)

  it("a prepaid month deducts its advance and bills the later hours of the month before, and its own later hours next", async () => {
    const r = await lastMonth(["2026-09", "2026-10", "2026-11"], { covers: "period_ended" })
    await db.execute(drizzleSql`
      UPDATE app_invoicing.recurring_schedules SET covers = 'period_ahead' WHERE id = ${r.schedule}::uuid`)
    await issuedAdvance(r.id, `F-2026-9${keys}`)
    const c = await closedTask(r.id, "October", null, [["2026-10-07", 42 * 60]])
    const oct = await proposal(r.key, "2026-10", [lineOf("October", [c])])
    const made = await create(oct)
    expect(made.error).toBeUndefined()
    expect((await draftLinesOf(made.documentId)).map((l) => l.slice(1))).toEqual([
      [1, 450000],
      [2, 12000],
      [18, 12000],
      [-1, 450000],
    ])
    await addTime(r.id, c, [["2026-10-20", 180]])
    const nov = await proposal(r.key, "2026-11", [])
    const novMade = await create(nov)
    expect(novMade.error).toBeUndefined()
    expect((await draftLinesOf(novMade.documentId)).map((l) => l.slice(1))).toEqual([
      [1, 450000],
      [3, 12000],
    ])
  }, 120_000)

  it("a month with no overage of its own can be made without its earlier one, which then never bills", async () => {
    const r = await lastMonth(["2026-09", "2026-10", "2026-11"])
    const oct = await proposal(r.key, "2026-10", [])
    expect(oct.waiveOverage).toBe(true)
    const made = await run(reconcileCreateInvoice, {
      reconciliationId: oct.reconciliationId,
      revision: oct.revision,
      waiveOverage: true,
    })
    expect(made.error).toBeUndefined()
    expect((await draftLinesOf(made.documentId)).map((l) => l.slice(1))).toEqual([[1, 450000]])
    await approveIssue(made.documentId)
    await addTime(r.id, r.a, [["2026-09-28", 60]])
    const nov = await proposal(r.key, "2026-11", [])
    const novMade = await create(nov)
    expect((await draftLinesOf(novMade.documentId)).map((l) => l.slice(1))).toEqual([
      [1, 450000],
      [1, 12000],
    ])
  }, 120_000)
})
