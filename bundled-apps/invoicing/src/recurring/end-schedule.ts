// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Taking a row out of a month-end run, through `drafts_discard`. A row from a schedule asks how far:
// this month only (the row is left out and its draft kept, so it can be put back), or the end of the
// schedule (its last billed month is set at once, since that only stops billing). An added row just
// goes. Ending a schedule says what it does not stop, and writes nothing anywhere but here.
import { draftDeleteOps } from "../mutations/db-helpers"
import type { MutationsCtx } from "../mutations/shared"
import {
  afterRunWrite,
  type EditCtx,
  issuedRefusal,
  logRunEdit,
  parkForPerson,
  type RunDraft,
  refuse,
  refuseOnceIssuing,
  stageRunCardAfterRemoval,
} from "./restage"
import type { Row } from "./run-card"
import { dayOf, jsonOf } from "./run-card"

export const LAST_INVOICE = "Last invoice"
/** The note on a row left out because its schedule was paused while the run was open. */
export const SCHEDULE_PAUSED = "Schedule paused"
/** The note on a row left out because its schedule was ended while the run was open. */
export const SCHEDULE_ENDED = "Schedule ended"
/** The note on a row a person put back into the run while its schedule is paused or ended: it
 *  issues with the run all the same. */
export const KEPT_AFTER_STOP = "Kept after its schedule stopped"

/**
 * A row billing work already delivered: its schedule bills each period once it has ended
 * (`covers: "period_ended"`, the default) and the row's period has begun by `today`. Ending the
 * schedule stops what comes next, never the month whose work was done.
 */
export function billsDeliveredPeriod(
  schedule: Row | null | undefined,
  item: Row,
  today: string,
): boolean {
  const covers = schedule?.covers ?? "period_ended"
  const start = dayOf(item.period_start)
  return covers === "period_ended" && start !== null && start <= today
}

/**
 * Why a row of a stopped schedule does not issue with its run, or null when it does. A paused
 * schedule's row and an ended schedule's row for a period not delivered yet stay out, unless a
 * person put the row back (`KEPT_AFTER_STOP`). The run's issue and the pause or end that takes
 * rows out both ask this, so a row put back is never taken out again by the issue.
 */
export function stoppedScheduleNote(
  schedule: Row | null | undefined,
  item: Row,
  today: string,
): string | null {
  const notes = typeof item.note === "string" && item.note ? item.note.split(" · ") : []
  if (notes.includes(KEPT_AFTER_STOP)) return null
  if (schedule?.status === "paused") return SCHEDULE_PAUSED
  if (schedule?.status === "ended")
    return billsDeliveredPeriod(schedule, item, today) ? null : SCHEDULE_ENDED
  if (endsBeforePeriod(schedule, item)) return SCHEDULE_ENDED
  return null
}

/** The schedule's last billed day (`ends_on`) falls before the row's period: it bills nothing. */
export function endsBeforePeriod(schedule: Row | null | undefined, item: Row): boolean {
  const endsOn = dayOf(schedule?.ends_on)
  const start = dayOf(item.period_start)
  return endsOn !== null && start !== null && endsOn < start
}

/** Row states of a month-end run that can still become an invoice. */
export const OPEN_ROW_STATES = new Set(["ready", "needs_fix", "approved", "waiting_reapproval"])

/**
 * A pause or an end reaches the month-end run already drafted: the schedule's rows that are not
 * issued yet are left out with `note` (their drafts kept, so a person can put one back), and each
 * run's card follows. A row `keep` answers true for stays in the run. Returns how many rows were
 * left out and how many kept. Ending a schedule from a run row reaches the later runs the same way.
 */
export async function leaveOutOpenRows(
  ctx: Pick<MutationsCtx, "getUserId" | "db">,
  scheduleId: string,
  note: string,
  opts: { keep?: (item: Record<string, unknown>) => boolean } = {},
): Promise<{ leftOut: number; kept: number }> {
  const items = (await ctx.db.findMany("recurring_run_items", {
    where: { schedule_id: scheduleId },
    limit: 500,
  })) as Array<Record<string, unknown>>
  const runs = new Set<string>()
  let leftOut = 0
  let kept = 0
  for (const item of items) {
    if (!OPEN_ROW_STATES.has(String(item.state))) continue
    const draft = (await ctx.db.findOne("documents", String(item.document_id))) as Record<
      string,
      unknown
    > | null
    if (draft && draft.status !== "draft") continue
    if (opts.keep?.(item)) {
      kept += 1
      continue
    }
    // A new pause or end is a new decision: a row put back after an earlier one is taken out too.
    const notes = (typeof item.note === "string" && item.note ? item.note.split(" · ") : []).filter(
      (n) => n !== KEPT_AFTER_STOP,
    )
    if (!notes.includes(note)) notes.push(note)
    await ctx.db.update("recurring_run_items", String(item.id), {
      state: "left_out",
      approved_hash: null,
      send_grant: null,
      note: notes.join(" · "),
    })
    if (draft) {
      await logRunEdit(ctx as EditCtx, String(draft.id), {
        kind: "take_out",
        fields: [{ field: "state", from: item.state, to: "left_out" }],
        applies: "this_month",
      })
    }
    runs.add(String(item.run_id))
    leftOut += 1
  }
  // The card waiting on each run drops the row; without the approval surface (a bare ctx) the
  // run's next job restages it.
  if ("requestApproval" in ctx && typeof (ctx as Partial<EditCtx>).requestApproval === "function") {
    for (const runId of runs) await stageRunCardAfterRemoval(ctx as EditCtx, runId)
  }
  return { leftOut, kept }
}

export interface DiscardResult {
  ok: true
  itemState: string | null
  notes: string[]
  run?: {
    run_id: string
    approve_count: number
    approve_total_minor: string
    approval_id: string | null
  }
}

export type DiscardParked = {
  status: "pending_approval"
  approval_id: string | null
  message: string
}

/** What ending a schedule leaves running, told before and after, never acted on. */
export async function endingNotes(ctx: EditCtx, rd: RunDraft): Promise<string[]> {
  const notes: string[] = []
  const s = rd.schedule
  if (!s) return notes
  if (s.paid_by === "card_link") {
    notes.push(
      `The card payment link keeps working until it is turned off in Stripe${s.card_link_url ? `: ${String(s.card_link_url)}` : ""}. Ending the schedule does not turn it off.`,
    )
  }
  const contactId = typeof s.contact_id === "string" ? s.contact_id : null
  if (contactId && ctx.executeTool) {
    try {
      const env = await ctx.executeTool("stripe:billing_status_for_counterparty", {
        contactId,
        ...(typeof s.company_id === "string" ? { companyId: s.company_id } : {}),
      })
      const res =
        env.status === "completed"
          ? (env.result as {
              live?: boolean
              subscriptions?: Array<{ id: string; plan?: string }>
            } | null)
          : null
      if (res?.live) {
        const subs = (res.subscriptions ?? []).map((x) => x.id).join(", ")
        notes.push(
          `Ending this does not stop their live Stripe subscription${subs ? ` ${subs}` : ""}: open their subscription in Stripe to stop it.`,
        )
      }
    } catch {
      // Stripe not installed or not answering: there is nothing to say about it.
    }
  }
  if (typeof s.last_document_id === "string" && s.last_document_id) {
    const last = (await ctx.db.findOne("documents", s.last_document_id)) as Row | null
    if (last && last.status !== "draft" && last.number) {
      notes.push(
        `The earlier invoice ${String(last.number)} stays as issued; credit it with credit_note_create_and_issue if it should not stand.`,
      )
    }
  }
  notes.push("Nothing else changes: no agreement, subscription or payment link is touched.")
  return notes
}

export async function discardRunDraft(
  ctx: EditCtx,
  rd: RunDraft,
  input: { draft_id: string; applies?: string; ends_on?: string },
  /** Records the first commit (the approved run's protocol, approval-protocol.ts). */
  landed: (ref: Record<string, unknown>) => Promise<void> = async () => {},
): Promise<DiscardResult | DiscardParked> {
  if (rd.item.state === "issued" || rd.draft.status !== "draft") issuedRefusal(rd)
  await refuseOnceIssuing(ctx, rd)
  const itemId = String(rd.item.id)
  const draftId = String(rd.draft.id)
  if (rd.item.source === "added") {
    const parked = await parkForPerson(
      ctx,
      "invoicing:drafts_discard",
      `Take the added row ${String(rd.draft.counterparty_name ?? draftId)} out of the month-end run`,
      input,
    )
    if (parked) return parked
    // An added row never asks: the row and its draft go in one commit, and no number was taken.
    await ctx.db.batch({
      ops: [
        { delete: "recurring_run_items", id: itemId },
        ...(await draftDeleteOps(ctx.db, draftId)),
      ],
    })
    await landed({ document_id: draftId, discarded: true })
    const run = await stageRunCardAfterRemoval(ctx, String(rd.run.id))
    return {
      ok: true,
      itemState: null,
      notes: [`The added row and its draft ${draftId} are gone; no number was used.`],
      run,
    }
  }
  if (input.applies !== "this_month" && input.applies !== "end_schedule") {
    refuse(
      "applies_required",
      `Draft ${draftId} is a scheduled row of a month-end run, so taking it out needs how far; nothing was changed. Ask: this month only, or end the schedule? Then pass applies this_month or end_schedule (with ends_on, the last month billed).`,
    )
  }
  if (input.applies === "end_schedule") {
    const endsOn = dayOf(input.ends_on)
    if (!endsOn || !/^\d{4}-\d{2}-\d{2}$/.test(endsOn)) {
      refuse(
        "ends_on_required",
        `Ending the schedule of draft ${draftId} needs the last month billed (ends_on, a date); nothing was changed. Ask which month is the last one billed.`,
      )
    }
  }
  const what =
    input.applies === "end_schedule"
      ? `End the schedule of ${String(rd.draft.counterparty_name ?? draftId)} after ${dayOf(input.ends_on)}`
      : `Take ${String(rd.draft.counterparty_name ?? draftId)} out of this month's run`
  const parked = await parkForPerson(ctx, "invoicing:drafts_discard", what, input)
  if (parked) return parked
  if (input.applies === "this_month") {
    await ctx.db.update("recurring_run_items", itemId, {
      state: "left_out",
      approved_hash: null,
      send_grant: null,
    })
    await landed({ document_id: draftId, left_out: true })
    await logRunEdit(ctx, draftId, {
      kind: "take_out",
      fields: [{ field: "state", from: rd.item.state, to: "left_out" }],
      applies: "this_month",
    })
    const r = await afterRunWrite(ctx, itemId)
    return {
      ok: true,
      itemState: "left_out",
      notes: [
        `Taken out of this month's run; the draft ${draftId} is kept, so it can be put back (drafts_update with put_back). The schedule's next month is unchanged.`,
      ],
      run: {
        run_id: r.run_id,
        approve_count: r.approve_count,
        approve_total_minor: r.approve_total_minor,
        approval_id: r.approval_id,
      },
    }
  }
  // End the schedule at once: it only stops billing. The previous end goes on the row and the log,
  // so putting the row back restores it.
  const endsOn = dayOf(input.ends_on) as string
  const s = rd.schedule
  if (!s) refuse("no_schedule", `Draft ${draftId} has no schedule to end; nothing was changed.`)
  const before = dayOf(s.ends_on)
  await ctx.db.update("recurring_schedules", String(s.id), { ends_on: endsOn })
  await landed({ document_id: draftId, schedule_ends_on: endsOn })
  const beforePeriod = endsOn < String(dayOf(rd.item.period_start))
  await ctx.db.update("recurring_run_items", itemId, {
    ends_on_before: before,
    ...(beforePeriod ? { state: "left_out", approved_hash: null, send_grant: null } : {}),
  })
  await logRunEdit(ctx, draftId, {
    kind: "end_schedule",
    fields: [{ field: "schedule.ends_on", from: before, to: endsOn }],
    applies: "end_schedule",
  })
  // The schedule's rows in its other open runs (a later month already drafted) bill periods after
  // the end: they are left out as a pause or an end of the schedule leaves them, so none issues.
  const later = await leaveOutOpenRows(ctx, String(s.id), SCHEDULE_ENDED, {
    keep: (item) => String(item.id) === itemId || !endsBeforePeriod({ ends_on: endsOn }, item),
  })
  const notes = await endingNotes(ctx, rd)
  const r = await afterRunWrite(ctx, itemId, beforePeriod ? {} : { noteAdd: [LAST_INVOICE] })
  const lead = beforePeriod
    ? `The schedule ends on ${endsOn}, before this period, so this row is left out and uses no number.`
    : `The schedule ends on ${endsOn}; this row stays as its last invoice.`
  const laterNote =
    later.leftOut > 0
      ? [
          `Its row${later.leftOut === 1 ? "" : "s"} in ${later.leftOut === 1 ? "a later month-end run is" : `${later.leftOut} later month-end runs are`} left out (note "${SCHEDULE_ENDED}"), so ${later.leftOut === 1 ? "it does" : "they do"} not issue; putting this row back puts ${later.leftOut === 1 ? "it" : "them"} back too.`,
        ]
      : []
  return {
    ok: true,
    itemState: r.item_state,
    notes: [lead, ...laterNote, ...notes],
    run: {
      run_id: r.run_id,
      approve_count: r.approve_count,
      approve_total_minor: r.approve_total_minor,
      approval_id: r.approval_id,
    },
  }
}

/**
 * Put a left-out row back, restoring the schedule's end a "end the schedule" set. The rows of the
 * schedule's later runs that end left out come back with it (`restoredRows`). `endsBefore`: the
 * schedule still ends before this row's period, so the row is kept in the run all the same.
 */
export async function putBack(
  ctx: EditCtx,
  rd: RunDraft,
): Promise<{
  restoredEndsOn: string | null | undefined
  restoredRows: number
  endsBefore: boolean
}> {
  const log = jsonOf<Row[]>(rd.draft.lifecycle_log, [])
  const ended = [...log].reverse().find((e) => e.event === "run_edit" && e.kind === "end_schedule")
  let restoredEndsOn: string | null | undefined
  let restoredRows = 0
  if (ended && rd.schedule) {
    const change = (
      ended.fields as Array<{ field: string; from: unknown; to: unknown }> | undefined
    )?.find((f) => f.field === "schedule.ends_on")
    const endedOn = dayOf(change?.to)
    if (change && endedOn !== null && dayOf(rd.schedule.ends_on) === endedOn) {
      restoredEndsOn = dayOf(change.from)
      await ctx.db.update("recurring_schedules", String(rd.schedule.id), {
        ends_on: restoredEndsOn,
      })
      restoredRows = await putBackLaterRows(ctx, rd, endedOn, restoredEndsOn)
    }
  }
  await ctx.db.update("recurring_run_items", String(rd.item.id), { ends_on_before: null })
  const schedule = rd.schedule
    ? { ...rd.schedule, ...(restoredEndsOn !== undefined ? { ends_on: restoredEndsOn } : {}) }
    : null
  return { restoredEndsOn, restoredRows, endsBefore: endsBeforePeriod(schedule, rd.item) }
}

/**
 * The rows of the schedule's other open runs that ending it on `endedOn` left out, put back once
 * the end is restored to `restoredEndsOn` (when that end bills their period again).
 */
async function putBackLaterRows(
  ctx: EditCtx,
  rd: RunDraft,
  endedOn: string,
  restoredEndsOn: string | null,
): Promise<number> {
  const items = (await ctx.db.findMany("recurring_run_items", {
    where: { schedule_id: String(rd.schedule?.id), state: "left_out" },
    limit: 500,
  })) as Row[]
  let restored = 0
  for (const item of items) {
    if (String(item.id) === String(rd.item.id)) continue
    const notes = typeof item.note === "string" && item.note ? item.note.split(" · ") : []
    const start = dayOf(item.period_start)
    if (!notes.includes(SCHEDULE_ENDED) || start === null || !(endedOn < start)) continue
    if (restoredEndsOn !== null && restoredEndsOn < start) continue
    const draft = (await ctx.db.findOne("documents", String(item.document_id))) as Row | null
    if (draft?.status !== "draft") continue
    await logRunEdit(ctx, String(draft.id), {
      kind: "put_back",
      fields: [{ field: "state", from: "left_out", to: "back in the run" }],
      applies: null,
    })
    await afterRunWrite(ctx, String(item.id), { putBack: true, noteRemove: [SCHEDULE_ENDED] })
    restored += 1
  }
  return restored
}
