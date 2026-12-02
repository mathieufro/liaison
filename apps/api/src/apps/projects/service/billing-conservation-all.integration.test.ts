// SPDX-License-Identifier: FSL-1.1-ALv2
//
// No minute lost, none billed twice. Random projects on the real database: task trees, planned and
// not, closed and reopened, moved under each other; time added late, moved between tasks, reduced
// and deleted; lines billed, set to 0, raised, left out; two cards; credits; billing changed between
// hourly, daily, a retainer and a fixed price. After every step, for the project:
//
//   entered = counted by a live claim + left off + inside a fee or a price + still offered
//
// read from the tables with the rules written again here, never with the code under test. A line
// billed by its time claims exactly the minutes it shows, and all the lines together never bill more
// minutes than were ever entered.
//
// Seeds are fixed. A longer run: LIAISON_CONSERVATION_SEEDS=200 (per profile), and
// LIAISON_CONSERVATION_FROM=1000 to start elsewhere, LIAISON_CONSERVATION_PROFILE=trees for one.
// This file: the `all` profile, then one case per rule.
//
// The world, its profiles and the conservation check are __tests__/conservation-world.ts; the
// profiles are split over two files so no one file holds a unit shard for minutes.

import { describe, expect, it } from "bun:test"
import { sql as drizzleSql } from "drizzle-orm"
import { __privileged_db__ as db } from "~/db/connection"
import { insertAppRow } from "~/seed/factories/app-tables"
import {
  a,
  as,
  type Basis,
  b,
  type Card,
  FROM,
  monthAt,
  ONLY,
  orgId,
  PROFILES,
  type Profile,
  rows,
  SEEDS,
  type Task,
  useConservationWorld,
  World,
} from "./__tests__/conservation-world"
import { CardMinutesMoved, refreshCardMinutes, reserveClaims } from "./claims"
import { reconcileFacts, reconcileLineUpdate } from "./reconcile"

useConservationWorld()

describe("every minute of a project is counted once, or still offered", () => {
  // The profile that turns on every family of trouble; the others run in billing-conservation.
  for (const p of PROFILES.filter((p) => p.name === "all")) {
    if (ONLY && ONLY !== p.name) continue
    const seeds = SEEDS > 0 ? Array.from({ length: SEEDS }, (_, i) => FROM + i) : p.seeds
    for (const seed of seeds) {
      it(`${p.name}, seed ${seed}`, async () => {
        await new World(p, seed).run()
        expect(true).toBe(true)
      }, 120_000)
    }
  }
})

// ── One case per rule ───────────────────────────────────────────────────────

const PLAIN: Profile = { name: "case", seeds: [], months: 0, steps: 0, bases: ["hourly"] }

async function world(basis: Basis, startMonth = 8): Promise<World> {
  const w = new World({ ...PLAIN, bases: [basis] }, 1)
  w.month = startMonth
  await w.start()
  return w
}

const SEP = 8
const OCT = 9
const NOV = 10

interface Line {
  name: string
  taskIds: string[]
}
const line = (name: string, ...tasks: Task[]): Line => ({ name, taskIds: tasks.map((t) => t.id) })

const proposed = (w: World, i: number, lines: Line[] = [], excluded: Task[] = [], by = a) =>
  w.propose(
    by,
    i,
    lines.map((l) => ({ ...l, proofs: [] })),
    excluded.map((t) => ({ taskId: t.id, reason: "client_own" })),
  )

/** A card made as it is, refused if anything on it moved. */
async function made(w: World, i: number, lines: Line[] = [], by = a): Promise<Card> {
  const card = await proposed(w, i, lines, [], by)
  await reserved(w, card, i, by)
  return card
}

async function reserved(w: World, card: Card, i: number, by = a) {
  const id = card.reconciliationId as string
  const head = (
    await rows<{ revision: number }>(
      drizzleSql`SELECT revision FROM app_projects.reconciliations WHERE id = ${id}::uuid`,
    )
  )[0]
  await as(by, (tx) =>
    reserveClaims(tx as never, {
      orgId,
      reconciliationId: id,
      documentRef: w.basis === "retainer" ? `retainer:s:${monthAt(i)}` : `reconcile:${id}`,
      revision: Number(head?.revision),
    }),
  )
  await db.execute(drizzleSql`
    UPDATE app_projects.reconciliations SET state = 'drafted', drafted_at = now(), drafted_by = ${by}::uuid
     WHERE id = ${id}::uuid`)
}

async function bill(card: Card, name: string, quantity: string | number): Promise<Card> {
  const l = (card.lines as Card[]).find((k) => k.name === name) as Card
  return (await as(a, (tx) =>
    reconcileLineUpdate({
      tx: tx as never,
      orgId,
      userId: a,
      scopes: ["*"],
      input: {
        reconciliationId: card.reconciliationId,
        revision: card.revision,
        lineId: l.lineId,
        bill: quantity,
      },
    }),
  )) as Card
}

/** What a card's lines say: the name, the minutes shown and billed. */
const said = (card: Card) =>
  (card.lines as Card[]).map((l) => [l.name, l.realMinutes, l.billMinutes])

const offered = async (w: World, i: number) => said((await w.dry(i)).card)

const LATER = "Time entered after its invoice"
const LEFT = "Time entered since a card left its task off"

describe("time entered after a line that billed nothing", () => {
  for (const basis of ["hourly", "daily"] as const) {
    it(`by the ${basis === "hourly" ? "hour" : "day"}, a task closed before its time was entered is offered once it is`, async () => {
      const w = await world(basis)
      const x = await w.task({ closed: "2026-09-10" })
      await w.enter(x, "2026-09-09", 120)
      const late = await w.task({ closed: "2026-09-28" })
      const card = await made(w, SEP, [line("Logged", x), line("Not yet logged", late)])
      expect(said(card)).toEqual([
        ["Logged", 120, 120],
        ["Not yet logged", 0, 0],
      ])
      await w.enter(late, "2026-09-28", 300)
      expect(await offered(w, OCT)).toEqual([[LEFT, 300, 300]])
      await made(w, OCT)
      expect(await offered(w, NOV)).toEqual([])
    })
  }

  it("is offered without what the person left off, which a line that names the task brings back", async () => {
    const w = await world("hourly")
    const x = await w.task({ closed: "2026-09-10" })
    await w.enter(x, "2026-09-09", 60)
    const goodwill = await w.task({ closed: "2026-09-12" })
    await w.enter(goodwill, "2026-09-11", 120)
    const card = await proposed(w, SEP, [line("Logged", x), line("Goodwill", goodwill)])
    await reserved(w, await bill(card, "Goodwill", 0), SEP)
    expect(await offered(w, OCT)).toEqual([])
    await w.enter(goodwill, "2026-09-20", 60)
    expect(await offered(w, OCT)).toEqual([[LEFT, 60, 60]])
    const named = await proposed(w, OCT, [line("All of it", goodwill)])
    expect(said(named)).toEqual([["All of it", 180, 180]])
    await reserved(w, named, OCT)
    expect(await offered(w, NOV)).toEqual([])
    // Entered since, it is after an invoice now.
    await w.enter(goodwill, "2026-10-20", 30)
    expect(await offered(w, NOV)).toEqual([[LATER, 30, 30]])
  })

  it("in a period with a plan, the task is listed at 0 and its later time is offered", async () => {
    const w = await world("hourly")
    const plan = await w.task({ closed: "2026-09-10", plan: 120 })
    const extra = await w.task({ closed: "2026-09-12" })
    await w.enter(extra, "2026-09-12", 90)
    const card = await made(w, SEP, [line("Planned", plan)])
    expect(said(card)).toEqual([
      ["Planned", 0, 120],
      ["Other closed tasks", 90, 0],
    ])
    await w.enter(extra, "2026-09-13", 300)
    expect(await offered(w, OCT)).toEqual([[LEFT, 300, 300]])
  })
})

describe("a parent and its subtask, not planned", () => {
  it("on two lines of one card, each minute is on one line", async () => {
    const w = await world("hourly")
    const p = await w.task({ closed: "2026-09-10" })
    const c = await w.task({ closed: "2026-09-11", parent: p.id })
    await w.enter(p, "2026-09-09", 120)
    await w.enter(c, "2026-09-11", 180)
    const card = await made(w, SEP, [line("Parent", p), line("Part", c)])
    expect(said(card)).toEqual([
      ["Parent", 120, 120],
      ["Part", 180, 180],
    ])
    // Named alone, the parent's line counts the subtask, which is at 0 among the others.
    const w2 = await world("hourly")
    const p2 = await w2.task({ closed: "2026-09-10" })
    const c2 = await w2.task({ closed: "2026-09-11", parent: p2.id })
    await w2.enter(p2, "2026-09-09", 120)
    await w2.enter(c2, "2026-09-11", 180)
    const alone = await made(w2, SEP, [line("Whole", p2)])
    expect(said(alone)).toEqual([
      ["Whole", 300, 300],
      ["Other closed tasks", 0, 0],
    ])
    expect(await offered(w2, OCT)).toEqual([])
  })

  it("the subtask billed first, the parent bills its own time alone", async () => {
    const w = await world("hourly")
    const p = await w.task({})
    const c = await w.task({ closed: "2026-09-11", parent: p.id })
    await w.enter(p, "2026-09-09", 120)
    await w.enter(c, "2026-09-11", 180)
    expect(said(await made(w, SEP, [line("Part", c)]))).toEqual([["Part", 180, 180]])
    await w.close(p, "2026-10-05")
    expect(said(await made(w, OCT, [line("Whole", p)]))).toEqual([["Whole", 120, 120]])
    expect(await offered(w, NOV)).toEqual([])
  })

  it("the parent billed first with its open subtask, the subtask bills what is new, once, wherever it is moved", async () => {
    const w = await world("hourly")
    const p = await w.task({ closed: "2026-09-10" })
    const c = await w.task({ parent: p.id })
    await w.enter(p, "2026-09-09", 60)
    await w.enter(c, "2026-09-09", 180)
    expect(said(await made(w, SEP, [line("Whole", p)]))).toEqual([["Whole", 240, 240]])
    await w.enter(c, "2026-10-02", 60)
    await w.close(c, "2026-10-03")
    expect(await offered(w, OCT)).toEqual([[LATER, 60, 60]])
    // Named by the agent, it is the same line.
    const named = await made(w, OCT, [line("The part", c)])
    expect(said(named)).toEqual([["The part", 60, 60]])
    await w.enter(c, "2026-11-02", 30)
    await db.execute(
      drizzleSql`UPDATE app_projects.tasks SET parent_task_id = NULL WHERE id = ${c.id}::uuid`,
    )
    expect(await offered(w, NOV)).toEqual([[LATER, 30, 30]])
  })

  it("a subtask of a plan billed by its time first comes off the parent's plan, and the line says it", async () => {
    const w = await world("daily")
    const p = await w.task({ plan: null })
    const c = await w.task({ closed: "2026-09-11", parent: p.id })
    await w.enter(c, "2026-09-11", 420)
    expect(said(await made(w, SEP, [line("Part", c)]))).toEqual([["Part", 420, 420]])
    await w.plan(p, 840)
    await w.close(p, "2026-10-05")
    const card = await made(w, OCT, [line("Whole", p)])
    expect(said(card)).toEqual([["Whole", 0, 420]])
    expect(card.lines[0].why).toContain("1 d of its plan is on another line or an earlier invoice")
    // Work under it since is inside that price: listed at 0, and it says so.
    const more = await w.task({ closed: "2026-11-05", parent: p.id })
    await w.enter(more, "2026-11-04", 60)
    const nov = await proposed(w, NOV, [line("More", more)])
    expect(said(nov)).toEqual([["More", 60, 0]])
    expect(nov.lines[0].why).toContain("is part of work billed at its plan")
  })

  it("a planned subtask on a line of its own comes off the line of its parent", async () => {
    const w = await world("hourly")
    const p = await w.task({ closed: "2026-09-10", plan: 600 })
    const c = await w.task({ closed: "2026-09-11", parent: p.id, plan: 240 })
    const card = await made(w, SEP, [line("Whole", p), line("Part", c)])
    expect(said(card)).toEqual([
      ["Whole", 0, 360],
      ["Part", 0, 240],
    ])
  })
})

describe("what a credited card left off", () => {
  it("stops counting with it, on a retainer and by the hour", async () => {
    const w = await world("retainer")
    const x = await w.task({})
    const y = await w.task({})
    await w.enter(x, "2026-09-03", 45 * 60)
    await w.enter(y, "2026-09-04", 300)
    const card = await proposed(w, SEP, [line("One", x), line("Two", y)])
    await reserved(w, await bill(card, "Two", 0), SEP)
    await w.credit(card.reconciliationId)
    const again = await made(w, SEP, [line("One", x), line("Two", y)])
    expect(said(again)[1]).toEqual(["Two", 300, 300])
    await w.enter(y, "2026-09-20", 240)
    expect((await offered(w, OCT)).map((l) => l.slice(1))).toEqual([[240, 240]])

    const h = await world("hourly")
    const p = await h.task({ closed: "2026-09-03" })
    const q = await h.task({ closed: "2026-09-04" })
    await h.enter(p, "2026-09-03", 60)
    await h.enter(q, "2026-09-04", 300)
    const first = await proposed(h, SEP, [line("One", p), line("Two", q)])
    await reserved(h, await bill(first, "Two", 0), SEP)
    await h.credit(first.reconciliationId)
    const second = await made(h, SEP, [line("One", p), line("Two", q)])
    expect(said(second)[1]).toEqual(["Two", 300, 300])
    await h.enter(q, "2026-09-20", 240)
    expect(await offered(h, OCT)).toEqual([[LATER, 240, 240]])
  })
})

describe("time taken off a billed task", () => {
  it("on a retainer, hours moved to another task of the month bill nothing more; the line says so, and a person may bill them", async () => {
    const w = await world("retainer")
    const x = await w.task({})
    const y = await w.task({})
    await w.enter(x, "2026-09-03", 47 * 60)
    await w.enter(x, "2026-09-05", 4 * 60)
    await made(w, SEP, [line("One", x)])
    await db.execute(drizzleSql`
      UPDATE app_projects.task_time SET task_id = ${y.id}::uuid
       WHERE task_id = ${x.id}::uuid AND work_date = '2026-09-05'`)
    const card = await proposed(w, OCT)
    expect(said(card).map((l) => l.slice(1))).toEqual([[240, 0]])
    expect(card.lines[0].why).toContain("4 h was taken off billed work since")
    // Raised by the person, it bills.
    expect(said(await bill(card, card.lines[0].name, 4)).map((l) => l.slice(1))).toEqual([
      [240, 240],
    ])
    await reserved(w, await proposed(w, OCT), OCT)
    // Off once: what is new afterwards bills.
    await w.enter(y, "2026-09-20", 60)
    expect((await offered(w, NOV)).map((l) => l.slice(1))).toEqual([[60, 60]])
  })

  it("undone, the hours are offered at nothing again", async () => {
    const w = await world("retainer")
    const x = await w.task({})
    const y = await w.task({})
    await w.enter(x, "2026-09-03", 300)
    await made(w, SEP, [line("One", x)])
    await db.execute(drizzleSql`
      UPDATE app_projects.task_time SET minutes = 180 WHERE task_id = ${x.id}::uuid`)
    await w.enter(y, "2026-09-04", 180)
    const card = await made(w, OCT)
    expect(said(card).map((l) => l.slice(1))).toEqual([[180, 60]])
    await db.execute(drizzleSql`
      UPDATE app_projects.billing_claims SET state = 'released'
       WHERE reconciliation_id = ${card.reconciliationId}::uuid`)
    await db.execute(drizzleSql`
      UPDATE app_projects.reconciliations SET state = 'proposed', document_ref = NULL, drafted_at = NULL
       WHERE id = ${card.reconciliationId}::uuid`)
    expect(said(await proposed(w, OCT)).map((l) => l.slice(1))).toEqual([[180, 60]])
  })

  it("by the hour, it comes off the project's next lines, its own new tasks' included, once", async () => {
    const w = await world("hourly")
    const x = await w.task({ closed: "2026-09-03" })
    const y = await w.task({ closed: "2026-09-04" })
    await w.enter(x, "2026-09-03", 300)
    await w.enter(y, "2026-09-04", 60)
    await made(w, SEP, [line("One", x), line("Two", y)])
    await db.execute(drizzleSql`
      UPDATE app_projects.task_time SET minutes = 240 WHERE task_id = ${x.id}::uuid`)
    await w.enter(y, "2026-09-05", 30)
    const z = await w.task({ closed: "2026-10-04" })
    await w.enter(z, "2026-10-03", 120)
    const card = await made(w, OCT, [line("New", z)])
    expect(said(card)).toEqual([
      ["New", 120, 60],
      [LATER, 30, 30],
    ])
    await w.enter(z, "2026-10-20", 60)
    expect(await offered(w, NOV)).toEqual([[LATER, 60, 60]])
  })

  it("a line a person billed below its time owes nothing back for what it never billed", async () => {
    const w = await world("hourly")
    const x = await w.task({ closed: "2026-09-03" })
    await w.enter(x, "2026-09-03", 300)
    const card = await proposed(w, SEP, [line("One", x)])
    await reserved(w, await bill(card, "One", 3), SEP)
    await db.execute(drizzleSql`
      UPDATE app_projects.task_time SET minutes = 180 WHERE task_id = ${x.id}::uuid`)
    const z = await w.task({ closed: "2026-10-04" })
    await w.enter(z, "2026-10-03", 60)
    expect(said(await proposed(w, OCT, [line("New", z)]))).toEqual([["New", 60, 60]])
  })

  it("changed while a card waits, the card is refused and brought up to date", async () => {
    const w = await world("hourly")
    const x = await w.task({ closed: "2026-09-03" })
    await w.enter(x, "2026-09-03", 300)
    await made(w, SEP, [line("One", x)])
    const z = await w.task({ closed: "2026-10-04" })
    await w.enter(z, "2026-10-03", 120)
    const card = await proposed(w, OCT, [line("New", z)])
    await db.execute(drizzleSql`
      UPDATE app_projects.task_time SET minutes = 240 WHERE task_id = ${x.id}::uuid`)
    const moved = await reserved(w, card, OCT).catch((e) => e)
    expect(moved).toBeInstanceOf(CardMinutesMoved)
    expect(moved.lines).toMatchObject([{ was: 120, now: 120, billWas: 120, bill: 60 }])
    await as(a, (tx) =>
      refreshCardMinutes(tx as never, {
        orgId,
        reconciliationId: card.reconciliationId,
        moved: moved.lines,
      }),
    )
    await reserved(w, card, OCT)
    const stored = await rows<{ bill: number }>(drizzleSql`
      SELECT bill_minutes AS bill FROM app_projects.reconciliation_lines
       WHERE reconciliation_id = ${card.reconciliationId}::uuid`)
    expect(stored).toEqual([{ bill: 60 }])
  })
})

describe("a plan worked inside a retainer's fee", () => {
  it("bills what the fee did not pay once billing is by the hour, not below 0, and says why", async () => {
    const w = await world("retainer")
    const whole = await w.task({ plan: 600 })
    const part = await w.task({ plan: 600 })
    await w.enter(whole, "2026-09-05", 700)
    await w.enter(part, "2026-09-06", 240)
    await made(w, SEP)
    w.month = OCT
    await w.setBasis("hourly")
    await w.close(whole, "2026-10-02")
    await w.close(part, "2026-10-02")
    const card = await proposed(w, OCT, [line("Whole", whole), line("Part", part)])
    expect(said(card)).toEqual([
      ["Whole", 0, 0],
      ["Part", 0, 360],
    ])
    expect(card.lines[0].why).toContain("10 h of its plan was worked inside the retainer's fee")
    expect(card.lines[1].why).toContain("4 h of its plan was worked inside the retainer's fee")
  })
})

describe("hours no card of a retainer bills", () => {
  it("of an open task, before the first retainer month, are said with what to do", async () => {
    const w = await world("hourly")
    const x = await w.task({})
    await w.enter(x, "2026-09-20", 360)
    w.month = OCT
    await w.setBasis("retainer")
    await w.enter(x, "2026-10-02", 60)
    await w.close(x, "2026-10-03")
    const { card, byHand } = await w.dry(OCT)
    expect(said(card).map((l) => l.slice(1))).toEqual([[60, 60]])
    expect(byHand).toContain('6 h were entered on "T0" for days outside the retainer')
    expect(byHand).toContain("bill it by hand")
    // Once on the card.
    const notes = JSON.stringify(card.cardNotes)
    expect(notes.split("6 h were entered")).toHaveLength(2)
  })

  it("are not said of days a retainer month holds, nor of what a card billed", async () => {
    const w = await world("hourly")
    const x = await w.task({ closed: "2026-08-10" })
    await w.enter(x, "2026-08-09", 120)
    await made(w, 7, [line("August", x)])
    w.month = SEP
    await w.setBasis("retainer")
    const y = await w.task({})
    await w.enter(y, "2026-09-09", 120)
    await made(w, SEP)
    expect((await w.dry(OCT)).byHand).toBeNull()
  })
})

describe("what the lines of later time say", () => {
  it("a task billed by its time and given a plan since still lists its later time", async () => {
    const w = await world("hourly")
    const x = await w.task({ closed: "2026-09-10" })
    await w.enter(x, "2026-09-09", 120)
    await made(w, SEP, [line("One", x)])
    await w.enter(x, "2026-09-20", 60)
    await w.plan(x, 600)
    expect(await offered(w, OCT)).toEqual([[LATER, 60, 60]])
    await made(w, OCT)
    expect(await offered(w, NOV)).toEqual([])
  })

  it("a late line whose hours were deleted is brought up to date, not said to be on the month's own invoice", async () => {
    const w = await world("retainer")
    const x = await w.task({})
    const y = await w.task({})
    await w.enter(x, "2026-09-03", 60)
    await made(w, SEP, [line("One", x)])
    await w.enter(x, "2026-09-20", 60)
    await w.enter(y, "2026-10-05", 60)
    const card = await proposed(w, OCT, [line("October", y)])
    await db.execute(
      drizzleSql`DELETE FROM app_projects.task_time WHERE work_date = '2026-09-20' AND task_id = ${x.id}::uuid`,
    )
    const moved = await reserved(w, card, OCT).catch((e) => e)
    expect(moved).toBeInstanceOf(CardMinutesMoved)
    expect(moved.lines).toMatchObject([{ was: 60, now: 0, bill: 0 }])
  })

  it("a task whose invoice was credited since is not said to have time entered after it", async () => {
    const w = await world("hourly")
    const x = await w.task({ closed: "2026-09-10" })
    await w.enter(x, "2026-09-09", 120)
    const sep = await made(w, SEP, [line("One", x)])
    await w.enter(x, "2026-09-20", 60)
    await made(w, OCT)
    await w.credit(sep.reconciliationId)
    expect(await offered(w, NOV)).toEqual([["Earlier work, its invoice credited since", 120, 120]])
  })
})

describe("minutes counted one way and a project billed another way since", () => {
  it("by the hour first, a month that becomes a retainer's does not count them again", async () => {
    const w = await world("hourly")
    const x = await w.task({ closed: "2026-09-10" })
    await w.enter(x, "2026-09-09", 120)
    await w.enter(x, "2026-10-02", 60)
    // September's card, made in October, counts the task whole.
    expect(said(await made(w, SEP, [line("One", x)]))).toEqual([["One", 180, 180]])
    w.month = OCT
    await w.setBasis("retainer")
    await w.enter(x, "2026-10-05", 30)
    expect((await offered(w, OCT)).map((l) => l.slice(1))).toEqual([[30, 30]])
    await made(w, OCT)
    expect(await offered(w, NOV)).toEqual([])
    // And what counted them owes nothing back.
    w.month = NOV
    await w.setBasis("hourly")
    const z = await w.task({ closed: "2026-11-04" })
    await w.enter(z, "2026-11-03", 60)
    expect(said(await proposed(w, NOV, [line("New", z)]))).toEqual([["New", 60, 60]])
  })

  it("a claim made before the month began counted none of it, whatever was taken off it since", async () => {
    const w = await world("hourly")
    const x = await w.task({ closed: "2026-09-10" })
    await w.enter(x, "2026-09-09", 120)
    const sep = await made(w, SEP, [line("One", x)])
    await db.execute(drizzleSql`
      UPDATE app_projects.billing_claims SET created_at = '2026-09-30 09:00+00'
       WHERE reconciliation_id = ${sep.reconciliationId}::uuid`)
    await db.execute(drizzleSql`DELETE FROM app_projects.task_time WHERE task_id = ${x.id}::uuid`)
    w.month = OCT
    await w.setBasis("retainer")
    await w.enter(x, "2026-10-05", 60)
    expect((await offered(w, OCT)).map((l) => l.slice(1))).toEqual([[60, 60]])
  })

  it("a later card's hours of a month whose own invoice was credited are not billed by the hour", async () => {
    const w = await world("retainer")
    const x = await w.task({ closed: "2026-09-10" })
    await w.enter(x, "2026-09-09", 120)
    const sep = await made(w, SEP, [line("One", x)])
    await w.enter(x, "2026-09-11", 60)
    await made(w, OCT)
    await w.credit(sep.reconciliationId)
    w.month = NOV
    await w.setBasis("hourly")
    await w.close(x, "2026-11-02")
    expect(said(await proposed(w, NOV, [line("One", x)]))).toEqual([["One", 120, 120]])
  })

  it("a task with a retainer month's hours, closed by the hour after its period's card, is on the next one", async () => {
    const w = await world("retainer")
    const x = await w.task({})
    const y = await w.task({})
    await w.enter(x, "2026-09-09", 120)
    await made(w, SEP)
    w.month = OCT
    await w.setBasis("hourly")
    await w.enter(y, "2026-10-02", 60)
    await w.close(y, "2026-10-03")
    await made(w, OCT, [line("October", y)])
    await w.enter(x, "2026-10-10", 90)
    await w.close(x, "2026-10-20")
    expect(await offered(w, NOV)).toEqual([
      ["Earlier work not in the plan, closed after its invoice", 90, 90],
    ])
    // Told too when no card covers the day it closed.
    await w.close(x, "2026-11-20")
    expect((await w.dry(NOV + 1)).told.has(x.id)).toBe(true)
  })

  it("hours of a retainer month that has a timebox and no card yet are its card's, not said as outside", async () => {
    const w = await world("retainer")
    const x = await w.task({})
    await w.enter(x, "2026-09-09", 120)
    await insertAppRow(db as never, "projects", "project_timeboxes", {
      id: crypto.randomUUID(),
      org_id: orgId,
      project_id: w.project,
      period_start: "2026-09-01",
      period_end: "2026-09-30",
      minutes: 2400,
      source: "retainer",
      source_ref: crypto.randomUUID(),
      created_by: a,
    })
    expect((await w.dry(OCT)).byHand).toBeNull()
  })

  it("the client's own work outside a retainer's months is not said", async () => {
    const w = await world("hourly")
    const x = await w.task({ closed: "2026-09-10" })
    const theirs = await w.task({ closed: "2026-09-11" })
    await w.enter(x, "2026-09-09", 60)
    await w.enter(theirs, "2026-09-11", 300)
    await reserved(w, await proposed(w, SEP, [line("One", x)], [theirs]), SEP)
    w.month = OCT
    await w.setBasis("retainer")
    expect((await w.dry(OCT)).byHand).toBeNull()
  })

  it("time outside the retainer's months on a task closed in one is said on an hourly card, or is on the line of the task above it", async () => {
    const w = await world("retainer")
    const p = await w.task({})
    const x = await w.task({ closed: "2026-09-10", parent: p.id })
    await w.enter(x, "2026-09-09", 60)
    await made(w, SEP)
    w.month = OCT
    await w.setBasis("hourly")
    await w.enter(x, "2026-10-02", 120)
    expect((await w.dry(OCT)).byHand).toContain('2 h were entered on "T1"')
    await w.close(p, "2026-10-20")
    const whole = await w.dry(OCT)
    expect(whole.byHand).toBeNull()
    await made(w, OCT, [line("Whole", p)])
    await w.enter(x, "2026-10-25", 30)
    const nov = await w.dry(NOV)
    expect(said(nov.card)).toEqual([[LATER, 30, 30]])
    expect(nov.byHand).toBeNull()
  })
})

describe("what a line above takes in", () => {
  it("is not the client's own work, nor what is under it", async () => {
    const w = await world("hourly")
    const p = await w.task({ closed: "2026-09-10" })
    const theirs = await w.task({ closed: "2026-09-11", parent: p.id })
    const under = await w.task({ parent: theirs.id })
    await w.enter(p, "2026-09-09", 60)
    await w.enter(theirs, "2026-09-11", 300)
    await w.enter(under, "2026-09-11", 120)
    const card = await proposed(w, SEP, [line("Whole", p)], [theirs])
    expect(said(card)).toEqual([["Whole", 60, 60]])
    await reserved(w, card, SEP)
    expect(await offered(w, OCT)).toEqual([])
  })

  it("is not work left off another card, unless the line names it; a planned task left off bills its plan again when named", async () => {
    const w = await world("hourly")
    const p = await w.task({})
    const c = await w.task({ closed: "2026-09-10", parent: p.id })
    const x = await w.task({ closed: "2026-09-10" })
    const plan = await w.task({ closed: "2026-09-12", plan: 240 })
    await w.enter(c, "2026-09-09", 120)
    await w.enter(x, "2026-09-09", 60)
    await w.enter(plan, "2026-09-12", 90)
    let card = await proposed(w, SEP, [line("One", x), line("Part", c), line("Plan", plan)])
    card = await bill(card, "One", 1)
    card = await bill(card, "Plan", 0)
    await reserved(w, card, SEP)
    await w.enter(p, "2026-10-02", 60)
    await w.close(p, "2026-10-03")
    expect(said(await proposed(w, OCT, [line("Whole", p)]))).toEqual([["Whole", 60, 60]])
    const both = await proposed(w, OCT, [line("Whole", p), line("Part", c), line("Plan", plan)])
    expect(said(both)).toEqual([
      ["Whole", 60, 0],
      ["Plan", 90, 240],
      ["Part", 120, 120],
    ])
    await reserved(w, both, OCT)
    expect(await offered(w, NOV)).toEqual([])
  })

  it("named on a line set to 0 again, it is left off once", async () => {
    const w = await world("hourly")
    const x = await w.task({ closed: "2026-09-10" })
    const y = await w.task({ closed: "2026-09-10" })
    await w.enter(x, "2026-09-09", 60)
    await w.enter(y, "2026-09-09", 120)
    await reserved(
      w,
      await bill(await proposed(w, SEP, [line("One", x), line("Two", y)]), "Two", 0),
      SEP,
    )
    const z = await w.task({ closed: "2026-10-04" })
    await w.enter(z, "2026-10-04", 60)
    const card = await proposed(w, OCT, [line("New", z), line("Two after all", y)])
    await reserved(w, await bill(card, "Two after all", 0), OCT)
    await w.enter(y, "2026-10-20", 30)
    expect(await offered(w, NOV)).toEqual([[LEFT, 30, 30]])
  })

  it("a task a person billed by hand on one line, its minutes left off on another, is left off", async () => {
    const w = await world("hourly")
    const p = await w.task({ closed: "2026-09-10" })
    const c = await w.task({ closed: "2026-09-11", parent: p.id })
    await w.enter(p, "2026-09-09", 60)
    await w.enter(c, "2026-09-11", 120)
    let card = await proposed(w, SEP, [line("Whole", p)])
    card = await bill(card, "Whole", 0)
    card = await bill(card, "Other closed tasks", 1)
    await reserved(w, card, SEP)
    expect(await offered(w, OCT)).toEqual([])
  })

  it("among the other closed tasks, is not what an earlier card counted", async () => {
    const w = await world("hourly")
    const p = await w.task({})
    const c = await w.task({ closed: "2026-09-10", parent: p.id })
    const z = await w.task({ closed: "2026-10-04" })
    await w.enter(c, "2026-09-09", 120)
    await made(w, SEP, [line("Part", c)])
    await w.enter(c, "2026-09-20", 30)
    await w.enter(p, "2026-10-02", 60)
    await w.enter(z, "2026-10-02", 60)
    await w.close(p, "2026-10-03")
    expect(said(await proposed(w, OCT, [line("New", z)]))).toEqual([
      ["New", 60, 60],
      ["Other closed tasks", 60, 0],
      [LATER, 30, 30],
    ])
  })

  it("of a plan added up from its subtasks, leaves out the ones billed at theirs, and never more than the plan", async () => {
    const w = await world("hourly")
    const p = await w.task({})
    const one = await w.task({ closed: "2026-09-10", parent: p.id, plan: 120 })
    await w.task({ parent: p.id, plan: 60 })
    await made(w, SEP, [line("One", one)])
    await w.close(p, "2026-10-03")
    expect(said(await proposed(w, OCT, [line("Whole", p)]))).toEqual([["Whole", 0, 60]])
    const small = await w.task({})
    const c = await w.task({ closed: "2026-10-10", parent: small.id })
    await w.enter(c, "2026-10-10", 120)
    let card = await proposed(w, OCT, [line("Part", c)])
    card = await bill(card, "Part", 2)
    await reserved(w, card, OCT)
    await w.plan(small, 60)
    await w.close(small, "2026-11-03")
    const nov = await proposed(w, NOV, [line("Small", small)])
    expect(said(nov)).toEqual([["Small", 0, 0]])
    expect(nov.lines[0].why).toContain("1 h of its plan is on another line")
  })

  it("at its plan, does not move with the time entered while the card waits", async () => {
    const w = await world("hourly")
    const p = await w.task({ closed: "2026-09-10", plan: 120 })
    const card = await proposed(w, SEP, [line("Whole", p)])
    await w.enter(p, "2026-09-12", 60)
    await reserved(w, card, SEP)
    expect(await offered(w, OCT)).toEqual([])
  })

  it("on a retainer, is nothing a line does not name", async () => {
    const w = await world("retainer")
    const p = await w.task({})
    const c = await w.task({ parent: p.id })
    await w.enter(p, "2026-09-09", 60)
    await w.enter(c, "2026-09-09", 120)
    expect(said(await proposed(w, SEP, [line("Whole", p)], [c]))).toEqual([["Whole", 60, 60]])
  })

  it("is each task once on a retainer, whatever is above it", async () => {
    const w = await world("retainer")
    const p = await w.task({})
    const c = await w.task({ parent: p.id })
    await w.enter(p, "2026-09-09", 60)
    await w.enter(c, "2026-09-09", 120)
    const card = await made(w, SEP, [line("Whole", p), line("Again", p)])
    expect((card.lines as Card[]).reduce((x, l) => x + l.realMinutes, 0)).toBe(180)
    expect(await offered(w, OCT)).toEqual([])
  })
})

describe("what owes nothing back, and what stands", () => {
  it("time taken off work under a plan, or off work billed before any was entered, comes off nothing", async () => {
    const w = await world("hourly")
    const p = await w.task({ closed: "2026-09-10", plan: 600 })
    const c = await w.task({ parent: p.id })
    await w.enter(c, "2026-09-09", 60)
    const ahead = await w.task({ closed: "2026-09-12" })
    const card = await proposed(w, SEP, [line("Whole", p), line("Ahead", ahead)])
    await reserved(w, await bill(card, "Ahead", 1), SEP)
    await db.execute(drizzleSql`DELETE FROM app_projects.task_time WHERE task_id = ${c.id}::uuid`)
    const z = await w.task({ closed: "2026-10-04" })
    await w.enter(z, "2026-10-03", 120)
    expect(said(await proposed(w, OCT, [line("New", z)]))).toEqual([["New", 120, 120]])
    // Billed ahead, its time is counted once entered, and only what is above it is offered.
    await w.enter(ahead, "2026-09-12", 90)
    expect(await offered(w, OCT)).toContainEqual([LATER, 30, 30])
  })

  it("later time under work billed at its plan is inside that price, and an archived task's is dropped with it", async () => {
    const w = await world("hourly")
    const p = await w.task({ closed: "2026-09-10", plan: 600 })
    const c = await w.task({ parent: p.id })
    await w.enter(c, "2026-09-09", 60)
    await made(w, SEP, [line("Whole", p)])
    await w.enter(c, "2026-09-20", 30)
    expect(await offered(w, OCT)).toEqual([])
    // Moved out from under it, what is new is offered.
    await db.execute(
      drizzleSql`UPDATE app_projects.tasks SET parent_task_id = NULL WHERE id = ${c.id}::uuid`,
    )
    expect(await offered(w, OCT)).toEqual([[LATER, 30, 30]])
    await db.execute(
      drizzleSql`UPDATE app_projects.tasks SET archived_at = now() WHERE id = ${c.id}::uuid`,
    )
    expect(await offered(w, OCT)).toEqual([])
  })

  it("a card proposed again after a try that stopped shows the same minutes; a drafted card keeps showing its own", async () => {
    for (const basis of ["hourly", "retainer"] as const) {
      const w = await world(basis)
      const x = await w.task({ closed: "2026-09-10" })
      await w.enter(x, "2026-09-09", 120)
      const card = await proposed(w, SEP, [line("One", x)])
      await as(a, (tx) =>
        reserveClaims(tx as never, {
          orgId,
          reconciliationId: card.reconciliationId,
          documentRef: "try",
        }),
      )
      await db.execute(drizzleSql`
        UPDATE app_projects.reconciliations SET document_ref = NULL
         WHERE id = ${card.reconciliationId}::uuid`)
      const again = await proposed(w, SEP, [line("One, again", x)])
      expect(said(again), basis).toEqual([["One, again", 120, 120]])
      await reserved(w, again, SEP)
      const facts = (await as(a, (tx) =>
        reconcileFacts({
          tx: tx as never,
          orgId,
          userId: a,
          scopes: ["*"],
          input: { project: w.key, month: monthAt(SEP) },
        }),
      )) as Card
      expect(
        facts.tasks.map((t: Card) => t.realMinutes),
        basis,
      ).toEqual([120])
    }
  })

  it("an older claim left off with no minutes kept offers no later time, and all of it when a line names it", async () => {
    const w = await world("hourly")
    const x = await w.task({ closed: "2026-09-10" })
    const y = await w.task({ closed: "2026-09-10" })
    await w.enter(x, "2026-09-09", 60)
    await w.enter(y, "2026-09-09", 120)
    const card = await proposed(w, SEP, [line("One", x), line("Two", y)])
    await reserved(w, await bill(card, "Two", 0), SEP)
    await db.execute(drizzleSql`
      UPDATE app_projects.billing_claims SET counted_minutes = NULL
       WHERE reconciliation_id = ${card.reconciliationId}::uuid AND state = 'left_off'`)
    await w.enter(y, "2026-09-20", 30)
    expect(await offered(w, OCT)).toEqual([])
    expect(said(await proposed(w, OCT, [line("Two after all", y)]))).toEqual([
      ["Two after all", 150, 150],
    ])
    // Closed again and on no line, it is among the others at nothing, and stays left off.
    await w.close(y, "2026-10-05")
    const z = await w.task({ closed: "2026-10-04" })
    await w.enter(z, "2026-10-04", 60)
    expect(said(await made(w, OCT, [line("New", z)]))).toEqual([
      ["New", 60, 60],
      ["Other closed tasks", 0, 0],
    ])
    expect(await offered(w, NOV)).toEqual([])
  })

  it("hours left out of a card stay out of the line the next card draws by itself", async () => {
    for (const basis of ["hourly", "retainer"] as const) {
      const w = await world(basis)
      const x = await w.task({ closed: "2026-09-10" })
      const z = await w.task({ closed: "2026-10-04" })
      await w.enter(x, "2026-09-09", 120)
      await w.enter(z, "2026-10-04", 60)
      await made(w, SEP, [line("One", x)])
      await w.enter(x, "2026-09-20", 60)
      await reserved(w, await proposed(w, OCT, [line("New", z)], [x]), OCT)
      await w.enter(x, "2026-09-21", 30)
      expect(
        (await offered(w, NOV)).map((l) => l.slice(1)),
        basis,
      ).toEqual([[30, 30]])
      await made(w, NOV)
      expect(await offered(w, NOV + 1), basis).toEqual([])
      const named = await proposed(w, NOV + 1, [line("All of it", x)])
      expect(said(named), basis).toEqual([["All of it", 60, 60]])
    }
  })

  it("a subtask made under billed work and closed in its period bills its own minutes on the next card", async () => {
    const w = await world("hourly")
    const p = await w.task({ closed: "2026-09-10" })
    await w.enter(p, "2026-09-09", 120)
    await made(w, SEP, [line("Whole", p)])
    const c = await w.task({ closed: "2026-09-28", parent: p.id })
    await w.enter(c, "2026-09-28", 30)
    expect(await offered(w, OCT)).toEqual([
      ["Earlier work not in the plan, closed after its invoice", 30, 30],
    ])
  })

  it("a plan bills its plan, whatever was taken off billed time", async () => {
    const w = await world("hourly")
    const x = await w.task({ closed: "2026-09-10" })
    await w.enter(x, "2026-09-09", 120)
    await made(w, SEP, [line("One", x)])
    await db.execute(drizzleSql`
      UPDATE app_projects.task_time SET minutes = 60 WHERE task_id = ${x.id}::uuid`)
    const p = await w.task({ closed: "2026-10-03", plan: 120 })
    const card = await made(w, OCT, [line("Plan", p)])
    expect(said(card)).toEqual([["Plan", 0, 120]])
  })

  it("hours dated after a retainer's card are not said to be outside its months", async () => {
    const w = await world("retainer")
    const x = await w.task({})
    await w.enter(x, "2026-09-09", 120)
    await made(w, SEP)
    await w.enter(x, "2026-11-09", 60)
    expect((await w.dry(OCT)).byHand).toBeNull()
  })

  it("a line of a billed task with new minutes and a new task bills both", async () => {
    const w = await world("hourly")
    const x = await w.task({ closed: "2026-09-10" })
    const z = await w.task({ closed: "2026-10-04" })
    await w.enter(x, "2026-09-09", 120)
    await w.enter(z, "2026-10-04", 60)
    await made(w, SEP, [line("One", x)])
    await w.enter(x, "2026-09-20", 30)
    expect(said(await made(w, OCT, [line("Both", x, z)]))).toEqual([["Both", 90, 90]])
    expect(await offered(w, NOV)).toEqual([])
  })

  it("a credited month's card asked again lists a task a later card holds once", async () => {
    const w = await world("hourly")
    const x = await w.task({ closed: "2026-09-10" })
    await w.enter(x, "2026-09-09", 120)
    const sep = await made(w, SEP, [line("One", x)])
    await w.enter(x, "2026-09-20", 60)
    await made(w, OCT)
    await w.credit(sep.reconciliationId)
    expect(said(await proposed(w, SEP))).toEqual([["Other closed tasks", 120, 0]])
    expect(said(await made(w, SEP, [line("One", x)]))).toEqual([["One", 120, 120]])
    expect(await offered(w, NOV)).toEqual([])
  })

  it("two cards of one task: the second is told, whether its minutes are gone or some are new", async () => {
    const w = await world("hourly")
    const x = await w.task({ closed: "2026-09-10" })
    const y = await w.task({ closed: "2026-09-10" })
    await w.enter(x, "2026-09-09", 120)
    await w.enter(y, "2026-09-09", 60)
    const mine = await proposed(w, SEP, [line("One", x)])
    const theirs = await proposed(w, SEP, [line("One", x), line("Two", y)], [], b)
    await reserved(w, mine, SEP)
    const told = await reserved(w, theirs, SEP, b).catch((e) => e)
    expect(told.code).toBe("already_on")
    // With new minutes on it, the line is brought to them.
    await w.enter(x, "2026-09-11", 30)
    const moved = await reserved(w, theirs, SEP, b).catch((e) => e)
    expect(moved).toBeInstanceOf(CardMinutesMoved)
    expect(moved.lines).toMatchObject([{ was: 120, now: 30 }])
  })
})
