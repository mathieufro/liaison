// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The month-end run's one approval: a card with one row per draft, what approving it records, and
// how it is undone. Approving takes no number: numbers are taken by the issue job on the issue day
// (`issue-job.ts`), one draft at a time.
//
// The card's payload names each row by its item, its draft and a hash of the draft's billing
// content, so a draft changed after the card was drawn changes the card (and a stale approve is
// refused by the kernel), and a draft changed after approval is caught again at issue.

import { statementNote } from "../approval-cards"
import { mintRunSendGrants } from "../einvoicing/run-send"
import type { EinvCtx } from "../einvoicing/transmit"
import { draftStatementId, statementForCard } from "../issuer-guard"
import { issuerLacksVatId } from "../issuer-vat-note"
import type { ErrorEnvelope, MutationsCtx } from "../mutations/shared"
import { dueOn, paymentTermsOf, scheduleTermsDays } from "../payment-terms"
import { runCardLines } from "../summarizers"
import { AMOUNT_CHECK, linesSignature, type PreviousInvoice } from "./flags"
import { currentItemHash, itemContentHash } from "./item-hash"
import {
  isRetainerSchedule,
  monthOf,
  nextMonth,
  termsForMonth,
  termsInForce,
  withOffLinesFrom,
  withTermsFrom,
} from "./retainer"
import { type RowAmounts, rowAmounts } from "./row-amounts"
import { addDays, weekdayOf } from "./schedule"
import { claimSchedule, writeVersion } from "./schedule-write"

export { currentItemHash, itemContentHash, type RowAmounts, rowAmounts }

export const RUN_ISSUE_TOOL = "invoicing:recurring_run_issue"

export type Row = Record<string, unknown>

export interface RunApprovals {
  restagePayload?(
    approvalId: string,
    fields: Record<string, unknown>,
    note?: string,
  ): Promise<unknown>
  statusOf?(approvalRequestId: string): Promise<unknown>
  withdraw?(approvalId: string, reason?: string): Promise<unknown>
}

/** The hour, in the issuer's zone, from which a run's issue day issues. */
export const ISSUE_HOUR = 8

/** The kernel ctx a run handler or job receives. */
export type RunCtx = MutationsCtx & {
  approvals?: RunApprovals
  /** Starts one of the app's jobs once the call's writes are committed. */
  enqueueJob?: (jobName: string, payload: unknown) => Promise<void>
  requestApproval: (
    input: Parameters<MutationsCtx["requestApproval"]>[0] & { expiry_hours?: number },
  ) => ReturnType<MutationsCtx["requestApproval"]>
}

export interface CardItem {
  item_id: string
  document_id: string
  content_hash: string
  total_minor: string
  /** For the card's lines only, so a rebuilt summary still names who is billed. */
  customer?: string
  currency?: string
  /** The row's "Check the amount: ..." flag, so the card itself asks for a look before Approve. */
  amount_check?: string
  /** The row's invoice would issue without the seller's VAT number (issuer-vat-note.ts): the card
   *  says so once, calmly, where Approve is decided. */
  issuer_vat_missing?: true
}

const fail = (code: string, message: string): ErrorEnvelope => ({
  status: "error",
  error: { code, message },
})

/** A day column read back as `YYYY-MM-DD`, whether the store hands text or a Date. */
export function dayOf(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

export function jsonOf<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T
    } catch {
      return fallback
    }
  }
  return value as T
}

export async function findOneWhere(
  ctx: Pick<RunCtx, "db">,
  entity: string,
  where: Row,
): Promise<Row | null> {
  const rows = (await ctx.db.findMany(entity, { where, limit: 1 })) as Row[]
  return rows[0] ?? null
}

export async function runItems(ctx: Pick<RunCtx, "db">, runId: string): Promise<Row[]> {
  const rows = (await ctx.db.findMany("recurring_run_items", {
    where: { run_id: runId },
    orderBy: { position: "asc" },
    limit: 500,
  })) as Row[]
  return rows
}

export async function draftLines(ctx: Pick<RunCtx, "db">, documentId: string): Promise<Row[]> {
  return (await ctx.db.findMany("document_lines", {
    where: { document_id: documentId },
    orderBy: { position: "asc" },
    limit: 500,
  })) as Row[]
}

/**
 * The schedule's last issued invoice, for a row's flags. `exceptDocumentId` is the row's own draft:
 * once that one is issued it is the schedule's last, and a row never compares with itself.
 */
export async function previousInvoice(
  ctx: Pick<RunCtx, "db">,
  lastDocumentId: unknown,
  exceptDocumentId?: string,
): Promise<PreviousInvoice | null> {
  if (typeof lastDocumentId !== "string" || !lastDocumentId || lastDocumentId === exceptDocumentId)
    return null
  const doc = (await ctx.db.findOne("documents", lastDocumentId)) as Row | null
  if (!doc) return null
  const lines = await draftLines(ctx, String(doc.id))
  const prevItem = await findOneWhere(ctx, "recurring_run_items", { document_id: String(doc.id) })
  const periodKey = prevItem ? String(prevItem.period_key) : null
  return {
    period_key: periodKey,
    net_minor: draftTotals(lines).net,
    lines_signature: linesSignature(lines, periodKey),
    payment_status: (doc.payment_status as string | null) ?? null,
    currency: (doc.currency as string | null) ?? null,
  }
}

/**
 * Net (before tax) and total (with each line's own rate) of lines that carry one, in minor units:
 * an issued document's. What a draft will bill is `rowAmounts`.
 */
export function draftTotals(lines: Row[]): { net: bigint; vat: bigint; total: bigint } {
  let net = 0n
  let vat = 0n
  for (const l of lines) {
    const sub = BigInt(String(l.subtotal_minor ?? "0"))
    const bp =
      l.tax_rate_bp === null || l.tax_rate_bp === undefined ? 0n : BigInt(Number(l.tax_rate_bp))
    net += sub
    // Half away from zero, as the money helpers round.
    const raw = sub * bp
    vat += raw >= 0n ? (raw + 5000n) / 10000n : -((-raw + 5000n) / 10000n)
  }
  return { net, vat, total: net + vat }
}

/** A run whose card was approved: what changes after it waits for a second card of its own. */
export function runDecided(run: Row | null | undefined): boolean {
  return run?.status === "approved" || run?.status === "issuing" || run?.status === "partial"
}

/** Where one of the app's own approval requests stands; null when it cannot be read. */
export async function approvalStatus(ctx: RunCtx, approvalId: string): Promise<string | null> {
  if (!ctx.approvals?.statusOf) return null
  let raw: unknown = await ctx.approvals.statusOf(approvalId)
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw)
    } catch {
      raw = null
    }
  }
  const st = (raw ?? {}) as { status?: string | null; expired?: boolean }
  if (st.status === "pending" && st.expired) return "expired"
  return st.status ?? null
}

/** A card id on a run, or null when it has none yet (or one is being staged). */
export function cardOf(run: Row): string | null {
  const id = run.approval_request_id
  return typeof id === "string" && id !== "" && id !== "staging" ? id : null
}

/** Today in a run's issuer's zone, or null when its issuer is gone. */
export async function todayOfRun(ctx: RunCtx, run: Row): Promise<string | null> {
  const issuer = await issuerOf(ctx, String(run.issuer_profile_id))
  if (!issuer) return null
  return (await ctx.time.civil({ timezone: String(issuer.timezone || "UTC") })).date
}

/** Whether a run's last issue day has passed, in its issuer's zone. */
export async function pastLastDay(ctx: RunCtx, run: Row): Promise<boolean> {
  const today = await todayOfRun(ctx, run)
  return today !== null && today > (dayOf(run.latest_issue_on) as string)
}

/**
 * The day a person approved a run after its last issue day, or null: its rows then issue when
 * approved, dated the day they issue. A run approved in time that missed its last day is late
 * instead.
 */
export function approvedLateOn(run: Row): string | null {
  return run.status === "approved" || run.status === "issuing" ? dayOf(run.late_approved_on) : null
}

/**
 * The days a row's due date is counted, when its terms gave that date; null when a person set it.
 * Counted from the run's issue day, or the day a late run last counted it from.
 */
export async function termsGivenDays(
  ctx: Pick<RunCtx, "db">,
  run: Row,
  item: Row,
  draft: Row,
): Promise<{ days: number; countedFrom: string } | null> {
  const refs = jsonOf<Row>(draft.external_refs, {})
  const countedFrom = dayOf(refs.due_counted_from) ?? (dayOf(run.issue_on) as string)
  const schedule = item.schedule_id
    ? ((await ctx.db.findOne("recurring_schedules", String(item.schedule_id))) as Row | null)
    : null
  const days = schedule
    ? scheduleTermsDays(schedule)
    : (
        await paymentTermsOf(ctx.db, {
          issuer: { id: String(run.issuer_profile_id) },
          contactId: (draft.counterparty_contact_id as string | null) ?? null,
          externalRefs: refs,
        })
      ).days
  return dayOf(draft.due_at) === dueOn(countedFrom, days) ? { days, countedFrom } : null
}

/**
 * The due dates of a late run's rows: a date its terms gave from the run's issue day is counted
 * from today instead, so its card shows the date it would issue with. A date a person set stays.
 */
async function moveLateDueDates(ctx: RunCtx, run: Row, today: string): Promise<void> {
  for (const item of await runItems(ctx, String(run.id))) {
    if (item.state === "issued" || item.state === "left_out") continue
    const draft = (await ctx.db.findOne("documents", String(item.document_id))) as Row | null
    if (!draft || draft.status !== "draft") continue
    const given = await termsGivenDays(ctx, run, item, draft)
    if (!given || given.countedFrom === today) continue
    const refs = jsonOf<Row>(draft.external_refs, {})
    const { days } = given
    await ctx.db.update("documents", String(draft.id), {
      due_at: dueOn(today, days),
      external_refs: { ...refs, due_counted_from: today },
    })
  }
}

/** A late run with no row left to decide is closed, and its alert and card leave. */
async function closeLateRun(ctx: RunCtx, run: Row): Promise<boolean> {
  const items = await runItems(ctx, String(run.id))
  if (items.some((i) => i.state !== "issued" && i.state !== "left_out")) return false
  const status = items.some((i) => i.state === "issued") ? "issued" : "nothing_to_issue"
  await ctx.db.update("recurring_runs", String(run.id), { status })
  const card = cardOf(run)
  if (card && ctx.approvals?.withdraw)
    await ctx.approvals.withdraw(card, "Every row of the late run was decided.").catch(() => null)
  if (ctx.emit)
    await ctx.emit({
      entity: "recurring_run",
      action: "late",
      entityId: String(run.id),
      data: { run_id: String(run.id), resolved: true },
    })
  return true
}

/**
 * The rows of a run a card shows, in order: before the decision, every ready row (a row that needs
 * a fix, is left out or issued stays off the card and out of "Approve N"); after it, the rows
 * waiting for a new approval.
 */
export async function cardItems(
  ctx: Pick<RunCtx, "db">,
  runId: string,
): Promise<{ items: CardItem[]; lines: string[]; total: bigint; needsFix: number }> {
  const items: CardItem[] = []
  const lines: string[] = []
  let total = 0n
  let needsFix = 0
  const run = (await ctx.db.findOne("recurring_runs", runId)) as Row | null
  const decided = runDecided(run)
  const issuer = run
    ? ((await ctx.db.findOne("issuer_profiles", String(run.issuer_profile_id))) as Row | null)
    : null
  for (const item of await runItems(ctx, runId)) {
    if (item.state === "needs_fix") needsFix += 1
    const onCard = decided
      ? item.state === "waiting_reapproval"
      : item.state === "ready" || item.state === "waiting_reapproval"
    if (!onCard) continue
    const draft = (await ctx.db.findOne("documents", String(item.document_id))) as Row | null
    if (!draft) continue
    const dl = await draftLines(ctx, String(draft.id))
    const t = await rowAmounts(ctx, draft, dl, issuer)
    total += t.total
    items.push({
      item_id: String(item.id),
      document_id: String(draft.id),
      content_hash: itemContentHash(item, draft, dl, issuer),
      total_minor: t.total.toString(),
      customer: String(draft.counterparty_name ?? "Customer"),
      currency: String(draft.currency ?? "EUR"),
      ...amountCheckOf(item.note),
      ...(issuerLacksVatId(String(draft.type ?? "invoice"), issuer)
        ? { issuer_vat_missing: true as const }
        : {}),
    })
    const cur = String(draft.currency ?? "EUR")
    // The amount check first: the card's line is cut short, and that flag asks for a look.
    const flags = typeof item.note === "string" && item.note ? item.note.split(" · ") : []
    const ordered = [
      ...flags.filter((f) => f.startsWith(AMOUNT_CHECK)),
      ...flags.filter((f) => !f.startsWith(AMOUNT_CHECK)),
    ]
    // A row that leans on a person's statement of what else it bills shows it, with its author.
    const said = statementNote(await rowStatementForCard(ctx, item, String(draft.id)))
    const note = ordered.length > 0 ? ` · ${ordered.join(" · ")}` : ""
    const row = `${String(draft.counterparty_name ?? "Customer")}: ${minor(t.net, cur)} excl., ${minor(t.vat, cur)} VAT, ${minor(t.total, cur)} incl.`
    lines.push(`${row}${said ? ` · ${said}` : ""}${note}`.slice(0, 200))
  }
  return { items, lines, total, needsFix }
}

/** The statement a row leans on, if it has one: its schedule's, else its own draft's. */
async function rowStatementForCard(
  ctx: Pick<RunCtx, "db">,
  item: Row,
  draftId: string,
): Promise<{ statement: string; stated_by: string } | null> {
  const schedule = item.schedule_id
    ? ((await ctx.db.findOne("recurring_schedules", String(item.schedule_id))) as Row | null)
    : null
  const id =
    typeof schedule?.bills_other_statement_id === "string"
      ? schedule.bills_other_statement_id
      : await draftStatementId(ctx, draftId)
  return id ? statementForCard(ctx, id) : null
}

/** The row's amount check among its notes, worked out again on every edit (restage.ts). */
function amountCheckOf(note: unknown): { amount_check?: string } {
  const flag = (typeof note === "string" ? note.split(" · ") : []).find((n) =>
    n.startsWith(AMOUNT_CHECK),
  )
  return flag ? { amount_check: flag } : {}
}

function minor(v: bigint, currency: string): string {
  const neg = v < 0n
  const a = neg ? -v : v
  return `${neg ? "-" : ""}${a / 100n}.${String(a % 100n).padStart(2, "0")} ${currency}`
}

/** Whole hours from now until the end of the run's last issue day in the issuer's zone, 1 to 720. */
export function hoursUntilEndOf(today: string, hour: number, lastDay: string): number {
  let days = 0
  for (let d = today; d < lastDay && days < 40; d = addDays(d, 1)) days += 1
  const hours = days * 24 + (24 - hour)
  return Math.min(720, Math.max(1, hours))
}

async function issuerOf(ctx: Pick<RunCtx, "db">, id: string): Promise<Row | null> {
  return (await ctx.db.findOne("issuer_profiles", id)) as Row | null
}

/**
 * Stage the run's card, or rewrite the one already waiting. One card per run: the run row is
 * claimed before the request, so two jobs running at once stage one.
 */
/** Resolve the "held by the day limit" notice of a money job, once it runs again. */
export async function endHold(ctx: RunCtx, job: string): Promise<void> {
  if (ctx.emit)
    await ctx.emit({
      entity: "recurring_run",
      action: "held",
      entityId: job,
      data: { job, resolved: true },
    })
}

/**
 * Who a run's card is for (manifest `approvalRoute`): the account manager of its rows (the person
 * who set up each schedule) when they are all the same person, else nobody, and the card reaches
 * the usual deciders. A run spans companies, so it names none.
 */
export async function approvalRouteRead(
  ctx: RunCtx,
  input: { entityType: string; entityId: string },
): Promise<{ personId: string | null; companyId: null }> {
  if (input.entityType !== "recurring_run") return { personId: null, companyId: null }
  const managers = new Set<string>()
  for (const item of await runItems(ctx, input.entityId)) {
    const schedule = item.schedule_id
      ? ((await ctx.db.findOne("recurring_schedules", String(item.schedule_id))) as Row | null)
      : null
    managers.add(String(schedule?.created_by ?? ""))
  }
  const [only] = managers
  return { personId: managers.size === 1 && only ? only : null, companyId: null }
}

export async function stageRunCard(
  ctx: RunCtx,
  runId: string,
): Promise<{ approval_id: string | null; staged: boolean; owed?: boolean }> {
  const run = (await ctx.db.findOne("recurring_runs", runId)) as Row | null
  if (!run) return { approval_id: null, staged: false }
  const late = run.status === "late"
  if (late) {
    if (await closeLateRun(ctx, run)) return { approval_id: null, staged: false }
    const today = await todayOfRun(ctx, run)
    if (today) await moveLateDueDates(ctx, run, today)
  }
  const { items, needsFix } = await cardItems(ctx, runId)
  const existing = cardOf(run)
  // None left to approve: a card asking deciders for nothing is withdrawn, never kept until it
  // runs out. A run whose rows are all issued or left out is closed; one whose rows wait for a fix
  // gets a new card once a row is ready again.
  if (existing && items.length === 0) {
    if (await closeLateRun(ctx, run)) return { approval_id: null, staged: false }
    const out = (await ctx.approvals
      ?.withdraw?.(existing, "No row of the month-end run is left to approve.")
      .catch(() => null)) as { ok?: boolean } | null
    if (out?.ok) {
      await ctx.db.update("recurring_runs", runId, { approval_request_id: null })
      return { approval_id: null, staged: false }
    }
  }
  // The card still waiting follows its rows.
  if (existing && ctx.approvals?.restagePayload) {
    const period = String(run.period_label ?? dayOf(run.issue_on) ?? "")
    const res = (await ctx.approvals.restagePayload(
      existing,
      { items, period, last_day: dayOf(run.latest_issue_on), ...(late ? { late: true } : {}) },
      "The month-end run's rows changed.",
    )) as { ok?: boolean } | null
    if (res?.ok) return { approval_id: existing, staged: false }
  }
  if (items.length === 0) return { approval_id: null, staged: false }
  if (run.approval_request_id === "staging") return { approval_id: null, staged: false }
  const again = runDecided(run)
  // The bridge takes no `where.id` on a bulk write: the run's unique issuer and issue day name it.
  const claim = await ctx.db.updateMany("recurring_runs", {
    where: {
      issuer_profile_id: run.issuer_profile_id,
      issue_on: dayOf(run.issue_on),
      approval_request_id: existing ?? null,
    },
    data: { approval_request_id: "staging" },
  })
  if (claim.count !== 1) return { approval_id: null, staged: false }
  const issuer = await issuerOf(ctx, String(run.issuer_profile_id))
  const issueOn = dayOf(run.issue_on) as string
  const lastDay = dayOf(run.latest_issue_on) as string
  const now = await ctx.time.civil({ timezone: String(issuer?.timezone || "UTC") })
  // A run approved after its last day, or asked again once that day has passed, is late too: its
  // re-ask never names a last day to wait for (B2c-3).
  const lateAgain = !late && again && (approvedLateOn(run) !== null || now.date > lastDay)
  try {
    const approval = await ctx.requestApproval({
      tool_name: RUN_ISSUE_TOOL,
      // No count: rows join and leave the card while it waits, and its title does not change. The
      // lines under it, the panel and Approve N say how many.
      summary: late
        ? `Late: the invoices of ${String(run.period_label ?? issueOn)}, not issued by ${lastDay}`
        : lateAgain
          ? `Approve again, late: the changed invoices of ${String(run.period_label ?? issueOn)}`
          : `${again ? "Approve again: the changed invoices of" : "Issue the invoices of"} ${String(run.period_label ?? issueOn)} on ${issueOn}`,
      summary_detail: {
        subtitle: late
          ? `The last issue day, ${lastDay}, has passed and nothing issued by itself. Approving issues these invoices now, dated the day they issue; take a row out to drop it.${needsFix > 0 ? ` ${needsFix} row${needsFix === 1 ? " needs" : "s need"} a fix first.` : ""}`
          : lateAgain
            ? `These rows changed after the run was approved, and its last issue day, ${lastDay}, has passed. Approving issues them now, dated the day they issue; the others issue as approved.${needsFix > 0 ? ` ${needsFix} row${needsFix === 1 ? " needs" : "s need"} a fix first.` : ""}`
            : `Numbers are taken on ${issueOn} from 08:00, never at approval. Last day: ${lastDay}.` +
              (again
                ? " These rows changed after the run was approved; the others issue as approved."
                : "") +
              (needsFix > 0
                ? ` ${needsFix} row${needsFix === 1 ? " needs" : "s need"} a fix: it stays a draft, uses no number and comes back to you once fixed.`
                : ""),
        // Who is billed and the total; the panel under the card lists each row with its amounts.
        lines: runCardLines(items),
        // The run is the record the card is about: the kernel asks `approval_route_read` who it is for.
        links: [
          {
            label: `Month-end run ${String(run.period_label ?? issueOn)}`,
            app: "invoicing",
            entityType: "recurring_run",
            entityId: runId,
          },
        ],
      },
      current_payload: {
        run_id: runId,
        items,
        period: String(run.period_label ?? issueOn),
        last_day: lastDay,
        ...(late ? { late: true } : {}),
      },
      editable_fields: [],
      // A late run has no last day left to wait for.
      expiry_hours: late || lateAgain ? 720 : hoursUntilEndOf(now.date, now.hour, lastDay),
    })
    if (!approval.approval_id) {
      // A person's own click cannot ask for a decision: the kernel takes it as theirs. The card is
      // owed instead, and the run's job stages it on its next tick, as nobody's click.
      await ctx.db.update("recurring_runs", runId, { approval_request_id: existing ?? null })
      return { approval_id: null, staged: false, owed: true }
    }
    await ctx.db.update("recurring_runs", runId, {
      approval_request_id: approval.approval_id,
      // The card that asks about a late run: one staged before its last day is not one.
      ...(late ? { late_card_id: approval.approval_id } : {}),
    })
    return { approval_id: approval.approval_id, staged: true }
  } catch (err) {
    await ctx.db.update("recurring_runs", runId, { approval_request_id: existing ?? null })
    throw err
  }
}

/**
 * Why a run cannot be approved because none of its rows is ready, or null. Approving it would
 * issue nothing, so it is refused with the rows that need a fix and why.
 */
function nothingReadyRefusal(runId: string, items: Row[]): ErrorEnvelope | null {
  if (items.some((i) => i.state === "ready" || i.state === "waiting_reapproval")) return null
  const fixes = items.filter((i) => i.state === "needs_fix")
  const why = [...new Set(fixes.map((i) => String(i.note ?? "").trim()).filter(Boolean))].slice(
    0,
    3,
  )
  return fail(
    "nothing_ready",
    `Run ${runId} has no row ready to issue, so it was not approved and nothing changed.` +
      (fixes.length > 0
        ? ` ${fixes.length} row${fixes.length === 1 ? " needs" : "s need"} a fix first${why.length > 0 ? ` (${why.join("; ")})` : ""}: change ${fixes.length === 1 ? "it" : "them"} with drafts_update, then approve.`
        : " Every row is taken out or already issued."),
  )
}

/** The refusal of a run with nothing left to approve, in words a person reads on the card. */
function nothingToApprove(run: Row): string {
  const state: Record<string, string> = {
    approved: "is already approved",
    issuing: "is approved and issuing",
    partial: "is approved and issued in part",
    issued: "is issued",
    nothing_to_issue: "closed with nothing to issue",
  }
  return `The month-end run for ${String(run.period_label ?? dayOf(run.issue_on))} ${state[String(run.status)] ?? `is ${String(run.status)}`}, and no row of it waits for an approval.`
}

/**
 * A run approved another way than by the card waiting for it: that card asks for nothing any more,
 * so it is withdrawn. A row still waiting (changed since it was shown) gets a new card from the
 * run's job.
 */
async function withdrawDecidedCard(ctx: RunCtx, run: Row): Promise<void> {
  const waiting = typeof run.approval_request_id === "string" ? run.approval_request_id : ""
  if (waiting === "" || waiting === "staging") return
  if (ctx.approval?.approvalRequestId === waiting || !ctx.approvals?.withdraw) return
  try {
    await ctx.approvals.withdraw(waiting, "The month-end run was approved without this card.")
  } catch (err) {
    console.warn(
      `recurring run: the card ${waiting} of run ${String(run.id)} could not be withdrawn: ${(err as Error)?.message ?? String(err)}`,
    )
  }
}

/** What approving the card records: each row's hash and the approver. No number is taken. */
export async function recurringRunIssue(
  ctx: RunCtx,
  input: { run_id: string; items?: CardItem[] },
): Promise<
  | {
      status: "completed"
      run_id: string
      approved: number
      changed: string[]
      issueOn: string
      message: string
    }
  | ErrorEnvelope
> {
  const run = (await ctx.db.findOne("recurring_runs", input.run_id)) as Row | null
  if (!run)
    return fail(
      "run_not_found",
      `No month-end run ${input.run_id}. Read it with recurring_run_get.`,
    )
  const reask = runDecided(run)
  const all = await runItems(ctx, input.run_id)
  if (
    reask
      ? !all.some((i) => i.state === "waiting_reapproval")
      : run.status !== "drafted" && run.status !== "rejected" && run.status !== "late"
  ) {
    return fail("run_not_drafted", nothingToApprove(run))
  }
  if (!reask) {
    const refused = nothingReadyRefusal(input.run_id, all)
    if (refused) return refused
  }
  const decider = ctx.approval?.approvalDeciderId ?? (await ctx.getUserId())
  const wanted = new Map((input.items ?? []).map((i) => [i.item_id, i]))
  const approvedAt = new Date().toISOString()
  const issuer = (await ctx.db.findOne(
    "issuer_profiles",
    String(run.issuer_profile_id),
  )) as Row | null
  let approved = 0
  const approvedIds: string[] = []
  const changed: string[] = []
  const patched: string[] = []
  const keptSigned: string[] = []
  const stale: string[] = []
  for (const item of all) {
    // Only rows a card can show are approved: a row that needs a fix stays a draft.
    if (
      reask
        ? item.state !== "waiting_reapproval"
        : item.state !== "ready" && item.state !== "waiting_reapproval"
    )
      continue
    const draft = (await ctx.db.findOne("documents", String(item.document_id))) as Row | null
    if (!draft) continue
    const lines = await draftLines(ctx, String(draft.id))
    const hash = itemContentHash(item, draft, lines, issuer)
    const shown = wanted.get(String(item.id))
    const amounts = await rowAmounts(ctx, draft, lines, issuer)
    // The card showed another content, or another amount: the row is not approved, it asks again.
    if (
      shown !== undefined &&
      (shown.content_hash !== hash || String(shown.total_minor) !== amounts.total.toString())
    ) {
      await ctx.db.update("recurring_run_items", String(item.id), {
        state: "waiting_reapproval",
        approved_hash: null,
        approved_total_minor: null,
        send_grant: null,
      })
      changed.push(String(draft.id))
      continue
    }
    if (shown === undefined && wanted.size > 0) continue
    // "From now on" reaches its schedule only now, with a person's approval, once.
    const written = await writeSchedulePatch(ctx, item)
    const fresh = written
      ? (((await ctx.db.findOne("recurring_run_items", String(item.id))) as Row | null) ?? item)
      : item
    const outcome = written ? jsonOf<Row>(fresh.schedule_patch, {}) : {}
    if (typeof outcome.stale_version === "number")
      stale.push(
        `${written} (now version ${outcome.stale_version}, the change was made on version ${String(outcome.base_version)})`,
      )
    else if (typeof outcome.lines_kept === "string")
      keptSigned.push(`${written} (${outcome.lines_kept})`)
    else if (written) patched.push(written)
    await ctx.db.update("recurring_run_items", String(item.id), {
      state: "approved",
      approved_hash: itemContentHash(fresh, draft, lines, issuer),
      approved_total_minor: amounts.total.toString(),
    })
    // The invoice says who approved it: whoever approved this row last, and its lifecycle says
    // when it issues.
    await ctx.db.update("documents", String(draft.id), {
      approved_by: decider,
      approved_at: approvedAt,
      lifecycle_log: [
        ...jsonOf<Row[]>(draft.lifecycle_log, []),
        { event: "approved", actor: decider, ts: approvedAt, issue_on: dayOf(run.issue_on) },
      ],
    })
    approvedIds.push(String(item.id))
    approved += 1
  }
  // The person's approval carries the rows' e-invoice sends: one grant per approved row.
  if (approvedIds.length > 0) await mintRunSendGrants(ctx as unknown as EinvCtx, approvedIds)
  // Inside the issue window (from 08:00 on the issue day, or a late run), the approved rows issue
  // now: the issue job starts once this approval is committed, never at its next tick.
  const now = await ctx.time.civil({ timezone: String(issuer?.timezone || "UTC") })
  const runIssueOn = dayOf(run.issue_on) as string
  const issuesNow =
    run.status === "late" ||
    now.date > runIssueOn ||
    (now.date === runIssueOn && now.hour >= ISSUE_HOUR)
  const issueOn = `on ${runIssueOn} from 08:00`
  await ctx.db.update("recurring_runs", input.run_id, {
    status: reask ? (run.status === "partial" ? "issuing" : run.status) : "approved",
    // Approved past its last day, a run issues then (`approvedLateOn`).
    late_approved_on: (await pastLastDay(ctx, run)) ? await todayOfRun(ctx, run) : null,
    // Who approved the run is whoever approved it last, the rows of a second card included.
    ...(approved > 0 || !reask ? { approved_by: decider, approved_at: approvedAt } : {}),
  })
  await withdrawDecidedCard(ctx, run)
  // The issue job (manifest `jobs`), by its literal name so the manifest check can see it:
  // approving inside the issue window starts it at once.
  if (approved > 0 && issuesNow) await ctx.enqueueJob?.("recurring-issue", {})
  // The run is decided: its "waits for approval" and "is late" alerts end for everyone they reached.
  if (!reask && ctx.emit) {
    for (const action of ["due", "late"] as const) {
      await ctx.emit({
        entity: "recurring_run",
        action,
        entityId: input.run_id,
        data: { run_id: input.run_id, resolved: true },
      })
    }
  }
  return {
    status: "completed",
    run_id: input.run_id,
    approved,
    changed,
    issueOn: dayOf(run.issue_on) as string,
    message:
      `Approved ${approved} invoice${approved === 1 ? "" : "s"} of run ${input.run_id}. ${issuesNow ? "Each takes its number as it issues: they issue now, within a minute." : `No number is taken now: they issue ${issueOn}.`}` +
      (changed.length > 0
        ? ` ${changed.length} draft${changed.length === 1 ? "" : "s"} changed since the card was drawn and wait for a new approval: ${changed.join(", ")}.`
        : "") +
      (patched.length > 0
        ? ` ${patched.length} schedule${patched.length === 1 ? "" : "s"} now bill${patched.length === 1 ? "s" : ""} the new terms from the next period: ${patched.join(", ")}.`
        : "") +
      (keptSigned.length > 0
        ? ` A change of the lines from now on was not written over a signed agreement: ${keptSigned.join(", ")}.`
        : "") +
      (stale.length > 0
        ? ` A change from now on was not written because its schedule was changed after it was made, and writing it would undo that later change: ${stale.join(", ")}. Those invoices are approved as shown; to keep the change for the next periods, make it again on the schedule as it stands now.`
        : ""),
  }
}

/**
 * Write a row's "from now on" patch to its schedule, raising the schedule's version. Returns the
 * schedule id, or null when there is nothing to write or it was written at an earlier approval.
 * On a schedule that became a retainer since, the lines are its terms of the next period that has
 * not begun: the month already running keeps its own. Terms a signed agreement set are never
 * replaced: the patch then leaves the lines alone, and the row says why. A patch made on an older
 * version than the schedule holds now is not written at all (`stale_version`), the row says why.
 */
export async function writeSchedulePatch(ctx: RunCtx, item: Row): Promise<string | null> {
  const patch = jsonOf<Row | null>(item.schedule_patch, null)
  if (!patch || patch.written === true || patch.stale_version !== undefined || !item.schedule_id)
    return null
  const id = String(item.schedule_id)
  // Taken again on what the schedule holds when another change is written at the same moment.
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = (await ctx.db.findOne("recurring_schedules", id)) as Row | null
    if (!current) return null
    // The schedule was changed after this row's change was made: written now, it would undo that
    // later change unseen. It is not written; the row and the approval say so.
    const base = patch.base_version
    const now = Number(current.version ?? 1)
    if (typeof base === "number" && base !== now) {
      await ctx.db.update("recurring_run_items", String(item.id), {
        schedule_patch: { ...patch, stale_version: now },
        note: [item.note, staleChangeNote(base, now)].filter(Boolean).join(" · "),
      })
      return id
    }
    const token = await claimSchedule(ctx, id)
    const schedule = (await ctx.db.findOne("recurring_schedules", id)) as Row | null
    if (!schedule) return null
    const version = Number(schedule.version ?? 1)
    const data: Row = {}
    for (const key of ["lines", "contact_id", "due_rule", "due_days", "notes"])
      if (key in patch) data[key] = patch[key]
    const kept =
      "lines" in data && isRetainerSchedule(schedule)
        ? await patchRetainerLines(ctx, schedule, item, data)
        : null
    const changes = Object.keys(data).length > 0
    if (
      changes &&
      !(await writeVersion(ctx, { token, version }, { ...data, version: version + 1 }))
    )
      continue
    await ctx.db.update("recurring_run_items", String(item.id), {
      schedule_patch: {
        ...patch,
        written: true,
        written_version: changes ? version + 1 : version,
        ...(kept ? { lines_kept: kept } : {}),
      },
      ...(kept ? { note: [item.note, linesKeptNote(kept)].filter(Boolean).join(" · ") } : {}),
    })
    return id
  }
  throw new Error(
    `schedule_changed: schedule ${id} was changed at the same moment, so nothing was approved. Approve the run again.`,
  )
}

/** The note on a row whose change from now on was not written: its schedule changed after it. */
export function staleChangeNote(base: number, now: number): string {
  return `From now on not written: the schedule changed after this change (now version ${now}, the change was made on version ${base}). This month's draft is as approved; make the change again on the schedule as it stands now`
}

/** The note on a row whose change from now on left a signed agreement's lines alone. */
export function linesKeptNote(agreement: string): string {
  return `Lines from now on kept: ${agreement} is signed`
}

/**
 * A patch's lines on a retainer, as dated terms in `data`. Returns the signed agreement whose lines
 * stay, when one set the terms the patch would replace.
 */
async function patchRetainerLines(
  ctx: RunCtx,
  schedule: Row,
  item: Row,
  data: Row,
): Promise<string | null> {
  const lines = data.lines
  delete data.lines
  const issuer = await findOneWhere(ctx, "issuer_profiles", { id: schedule.issuer_profile_id })
  const now = await ctx.time.civil({ timezone: String(issuer?.timezone || "UTC") })
  const next = nextMonth(monthOf(now.date))
  const period = String(item.period_key)
  const after = /^\d{4}-\d{2}$/.test(period) ? nextMonth(period) : next
  // Off by then: the run bills the new lines from the row's next month, as on a plain schedule.
  if (termsInForce(schedule, after)?.off) {
    Object.assign(data, withOffLinesFrom(schedule, after, lines))
    return null
  }
  const from = after > next ? after : next
  const held = termsInForce(schedule, from)
  if (held?.off) {
    Object.assign(data, withOffLinesFrom(schedule, from, lines))
    return null
  }
  if (held?.agreement_id) return held.agreement_number || held.agreement_id
  Object.assign(data, withTermsFrom(schedule, from, { ...termsForMonth(schedule, from), lines }))
  return null
}

/** Undo an approval before the first number: the run goes back to drafted and a new card is staged. */
/** Why a run's approval cannot be undone now, or null: checked at staging and again when it runs. */
async function unapproveRefusal(ctx: RunCtx, runId: string): Promise<ErrorEnvelope | null> {
  const run = (await ctx.db.findOne("recurring_runs", runId)) as Row | null
  if (!run)
    return fail("run_not_found", `No month-end run ${runId}. Read it with recurring_run_get.`)
  const issued = (await runItems(ctx, runId))
    .filter((i) => i.state === "issued")
    .map((i) => String(i.issued_number ?? i.document_id))
  if (issued.length > 0) {
    return fail(
      "run_already_issuing",
      `Run ${runId} has already issued ${issued.join(", ")}, so its approval cannot be undone. Change what is left through its drafts, or credit an issued invoice with credit_note_create_and_issue.`,
    )
  }
  if (run.status !== "approved") {
    return fail(
      "run_not_approved",
      `Run ${runId} is ${String(run.status)}, not approved, so there is nothing to undo.`,
    )
  }
  return null
}

/** Stage-time check of `recurring_run_unapprove`: the same refusals, before anyone is asked. */
export async function recurringRunUnapprovePreflight(
  ctx: RunCtx,
  input: { run_id: string },
): Promise<{ ok: true } | { error: { code: string; message: string } }> {
  const refused = await unapproveRefusal(ctx, input.run_id)
  return refused ? { error: refused.error } : { ok: true }
}

export async function recurringRunUnapprove(
  ctx: RunCtx,
  input: { run_id: string },
): Promise<
  | { status: "completed"; run_id: string; approval_id: string | null; message: string }
  | ErrorEnvelope
> {
  const refused = await unapproveRefusal(ctx, input.run_id)
  if (refused) return refused
  const items = await runItems(ctx, input.run_id)
  for (const item of items) {
    if (item.state === "approved" || item.state === "waiting_reapproval") {
      await ctx.db.update("recurring_run_items", String(item.id), {
        state: "ready",
        approved_hash: null,
        approved_total_minor: null,
        send_grant: null,
      })
      await ctx.db.update("documents", String(item.document_id), {
        approved_by: null,
        approved_at: null,
      })
    }
  }
  // Every edit stays, and a patch already written to its schedule stays written. A re-ask still
  // waiting becomes the run's card again (restaged with every row); a decided one gives way to a new card.
  const run = (await ctx.db.findOne("recurring_runs", input.run_id)) as Row
  await ctx.db.update("recurring_runs", input.run_id, {
    // Undone after its last day, a run is late again: its card says so.
    status: (await pastLastDay(ctx, run)) ? "late" : "drafted",
    approved_by: null,
    approved_at: null,
    late_approved_on: null,
  })
  const card = await stageRunCard(ctx, input.run_id)
  return {
    status: "completed",
    run_id: input.run_id,
    approval_id: card.approval_id,
    message: card.owed
      ? `Run ${input.run_id} is back to drafted with every edit kept; no number was taken. Its card is staged again within 5 minutes.`
      : `Run ${input.run_id} is back to drafted with every edit kept; no number was taken. A new card${card.approval_id ? ` (${card.approval_id})` : ""} asks for its approval.`,
  }
}

/** The next weekday on or after a date: a reject restages on the issue day or the next working day. */
export function workingDayFrom(date: string): string {
  let d = date
  while (weekdayOf(d) > 5) d = addDays(d, 1)
  return d
}

/**
 * A draft that belongs to a month-end run issues from that run's card only. Returns the refusal
 * naming the run, or null for any other draft.
 */
export async function runItemDraftRefusal(
  ctx: Pick<RunCtx, "db">,
  draft: { id?: unknown; external_refs?: unknown } | null | undefined,
  tool: string,
): Promise<ErrorEnvelope | null> {
  const refs = jsonOf<Record<string, unknown>>(draft?.external_refs, {})
  const itemId = refs.recurring_run_item_id
  const named = typeof itemId === "string" && itemId !== ""
  // A row's draft is the row's whether or not it still names it: a write of its references can
  // drop the name.
  const item = named
    ? ((await ctx.db.findOne("recurring_run_items", itemId)) as Row | null)
    : typeof draft?.id === "string"
      ? await findOneWhere(ctx, "recurring_run_items", { document_id: draft.id })
      : null
  if (!named && !item) return null
  const run = item
    ? ((await ctx.db.findOne("recurring_runs", String(item.run_id))) as Row | null)
    : null
  const runName = run
    ? `the month-end run of ${dayOf(run.issue_on)} (run ${String(run.id)})`
    : "a month-end run"
  return fail(
    "run_item_draft",
    `Draft ${String(draft?.id ?? "")} belongs to ${runName}, so ${tool} does not act on it: it issues from that run's card. ` +
      "Read the run with recurring_run_get; change the draft with drafts_update.",
  )
}

/** Stage-time check of `recurring_run_issue`: the run exists and still waits for its approval. */
export async function recurringRunIssuePreflight(
  ctx: RunCtx,
  input: { run_id: string },
): Promise<{ ok: true } | { error: { code: string; message: string } }> {
  const run = (await ctx.db.findOne("recurring_runs", input.run_id)) as Row | null
  if (!run)
    return {
      error: {
        code: "run_not_found",
        message: `No month-end run ${input.run_id}. Read it with recurring_run_get.`,
      },
    }
  const items = await runItems(ctx, input.run_id)
  const reask = runDecided(run) && items.some((i) => i.state === "waiting_reapproval")
  if (!reask && run.status !== "drafted" && run.status !== "rejected" && run.status !== "late") {
    return {
      error: {
        code: "run_not_drafted",
        message: nothingToApprove(run),
      },
    }
  }
  const refused = reask ? null : nothingReadyRefusal(input.run_id, items)
  return refused ? { error: refused.error } : { ok: true }
}
