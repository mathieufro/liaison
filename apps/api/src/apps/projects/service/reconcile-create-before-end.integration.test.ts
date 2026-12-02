// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Create invoice and Undo on a reconcile card, on the real database, with the invoicing app
// registered from source: the projects handler runs each step in its own short transaction (as
// the core host runs it) around invoicing's preview, draft and discard. No number is ever taken
// here; a person issues the draft.
//
// This file: retainer months whose card bills no line, and periods invoiced before they end. The world (org, people, companies, issuer, helpers) is
// __tests__/reconcile-world.ts; the cases are split over several files so no one file holds a unit
// shard for minutes.

import { describe, expect, it } from "bun:test"
import { sql as drizzleSql } from "drizzle-orm"
import {
  reconcileFacts,
  reconcileLineUpdate,
  reconcilePropose,
  reconcileUndo,
} from "~/apps/projects/handlers"
import { extractRows } from "~/db"
import { __privileged_db__ as db } from "~/db/connection"
import { seedContext } from "~/seed/context"
import type { AppCell } from "~/seed/factories/app-tables"
import { seedTaskTime } from "~/seed/factories/projects/time"
import {
  actorOf,
  addTime,
  approveIssue,
  call,
  claimsOf,
  closedTask,
  create,
  dailyProject,
  day,
  docsOf,
  draftedOn,
  draftLinesOf,
  HPD,
  issuedOf,
  lineOf,
  orgId,
  otherLead,
  owner,
  proposal,
  retainerProject,
  run,
  stateOf,
  useReconcileWorld,
} from "./__tests__/reconcile-world"

useReconcileWorld()

describe("issuing a retainer month whose card bills no line", () => {
  it("a line the biller set to 0, or left off, does not keep the month's fee from issuing", async () => {
    const r = await retainerProject(["2026-10"])
    const t = await closedTask(r.id, "Extra", "2026-10-20", [["2026-10-12", 120]])
    const card = await run(reconcilePropose, {
      project: r.key,
      month: "2026-10",
      lines: [{ name: "Extra", taskIds: [t], proofs: [] }],
    })
    const zeroed = await run(reconcileLineUpdate, {
      reconciliationId: card.reconciliationId,
      revision: card.revision,
      lineId: card.lines[0].lineId,
      bill: 0,
    })
    expect(zeroed.error).toBeUndefined()
    const out = await create(zeroed)
    expect(out.error).toBeUndefined()
    expect(await claimsOf(card.reconciliationId)).toEqual(["left_off"])
    expect((await approveIssue(out.documentId)).status).toBe("approved")
    const issued = await issuedOf(r.id)
    expect(issued).toHaveLength(1)
    expect((await draftLinesOf(issued[0]?.id)).map((l) => l.slice(1))).toEqual([[1, 450000]])
    expect((await stateOf(card.reconciliationId))?.state).toBe("invoiced")
  }, 120_000)

  it("created, undone and created again with no line, it issues once", async () => {
    const r = await retainerProject(["2026-10"])
    const t = await closedTask(r.id, "Work", "2026-10-20", [["2026-10-12", 120]])
    const card = await run(reconcilePropose, {
      project: r.key,
      month: "2026-10",
      lines: [{ name: "Work", taskIds: [t], proofs: [] }],
    })
    const first = await create(card)
    expect(first.error).toBeUndefined()
    const undone = await run(reconcileUndo, { reconciliationId: card.reconciliationId })
    expect(undone.undone).toBe(true)
    const zeroed = await run(reconcileLineUpdate, {
      reconciliationId: card.reconciliationId,
      revision: undone.revision ?? undone.card?.revision ?? card.revision,
      lineId: card.lines[0].lineId,
      bill: 0,
    })
    expect(zeroed.error).toBeUndefined()
    const again = await create(zeroed)
    expect(again.error).toBeUndefined()
    expect((await approveIssue(again.documentId)).status).toBe("approved")
    expect(await issuedOf(r.id)).toHaveLength(1)
    // The month is billed: a new ask draws the same card, and Create makes nothing more.
    const asked = await run(reconcilePropose, { project: r.key, month: "2026-10", lines: [] })
    expect((await create(asked)).error).toBeDefined()
    expect(await docsOf(r.id)).toHaveLength(1)
  }, 120_000)

  it("a card that bills work not reserved for it is refused with what to do, and doing it issues the month", async () => {
    const r = await retainerProject(["2026-10"])
    const t = await closedTask(r.id, "Work", "2026-10-20", [["2026-10-12", 120]])
    const card = await run(reconcilePropose, {
      project: r.key,
      month: "2026-10",
      lines: [{ name: "Work", taskIds: [t], proofs: [] }],
    })
    const out = await create(card)
    expect(out.error).toBeUndefined()
    await db.execute(
      drizzleSql`UPDATE app_projects.billing_claims SET state = 'released'
                  WHERE reconciliation_id = ${card.reconciliationId}::uuid`,
    )
    const refused = await approveIssue(out.documentId).then(
      (d) => JSON.stringify(d),
      (e) => `${String(e)} ${JSON.stringify(e, Object.getOwnPropertyNames(e as object))}`,
    )
    expect(refused).toContain("Undo")
    expect(await issuedOf(r.id)).toHaveLength(0)
    const undone = await run(reconcileUndo, { reconciliationId: card.reconciliationId })
    expect(undone.undone).toBe(true)
    const again = await run(reconcilePropose, {
      project: r.key,
      month: "2026-10",
      lines: [{ name: "Work", taskIds: [t], proofs: [] }],
    })
    const redrafted = await create(again)
    expect(redrafted.error).toBeUndefined()
    expect((await approveIssue(redrafted.documentId)).status).toBe("approved")
    expect(await issuedOf(r.id)).toHaveLength(1)
  }, 120_000)
})

describe("a period invoiced before it ends", () => {
  it("says on the card that it is not over, and a month that has not begun is never drafted", async () => {
    const p = await dailyProject()
    const now = new Date()
    const month = (n: number) =>
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + n, 1)).toISOString().slice(0, 7)
    const t = await closedTask(p.id, "Now", now.toISOString().slice(0, 10), [], "1 day")
    const current = await proposal(p.key, month(0), [lineOf("Now", [t])])
    expect(current.error).toBeUndefined()
    expect(current.message).toContain("This period is not over: it ends on")
    expect(JSON.stringify(current.cardNotes)).toContain("goes on the next card")
    expect(current.createInvoice).toBe("yes")
    const made = await create(current)
    expect(made.error).toBeUndefined()
    expect(JSON.stringify(made.cardNotes)).toContain("This period is not over")
    const approval = extractRows<{ s: string }>(
      await db.execute(drizzleSql`
        SELECT summary::text AS s FROM kernel.approval_requests
         WHERE org_id = ${orgId}::uuid AND current_payload->>'draft_id' = ${made.documentId}`),
    )[0]
    expect(approval?.s).toContain("not over")
    // A past month says nothing of the sort.
    const past = await proposal(p.key, "2026-10", [])
    expect(past.message).not.toContain("not over")
    const r = await retainerProject([month(1)])
    const next = await proposal(r.key, month(1), [])
    expect(next.createInvoice ?? null).toBeNull()
    expect(next.notice?.title).toBe("Not started yet")
    expect((await create(next)).error).toMatchObject({ code: "period_not_started" })
    expect(await docsOf(r.id)).toEqual([])
  }, 120_000)

  it("lists work closed in it afterwards on the next card, by the day, once", async () => {
    const p = await dailyProject()
    const a = await closedTask(p.id, "First", "2026-09-04", [["2026-09-03", HPD]], "1 day")
    const jan = await proposal(p.key, "2026-09", [lineOf("First", [a])])
    const made = await create(jan)
    expect(made.error).toBeUndefined()
    await draftedOn(jan, "2026-09-05")
    await approveIssue(made.documentId)
    const planned = await closedTask(p.id, "Late planned", "2026-09-20", [], "2 days")
    const extra = await closedTask(p.id, "Late extra", "2026-09-22", [["2026-09-22", 60]])
    const now = await closedTask(p.id, "October", "2026-10-10", [], "1 day")
    const facts = await run(reconcileFacts, { project: p.key, month: "2026-10" })
    expect(facts.unbilledEarlier.map((t: any) => t.id).sort()).toEqual([planned, extra].sort())
    // Asked with the month's own line alone, the card lists the rest by itself.
    const oct = await proposal(p.key, "2026-10", [lineOf("October", [now])])
    expect(oct.error).toBeUndefined()
    const byName = new Map<string, any>(oct.lines.map((l: any) => [l.name, l]))
    expect(byName.get("Earlier work, closed after its invoice")).toMatchObject({
      taskIds: [planned],
      billMinutes: day(2),
    })
    expect(byName.get("Earlier work not in the plan, closed after its invoice")).toMatchObject({
      taskIds: [extra],
      billMinutes: 0,
    })
    // Asked again, the same card comes back.
    expect((await proposal(p.key, "2026-10", [lineOf("October", [now])])).outcome).toBe("unchanged")
    const oneMade = await create(oct)
    expect(oneMade.error).toBeUndefined()
    expect((await draftLinesOf(oneMade.documentId)).map((l) => l[1])).toEqual([1, 2])
    await approveIssue(oneMade.documentId)
    // Billed, or left off, it is never offered again.
    const nov = await run(reconcileFacts, { project: p.key, month: "2026-11" })
    expect(nov.unbilledEarlier).toEqual([])
    const novCard = await proposal(p.key, "2026-11", [])
    expect(novCard.lines).toEqual([])
  }, 120_000)

  it("keeps the client's own work, and what was on the period's card, off the next one", async () => {
    const p = await dailyProject()
    const a = await closedTask(p.id, "First", "2026-09-04", [], "1 day")
    const own = await closedTask(p.id, "Client's own", "2026-09-04", [], "1 day")
    // Proposed with it first, then without: what is left out is kept on the card as it stands.
    await proposal(p.key, "2026-09", [lineOf("First", [a])])
    const sep = await proposal(p.key, "2026-09", [lineOf("First", [a])], {
      excluded: [{ taskId: own, reason: "client_own" }],
    })
    const made = await create(sep)
    expect(made.error).toBeUndefined()
    await draftedOn(sep, "2026-09-05")
    const facts = await run(reconcileFacts, { project: p.key, month: "2026-10" })
    expect(facts.unbilledEarlier).toEqual([])
    expect((await proposal(p.key, "2026-10", [])).lines).toEqual([])
    // Dated back into the period after its invoice, work nobody billed is listed all the same.
    const back = await closedTask(p.id, "Dated back", "2026-09-03", [], "1 day")
    const again = await run(reconcileFacts, { project: p.key, month: "2026-10" })
    expect(again.unbilledEarlier.map((t: any) => t.id)).toEqual([back])
    // Excluded on this card, it is off it.
    const without = await proposal(p.key, "2026-10", [], {
      excluded: [{ taskId: back, reason: "client_own" }],
    })
    expect(without.lines).toEqual([])
  }, 120_000)

  it("lists at 0 a late subtask of billed work, for a person to set", async () => {
    const p = await dailyProject()
    const parent = await closedTask(p.id, "Whole", "2026-09-04", [], "3 days")
    const sep = await proposal(p.key, "2026-09", [lineOf("Whole", [parent])])
    expect((await create(sep)).error).toBeUndefined()
    await draftedOn(sep, "2026-09-05")
    const child = await call<{ id: string }>("projects_createTask", {
      projectId: p.id,
      title: "Part",
      statusLabel: "done",
      parentTaskId: parent,
      timebox: "1 day",
    })
    await db.execute(
      drizzleSql`UPDATE app_projects.tasks SET completed_at = '2026-09-20 10:00+00'::timestamptz WHERE id = ${child.id}::uuid`,
    )
    const oct = await proposal(p.key, "2026-10", [])
    expect(oct.lines).toHaveLength(1)
    expect(oct.lines[0]).toMatchObject({ taskIds: [child.id], billMinutes: 0 })
    expect(oct.lines[0].name).toContain("part of other work")
  }, 120_000)
})

describe("a retainer month invoiced before it ends", () => {
  /** September invoiced on the 5th at `hours`, on a 40 h retainer. */
  async function september(hours: number, extra: Record<string, AppCell> = {}) {
    const r = await retainerProject(["2026-08", "2026-09", "2026-10", "2026-11"], extra)
    const a = await closedTask(r.id, "Upkeep", null, [["2026-09-03", hours * 60]])
    const sep = await proposal(r.key, "2026-09", [lineOf("Upkeep", [a])])
    expect(sep.error).toBeUndefined()
    const made = await create(sep)
    expect(made.error).toBeUndefined()
    await draftedOn(sep, "2026-09-05")
    await approveIssue(made.documentId)
    return { ...r, a, made }
  }
  const late = (description: string) => description.includes("worked after its invoice")

  it("bills its later hours above the retainer on the next card, as that month's, once", async () => {
    const r = await september(47)
    // Later in September: 10 h on the same task, 8 h on a new one closed then, 30 min entered
    // for a day before the invoice.
    await seedTaskTime(seedContext({ orgId, now: new Date() }), actorOf(owner.userId, ["*"]), [
      { taskId: r.a, projectId: r.id, workDate: "2026-09-18", minutes: 600 },
      { taskId: r.a, projectId: r.id, workDate: "2026-09-02", minutes: 30 },
    ] as never)
    const b = await closedTask(r.id, "New", "2026-09-25", [["2026-09-24", 480]])
    const c = await closedTask(r.id, "October", "2026-10-08", [["2026-10-07", 600]])
    const facts = await run(reconcileFacts, { project: r.key, month: "2026-10" })
    expect(
      facts.unbilledEarlier.map((t: any) => [t.id, t.realMinutes, t.workMonth]).sort(),
    ).toEqual(
      [
        [r.a, 630, "2026-09"],
        [b, 480, "2026-09"],
      ].sort(),
    )
    const oct = await proposal(r.key, "2026-10", [lineOf("October", [c])])
    const lateLine = oct.lines.find((l: any) => l.workMonth === "2026-09")
    expect(lateLine).toMatchObject({ billMinutes: 1110, realMinutes: 1110 })
    expect(lateLine.taskIds.sort()).toEqual([r.a, b].sort())
    expect(lateLine.name).toBe("Earlier work, September 2026, done after its invoice")
    const made = await create(oct)
    expect(made.error).toBeUndefined()
    // October used 10 h of 40: the fee. September was at 47 of 40 already: 18.5 h at 120.00.
    expect((await draftLinesOf(made.documentId)).map((l) => [late(l[0]), l[1], l[2]])).toEqual([
      [false, 1, 450000],
      [true, 18.5, 12000],
    ])
    await approveIssue(made.documentId)
    const nov = await run(reconcileFacts, { project: r.key, month: "2026-11" })
    expect(nov.unbilledEarlier).toEqual([])
    expect((await proposal(r.key, "2026-11", [])).lines).toEqual([])
  }, 120_000)

  it("counts later hours inside the month's included hours first, and keeps the next month's whole", async () => {
    const r = await september(30)
    const b = await closedTask(r.id, "New", "2026-09-25", [["2026-09-24", 12 * 60]])
    const c = await closedTask(r.id, "October", "2026-10-08", [["2026-10-07", 40 * 60]])
    const oct = await proposal(r.key, "2026-10", [
      lineOf("October", [c]),
      lineOf("Site search, September", [b]),
    ])
    // A line that names only late work keeps its own words.
    expect(oct.lines.find((l: any) => l.workMonth === "2026-09")?.name).toBe(
      "Site search, September",
    )
    const made = await create(oct)
    // October: 40 of 40. September: 30 + 12 = 42 of 40, so 2 h above.
    expect((await draftLinesOf(made.documentId)).map((l) => [late(l[0]), l[1], l[2]])).toEqual([
      [false, 1, 450000],
      [true, 2, 12000],
    ])
  }, 120_000)

  it("takes its later hours out of what it rolls into the next month", async () => {
    const r = await september(30, { retainer_rollover: "next" })
    const b = await closedTask(r.id, "New", "2026-09-25", [["2026-09-24", 6 * 60]])
    const c = await closedTask(r.id, "October", "2026-10-08", [["2026-10-07", 46 * 60]])
    const oct = await proposal(r.key, "2026-10", [lineOf("October", [c]), lineOf("New", [b])])
    const made = await create(oct)
    // September keeps 40 - 30 - 6 = 4 h to roll; October used 46 of 40 + 4: 2 h above.
    expect((await draftLinesOf(made.documentId)).map((l) => [late(l[0]), l[1], l[2]])).toEqual([
      [false, 1, 450000],
      [false, 2, 12000],
    ])
  }, 120_000)

  it("a late line set to 0 or left off is not offered again, and an undone card gives it back", async () => {
    const r = await september(47)
    const b = await closedTask(r.id, "New", "2026-09-25", [["2026-09-24", 480]])
    const oct = await proposal(r.key, "2026-10", [])
    const line = oct.lines.find((l: any) => l.workMonth)
    expect(line.taskIds).toEqual([b])
    const made = await create(oct)
    expect((await draftLinesOf(made.documentId)).length).toBe(2)
    const undone = await run(reconcileUndo, { reconciliationId: oct.reconciliationId })
    expect(undone.undone).toBe(true)
    const zeroed = await run(reconcileLineUpdate, {
      reconciliationId: oct.reconciliationId,
      revision: oct.revision,
      lineId: line.lineId,
      bill: 0,
    })
    expect(zeroed.error).toBeUndefined()
    const again = await create(zeroed)
    expect(again.error).toBeUndefined()
    expect((await draftLinesOf(again.documentId)).length).toBe(1)
    await approveIssue(again.documentId)
    const nov = await run(reconcileFacts, { project: r.key, month: "2026-11" })
    expect(nov.unbilledEarlier).toEqual([])
  }, 120_000)

  it("a month undone while the next card holds its later hours cannot bill them again", async () => {
    const r = await retainerProject(["2026-09", "2026-10"])
    const a = await closedTask(r.id, "Upkeep", null, [["2026-09-03", 47 * 60]])
    const sep = await proposal(r.key, "2026-09", [lineOf("Upkeep", [a])])
    expect((await create(sep)).error).toBeUndefined()
    await draftedOn(sep, "2026-09-05")
    await seedTaskTime(seedContext({ orgId, now: new Date() }), actorOf(owner.userId, ["*"]), [
      { taskId: a, projectId: r.id, workDate: "2026-09-18", minutes: 600 },
    ] as never)
    const oct = await proposal(r.key, "2026-10", [])
    const made = await create(oct)
    expect((await draftLinesOf(made.documentId)).map((l) => l.slice(1))).toEqual([
      [1, 450000],
      [10, 12000],
    ])
    // September goes back and is asked again: what October's card holds of it is not on it.
    expect((await run(reconcileUndo, { reconciliationId: sep.reconciliationId })).undone).toBe(true)
    const again = await proposal(r.key, "2026-09", [lineOf("Upkeep", [a])])
    expect(again.lines[0].billMinutes).toBe(47 * 60)
    const whole = await create(again)
    expect(whole.error).toBeUndefined()
    // 47 h of 40, and the 10 h are October's: 17 h above in all, as if told on time.
    expect((await draftLinesOf(whole.documentId)).map((l) => l.slice(1))).toEqual([
      [1, 450000],
      [7, 12000],
    ])
    expect((await run(reconcileUndo, { reconciliationId: whole.reconciliationId })).undone).toBe(
      true,
    )
    // The later hours given back, the month bills them all.
    expect((await run(reconcileUndo, { reconciliationId: oct.reconciliationId })).undone).toBe(true)
    const all = await proposal(r.key, "2026-09", [lineOf("Upkeep", [a])])
    const last = await create(all)
    expect((await draftLinesOf(last.documentId)).map((l) => l.slice(1))).toEqual([
      [1, 450000],
      [17, 12000],
    ])
  }, 120_000)

  it("a month credited in full while a later card holds hours of it bills the rest, its included hours once", async () => {
    const r = await september(20)
    await closedTask(r.id, "New", "2026-09-25", [["2026-09-24", 15 * 60]])
    const oct = await proposal(r.key, "2026-10", [])
    expect((await create(oct)).error).toBeUndefined()
    // September's claims go as a full credit leaves them, and its invoice with them.
    await db.execute(drizzleSql`
      UPDATE app_projects.billing_claims SET state = 'credited'
       WHERE project_id = ${r.id}::uuid AND period_key = '2026-09' AND source_ref = ${r.a}`)
    await db.execute(drizzleSql`
      UPDATE app_projects.reconciliations SET state = 'credited'
       WHERE project_id = ${r.id}::uuid AND period_start = '2026-09-01'`)
    await db.execute(drizzleSql`
      UPDATE app_invoicing.documents SET status = 'cancelled'
       WHERE billing_project_id = ${r.id}::uuid AND external_ref = ${`retainer:${r.schedule}:2026-09`}`)
    await addTime(r.id, r.a, [["2026-09-19", 15 * 60]])
    const again = await proposal(r.key, "2026-09", [lineOf("Upkeep", [r.a])])
    expect(again.lines.map((l: any) => l.billMinutes)).toContain(35 * 60)
    const made = await create(again)
    expect(made.error).toBeUndefined()
    // 35 h now and 15 h on October's card: 50 of 40, so 10 above.
    expect((await draftLinesOf(made.documentId)).map((l) => l.slice(1))).toEqual([
      [1, 450000],
      [10, 12000],
    ])
  }, 120_000)

  it("two cards offering the same later hours bill them once", async () => {
    const r = await september(47)
    await closedTask(r.id, "New", "2026-09-25", [["2026-09-24", 480]])
    const oct = await proposal(r.key, "2026-10", [])
    const other = await run(
      reconcilePropose,
      { project: r.key, month: "2026-11", lines: [] },
      { userId: otherLead.userId },
    )
    expect(other.lines.some((l: any) => l.workMonth === "2026-09")).toBe(true)
    const made = await create(oct)
    expect(made.error).toBeUndefined()
    const second = await create(other, { userId: otherLead.userId })
    expect(second.error).toMatchObject({ code: "already_on" })
    expect((await docsOf(r.id)).length).toBe(2)
    // The month itself cannot take the hours back while the next card holds them.
    const claims = extractRows<{ k: string; state: string }>(
      await db.execute(drizzleSql`
        SELECT period_key AS k, state FROM app_projects.billing_claims
         WHERE project_id = ${r.id}::uuid AND state IN ('reserved', 'billed') ORDER BY period_key`),
    )
    expect(new Set(claims.map((c) => c.k))).toEqual(new Set(["2026-09"]))
  }, 120_000)
})
