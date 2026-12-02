// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Create invoice and Undo on a reconcile card, on the real database, with the invoicing app
// registered from source: the projects handler runs each step in its own short transaction (as
// the core host runs it) around invoicing's preview, draft and discard. No number is ever taken
// here; a person issues the draft.
//
// This file: time entered while a card waits or after it was claimed, and a four-month retainer. The world (org, people, companies, issuer, helpers) is
// __tests__/reconcile-world.ts; the cases are split over several files so no one file holds a unit
// shard for minutes.

import { describe, expect, it } from "bun:test"
import { sql as drizzleSql } from "drizzle-orm"
import {
  reconcileCreateInvoice,
  reconcileFacts,
  reconcileLineUpdate,
  reconcilePropose,
  reconcileUndo,
} from "~/apps/projects/handlers"
import { extractRows } from "~/db"
import { __privileged_db__ as db } from "~/db/connection"
import { withRlsContext } from "~/db/rls"
import {
  actorOf,
  addTime,
  approveIssue,
  call,
  claimsOf,
  closedTask,
  create,
  dailyProject,
  docsOf,
  draftedOn,
  draftLinesOf,
  FINANCE,
  lineOf,
  orgId,
  otherLead,
  owner,
  proposal,
  retainerProject,
  run,
  useReconcileWorld,
} from "./__tests__/reconcile-world"
import { reserveClaims } from "./claims"

useReconcileWorld()

describe("time entered while a card waits, or after it was claimed", () => {
  const perHour = (l: readonly [string, number, number]) => l.slice(1)

  it("a retainer card whose hours moved is refused with the card as it stands, and bills them all", async () => {
    const r = await retainerProject(["2026-10", "2026-11"])
    const t = await closedTask(r.id, "Upkeep", null, [["2026-10-12", 47 * 60]])
    const card = await proposal(r.key, "2026-10", [lineOf("Upkeep", [t])])
    await addTime(r.id, t, [
      ["2026-10-30", 600],
      ["2026-10-31", 120],
    ])
    const refused = await create(card)
    expect(refused.error).toMatchObject({ code: "card_changed" })
    expect(refused.error.message).toContain("47 h")
    expect(refused.error.message).toContain("59 h")
    expect(await docsOf(r.id)).toEqual([])
    expect(await claimsOf(card.reconciliationId)).toEqual([])
    const latest = refused.error.details.latest
    expect(latest.revision).toBe(card.revision + 1)
    expect(latest.lines[0]).toMatchObject({ billMinutes: 59 * 60, realMinutes: 59 * 60 })
    expect(latest.createInvoice).toBe("yes")
    // The card it was pressed on is gone; the one shown is made whole.
    expect((await create(card)).error).toMatchObject({ code: "card_changed" })
    const made = await create(latest)
    expect(made.error).toBeUndefined()
    expect((await draftLinesOf(made.documentId)).map(perHour)).toEqual([
      [1, 450000],
      [19, 12000],
    ])
    expect(
      (await run(reconcileFacts, { project: r.key, month: "2026-11" })).unbilledEarlier,
    ).toEqual([])
  }, 120_000)

  it("an edit of a line does not make a stale card billable, and a bill a person set stays", async () => {
    const r = await retainerProject(["2026-10"])
    const t = await closedTask(r.id, "Upkeep", null, [["2026-10-12", 47 * 60]])
    const u = await closedTask(r.id, "Extra", null, [["2026-10-13", 600]])
    const card = await proposal(r.key, "2026-10", [lineOf("Upkeep", [t]), lineOf("Extra", [u])])
    await addTime(r.id, t, [["2026-10-30", 600]])
    await addTime(r.id, u, [["2026-10-30", 60]])
    const edited = await run(reconcileLineUpdate, {
      reconciliationId: card.reconciliationId,
      revision: card.revision,
      lineId: card.lines[1].lineId,
      bill: "2 h",
    })
    expect(edited.error).toBeUndefined()
    const refused = await create(edited)
    expect(refused.error).toMatchObject({ code: "card_changed" })
    expect(
      refused.error.details.latest.lines.map((l: any) => [l.realMinutes, l.billMinutes]),
    ).toEqual([
      [57 * 60, 57 * 60],
      [660, 120],
    ])
    const made = await create(refused.error.details.latest)
    expect((await draftLinesOf(made.documentId)).map(perHour)).toEqual([
      [1, 450000],
      [19, 12000],
    ])
  }, 120_000)

  it("a late line whose hours moved is refused too, and what is entered after the draft goes on the next card", async () => {
    const r = await retainerProject(["2026-09", "2026-10", "2026-11"])
    const a = await closedTask(r.id, "Upkeep", null, [["2026-09-03", 40 * 60]])
    const sep = await proposal(r.key, "2026-09", [lineOf("Upkeep", [a])])
    expect((await create(sep)).error).toBeUndefined()
    await addTime(r.id, a, [["2026-09-04", 300]])
    const oct = await proposal(r.key, "2026-10", [])
    expect(oct.lines[0]).toMatchObject({ workMonth: "2026-09", billMinutes: 300 })
    await addTime(r.id, a, [["2026-09-18", 300]])
    const refused = await create(oct)
    expect(refused.error).toMatchObject({ code: "card_changed" })
    const made = await create(refused.error.details.latest)
    expect((await draftLinesOf(made.documentId)).map(perHour)).toEqual([
      [1, 450000],
      [10, 12000],
    ])
    // Dated the same day, entered after the draft: the next card's, once.
    await addTime(r.id, a, [["2026-09-05", 120]])
    const nov = await proposal(r.key, "2026-11", [])
    expect(nov.lines.map((l: any) => [l.workMonth, l.billMinutes])).toEqual([["2026-09", 120]])
    const novMade = await create(nov)
    expect((await draftLinesOf(novMade.documentId)).map(perHour)).toEqual([
      [1, 450000],
      [2, 12000],
    ])
    expect(
      (await run(reconcileFacts, { project: r.key, month: "2026-12" })).unbilledEarlier,
    ).toEqual([])
  }, 120_000)

  it("time entered for a day before the claim, or on the day of it, on a claimed task is billed on the next card", async () => {
    const r = await retainerProject(["2026-09", "2026-10"])
    const a = await closedTask(r.id, "Upkeep", null, [["2026-09-05", 40 * 60]])
    const sep = await proposal(r.key, "2026-09", [lineOf("Upkeep", [a])])
    expect((await create(sep)).error).toBeUndefined()
    await draftedOn(sep, "2026-09-05")
    await addTime(r.id, a, [["2026-09-04", 300]])
    await db.execute(drizzleSql`
      UPDATE app_projects.task_time SET minutes = minutes + 60
       WHERE task_id = ${a}::uuid AND work_date = '2026-09-05'`)
    const oct = await proposal(r.key, "2026-10", [])
    expect(oct.lines.map((l: any) => [l.workMonth, l.realMinutes])).toEqual([["2026-09", 360]])
  }, 120_000)

  it("an older claim, made before its minutes were kept, counts what is dated up to its day", async () => {
    const r = await retainerProject(["2026-09", "2026-10"])
    const a = await closedTask(r.id, "Upkeep", null, [["2026-09-03", 40 * 60]])
    const sep = await proposal(r.key, "2026-09", [lineOf("Upkeep", [a])])
    expect((await create(sep)).error).toBeUndefined()
    await draftedOn(sep, "2026-09-05")
    await db.execute(drizzleSql`
      UPDATE app_projects.billing_claims SET counted_minutes = NULL
       WHERE reconciliation_id = ${sep.reconciliationId}::uuid`)
    await addTime(r.id, a, [
      ["2026-09-05", 60],
      ["2026-09-06", 300],
    ])
    const oct = await proposal(r.key, "2026-10", [])
    expect(oct.lines.map((l: any) => [l.workMonth, l.realMinutes])).toEqual([["2026-09", 300]])
    expect((await create(oct)).error).toBeUndefined()
    await addTime(r.id, a, [["2026-09-07", 60]])
    const nov = await run(reconcileFacts, { project: r.key, month: "2026-11" })
    expect(nov.unbilledEarlier.map((t: any) => t.realMinutes)).toEqual([60])
    // Two older claims of one task: the later one says the day.
    await db.execute(drizzleSql`
      UPDATE app_projects.billing_claims
         SET counted_minutes = NULL, created_at = '2026-10-15 09:00+00'::timestamptz
       WHERE reconciliation_id = ${oct.reconciliationId}::uuid AND state = 'reserved'`)
    const both = await run(reconcileFacts, { project: r.key, month: "2026-11" })
    expect(both.unbilledEarlier).toEqual([])
  }, 120_000)

  it("a line left off counts the hours it left off, and no later ones", async () => {
    const r = await retainerProject(["2026-09", "2026-10", "2026-11"])
    const a = await closedTask(r.id, "Upkeep", null, [["2026-09-03", 600]])
    const sep = await proposal(r.key, "2026-09", [lineOf("Upkeep", [a])])
    const zeroed = await run(reconcileLineUpdate, {
      reconciliationId: sep.reconciliationId,
      revision: sep.revision,
      lineId: sep.lines[0].lineId,
      bill: 0,
    })
    // Hours entered before Create on a line set to 0 are shown first too.
    await addTime(r.id, a, [["2026-09-04", 60]])
    const refused = await create(zeroed)
    expect(refused.error).toMatchObject({ code: "card_changed" })
    expect((await create(refused.error.details.latest)).error).toBeUndefined()
    expect(
      (await run(reconcileFacts, { project: r.key, month: "2026-10" })).unbilledEarlier,
    ).toEqual([])
    await addTime(r.id, a, [["2026-09-20", 180]])
    const oct = await proposal(r.key, "2026-10", [])
    expect(oct.lines.map((l: any) => [l.workMonth, l.billMinutes])).toEqual([["2026-09", 180]])
    expect((await create(oct)).error).toBeUndefined()
    // Named by a line, what was left off is billed after all, and is left off no more.
    const nov = await proposal(r.key, "2026-11", [lineOf("Upkeep, after all", [a])])
    expect(nov.lines.map((l: any) => [l.workMonth, l.billMinutes])).toEqual([["2026-09", 660]])
    expect((await create(nov)).error).toBeUndefined()
    expect(
      (await run(reconcileFacts, { project: r.key, month: "2026-12" })).unbilledEarlier,
    ).toEqual([])
    const back = await proposal(r.key, "2026-12", [lineOf("Again", [a])])
    expect(back.lines.filter((l: any) => l.workMonth)).toEqual([])
  }, 120_000)

  it("a card proposed again after a try that stopped before its draft is reserved as it stands", async () => {
    const r = await retainerProject(["2026-10", "2026-11"])
    const t = await closedTask(r.id, "Upkeep", null, [["2026-10-12", 41 * 60]])
    const card = await proposal(r.key, "2026-10", [lineOf("Upkeep", [t])])
    const stopped = await run(
      reconcileCreateInvoice,
      {
        reconciliationId: card.reconciliationId,
        revision: card.revision,
      },
      {
        patch: {
          executeTool: async (tool: string) => {
            if (tool === "invoicing:retainer_draft_from_reconcile") throw new Error("gone")
            return JSON.stringify({
              status: "completed",
              result: { ready: true, missing: [], excl: 1, vat: 0, incl: 1, currency: "EUR" },
            })
          },
          projects_reconcileCreate: undefined,
        },
      },
    ).catch((e) => ({ error: String(e) }))
    expect(stopped.error).toBeTruthy()
    // Its claims as that try left them.
    await withRlsContext(actorOf(owner.userId, FINANCE), (tx) =>
      reserveClaims(tx as never, {
        orgId,
        reconciliationId: card.reconciliationId,
        documentRef: `retainer:${r.schedule}:2026-10`,
      }),
    )
    const u = await closedTask(r.id, "More", null, [["2026-10-13", 300]])
    await addTime(r.id, t, [["2026-10-30", 60]])
    const again = await proposal(r.key, "2026-10", [lineOf("Upkeep", [t]), lineOf("More", [u])])
    const made = await create(again)
    expect(made.error).toBeUndefined()
    expect((await draftLinesOf(made.documentId)).map(perHour)).toEqual([
      [1, 450000],
      [7, 12000],
    ])
    expect(await claimsOf(card.reconciliationId)).toEqual(["released", "reserved", "reserved"])
    expect(
      (await run(reconcileFacts, { project: r.key, month: "2026-11" })).unbilledEarlier,
    ).toEqual([])
  }, 120_000)

  it("a later line of a card proposed again after a try that stopped is reserved as it stands", async () => {
    const r = await retainerProject(["2026-09", "2026-10", "2026-11"])
    const a = await closedTask(r.id, "Upkeep", null, [["2026-09-03", 40 * 60]])
    const sep = await proposal(r.key, "2026-09", [lineOf("Upkeep", [a])])
    expect((await create(sep)).error).toBeUndefined()
    await addTime(r.id, a, [["2026-09-18", 120]])
    const oct = await proposal(r.key, "2026-10", [])
    await withRlsContext(actorOf(owner.userId, FINANCE), (tx) =>
      reserveClaims(tx as never, {
        orgId,
        reconciliationId: oct.reconciliationId,
        documentRef: `retainer:${r.schedule}:2026-10`,
      }),
    )
    // Pressed again at once, its own claims are its own.
    const again = await create(oct)
    expect(again.error).toBeUndefined()
    expect((await draftLinesOf(again.documentId)).map(perHour)).toEqual([
      [1, 450000],
      [2, 12000],
    ])
    expect((await run(reconcileUndo, { reconciliationId: oct.reconciliationId })).undone).toBe(true)
    await withRlsContext(actorOf(owner.userId, FINANCE), (tx) =>
      reserveClaims(tx as never, {
        orgId,
        reconciliationId: oct.reconciliationId,
        documentRef: `retainer:${r.schedule}:2026-10`,
      }),
    )
    const b = await closedTask(r.id, "More", null, [["2026-09-19", 60]])
    const second = await proposal(r.key, "2026-10", [
      lineOf("Upkeep, late", [a]),
      lineOf("More, late", [b]),
    ])
    expect(second.error).toBeUndefined()
    expect(second.lines.map((l: any) => [l.workMonth, l.billMinutes])).toEqual([
      ["2026-09", 120],
      ["2026-09", 60],
    ])
    const made = await create(second)
    expect(made.error).toBeUndefined()
    expect((await draftLinesOf(made.documentId)).map(perHour)).toEqual([
      [1, 450000],
      [3, 12000],
    ])
  }, 120_000)

  it("two reservations of the same later hours at once, many times over: one card holds them", async () => {
    const r = await retainerProject(["2026-09", "2026-10", "2026-11"])
    const a = await closedTask(r.id, "Upkeep", null, [["2026-09-03", 41 * 60]])
    const sep = await proposal(r.key, "2026-09", [lineOf("Upkeep", [a])])
    expect((await create(sep)).error).toBeUndefined()
    await addTime(r.id, a, [["2026-09-18", 600]])
    const oct = await proposal(r.key, "2026-10", [])
    const nov = await run(
      reconcilePropose,
      { project: r.key, month: "2026-11", lines: [] },
      { userId: otherLead.userId },
    )
    const reserve = (card: Record<string, any>, userId: string, month: string) =>
      withRlsContext(actorOf(userId, FINANCE), (tx) =>
        reserveClaims(tx as never, {
          orgId,
          reconciliationId: card.reconciliationId,
          documentRef: `retainer:${r.schedule}:${month}`,
          revision: card.revision,
        }),
      ).then(
        () => "reserved",
        (e) => (e as { code?: string }).code ?? String(e),
      )
    for (let i = 0; i < 40; i++) {
      const out = await Promise.all([
        reserve(oct, owner.userId, "2026-10"),
        reserve(nov, otherLead.userId, "2026-11"),
      ])
      const held = extractRows<{ n: number; m: number }>(
        await db.execute(drizzleSql`
          SELECT count(*)::int AS n, coalesce(sum(counted_minutes), 0)::int AS m
            FROM app_projects.billing_claims
           WHERE project_id = ${r.id}::uuid AND state = 'reserved'
             AND starts_with(period_key, '2026-09') AND reconciliation_id <> ${sep.reconciliationId}::uuid`),
      )[0]
      expect([...out].sort(), `round ${i}`).toEqual(["already_on", "reserved"])
      expect(held, `round ${i}`).toEqual({ n: 1, m: 600 })
      await db.execute(drizzleSql`
        UPDATE app_projects.billing_claims SET state = 'released'
         WHERE project_id = ${r.id}::uuid AND reconciliation_id <> ${sep.reconciliationId}::uuid`)
      await db.execute(drizzleSql`
        UPDATE app_projects.reconciliations SET document_ref = NULL
         WHERE project_id = ${r.id}::uuid AND state = 'proposed'`)
    }
  }, 180_000)

  it("two people pressing Create at once on cards offering the same later hours bill them once", async () => {
    for (let i = 0; i < 5; i++) {
      const r = await retainerProject(["2026-09", "2026-10", "2026-11"])
      const a = await closedTask(r.id, "Upkeep", null, [["2026-09-03", 41 * 60]])
      const sep = await proposal(r.key, "2026-09", [lineOf("Upkeep", [a])])
      expect((await create(sep)).error).toBeUndefined()
      await addTime(r.id, a, [["2026-09-18", 600]])
      const oct = await proposal(r.key, "2026-10", [])
      const nov = await run(
        reconcilePropose,
        { project: r.key, month: "2026-11", lines: [] },
        { userId: otherLead.userId },
      )
      const out = await Promise.all([create(oct), create(nov, { userId: otherLead.userId })])
      expect(out.filter((o) => o.error?.code === "already_on")).toHaveLength(1)
      const lines = (
        await Promise.all(out.filter((o) => !o.error).map((o) => draftLinesOf(o.documentId)))
      ).flat()
      expect(lines.map(perHour)).toEqual([
        [1, 450000],
        [10, 12000],
      ])
    }
  }, 180_000)

  it("by the hour with no plan, a card whose time moved is refused, and time entered after it is billed once on the next", async () => {
    const p = await dailyProject()
    await call("projects_timePlanSet", { projectId: p.id, basis: "hourly" })
    const a = await closedTask(p.id, "Support", "2026-09-10", [["2026-09-09", 120]])
    const sep = await proposal(p.key, "2026-09", [lineOf("Support", [a])])
    expect(sep.lines[0].billMinutes).toBe(120)
    await addTime(p.id, a, [["2026-09-10", 60]])
    const refused = await create(sep)
    expect(refused.error).toMatchObject({ code: "card_changed" })
    const made = await create(refused.error.details.latest)
    expect((await draftLinesOf(made.documentId)).map(perHour)).toEqual([[3, 93000]])
    await approveIssue(made.documentId)
    // Time of a billed task, entered after its invoice, for a day before it and one after.
    await addTime(p.id, a, [
      ["2026-09-08", 30],
      ["2026-10-02", 60],
    ])
    const facts = await run(reconcileFacts, { project: p.key, month: "2026-10" })
    expect(facts.unbilledEarlier.map((t: any) => [t.id, t.realMinutes])).toEqual([[a, 90]])
    // Closed again in October, it is still billed only for what is new.
    await db.execute(
      drizzleSql`UPDATE app_projects.tasks SET completed_at = '2026-10-02 10:00+00'::timestamptz WHERE id = ${a}::uuid`,
    )
    const oct = await proposal(p.key, "2026-10", [])
    expect(oct.lines.map((l: any) => [l.name, l.billMinutes])).toEqual([
      ["Time entered after its invoice", 90],
    ])
    const octMade = await create(oct)
    expect(octMade.error).toBeUndefined()
    expect((await draftLinesOf(octMade.documentId)).map(perHour)).toEqual([[1.5, 93000]])
    expect(
      (await run(reconcileFacts, { project: p.key, month: "2026-11" })).unbilledEarlier,
    ).toEqual([])
    // A task billed by its plan is not: its time moves the margin.
    const planned = await closedTask(p.id, "Planned", "2026-11-05", [["2026-11-04", 60]], "2 h")
    const nov = await proposal(p.key, "2026-11", [lineOf("Planned", [planned])])
    expect((await create(nov)).error).toBeUndefined()
    await addTime(p.id, planned, [["2026-11-06", 600]])
    expect(
      (await run(reconcileFacts, { project: p.key, month: "2026-12" })).unbilledEarlier,
    ).toEqual([])
  }, 120_000)
})

describe("a retainer over four months, time told in any order", () => {
  it("counts every minute of every invoiced month once, and bills each month's overage once", async () => {
    // Each seed is a project of its own, so the four run side by side.
    const one = async (seed: number): Promise<number> => {
      let x = seed
      const rand = (n: number) => {
        x = (x * 1664525 + 1013904223) >>> 0
        return x % n
      }
      const months = ["2026-07", "2026-08", "2026-09", "2026-10"]
      const r = await retainerProject([...months, "2026-11"])
      const tasks = [
        await closedTask(r.id, "One", null, []),
        await closedTask(r.id, "Two", null, []),
        await closedTask(r.id, "Three", null, []),
      ]
      const used = new Set<string>()
      /** Some hours on a task on a free day of a month up to `upTo`. */
      const enter = async (upTo: number) => {
        const task = tasks[rand(tasks.length)] as string
        const day = `${months[rand(upTo + 1)]}-${String(1 + rand(28)).padStart(2, "0")}`
        if (used.has(`${task} ${day}`)) return
        used.add(`${task} ${day}`)
        await addTime(r.id, task, [[day, 60 * (4 + rand(9))]])
      }
      for (const [i, month] of [...months, "2026-11"].entries()) {
        const upTo = Math.min(i, months.length - 1)
        for (let n = rand(6) + 2; n > 0; n--) await enter(upTo)
        let card = await proposal(r.key, month, [])
        // Time entered while the card waits, on some months.
        if (month !== "2026-11") for (let n = rand(3); n > 0; n--) await enter(upTo)
        let made = await create(card)
        for (let tries = 0; made.error?.code === "card_changed" && tries < 3; tries++) {
          card = made.error.details.latest
          made = await create(card)
        }
        expect(made.error, `seed ${seed}, ${month}`).toBeUndefined()
        if (rand(3) === 0) {
          // Undone and made again: the same minutes, once.
          const undone = await run(reconcileUndo, { reconciliationId: card.reconciliationId })
          expect(undone.undone).toBe(true)
          card = await proposal(r.key, month, [])
          made = await create(card)
          expect(made.error, `seed ${seed}, ${month} again`).toBeUndefined()
        }
      }
      const entered = extractRows<{ month: string; task: string; m: number }>(
        await db.execute(drizzleSql`
          SELECT to_char(work_date, 'YYYY-MM') AS month, task_id::text AS task, sum(minutes)::int AS m
            FROM app_projects.task_time WHERE project_id = ${r.id}::uuid
           GROUP BY 1, 2 ORDER BY 1, 2`),
      )
      const counted = extractRows<{ month: string; task: string; m: number }>(
        await db.execute(drizzleSql`
          SELECT split_part(period_key, '+', 1) AS month, source_ref AS task,
                 sum(counted_minutes)::int AS m
            FROM app_projects.billing_claims
           WHERE project_id = ${r.id}::uuid AND state IN ('reserved', 'billed')
           GROUP BY 1, 2 ORDER BY 1, 2`),
      )
      expect(counted, `seed ${seed}`).toEqual(entered)
      const lines = extractRows<{ q: string }>(
        await db.execute(drizzleSql`
          SELECT sum(l.quantity)::text AS q FROM app_invoicing.document_lines l
            JOIN app_invoicing.documents d ON d.id = l.document_id
           WHERE d.billing_project_id = ${r.id}::uuid AND l.unit_price_minor = 12000`),
      )
      const owed = months
        .map((m) => entered.filter((e) => e.month === m).reduce((a, e) => a + e.m, 0))
        .reduce((a, m) => a + Math.max(0, m - 2400), 0)
      expect(Math.round(Number(lines[0]?.q ?? 0) * 60), `seed ${seed}`).toBe(owed)
      return owed
    }
    const above = (await Promise.all([3, 11, 29, 47].map(one))).reduce((a, n) => a + n, 0)
    expect(above).toBeGreaterThan(0)
  }, 300_000)
})
