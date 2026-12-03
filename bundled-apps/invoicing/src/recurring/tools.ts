// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The recurring schedule tools: save a schedule, change it, pause it, list them. The kernel gates
// the writes (create and update park an approval for an agent and run for a person's click; a
// pause parks after outside text); this module decides what is valid and what is written.
//
// Every date a schedule takes is the issuer's civil date (`civilDateOf`), never a UTC date, and a
// schedule that is paused or ended is never due.
import { civilDateOf, type TimeSurface } from "../issue-date"
import { checkIssuerGuard, type UsableStatement, useStatement } from "../issuer-guard"
import { formatMoneyMinor } from "../money"
import type { ErrorEnvelope, MutationsCtx } from "../mutations/shared"
import {
  billsDeliveredPeriod,
  leaveOutOpenRows,
  SCHEDULE_ENDED,
  SCHEDULE_PAUSED,
} from "./end-schedule"
import { lastMonthOnRun, type MonthOnRun } from "./project-retainer"
import {
  appliedRenewalsOf,
  droppedTermsOf,
  firstRetainerMonth,
  hoursText,
  isRetainerMonth,
  isRetainerOn,
  isRetainerSchedule,
  lastRetainerMonth,
  linesSignature,
  monthOf,
  nextMonth,
  PREPAID_WARNING,
  previousMonth,
  type RetainerTerms,
  retainerOffFrom,
  retainerTermsOf,
  TERM_FIELDS,
  termsForMonth,
  termsSignature,
  withPlainLines,
  withRetainerOff,
  withTermsFrom,
} from "./retainer"
import { type CoveredMonth, firstRunMonth, periodMonths, runBills, runDatesFrom } from "./run-dates"
import {
  type Cadence,
  datesFrom,
  isCivilDate,
  isDueForDraft,
  periodStart,
  type Repeats,
  type ScheduleError,
  validateSchedule,
} from "./schedule"
import { claimSchedule, writeVersion } from "./schedule-write"

export type RecurringCtx = Pick<MutationsCtx, "getUserId" | "db"> & {
  time: TimeSurface["time"]
  /** Announces a change, so open views of the record read it again. Absent on bare test contexts. */
  emit?: (event: {
    entity: string
    action: string
    entityId: string
    data: Record<string, unknown>
  }) => Promise<void>
  approval?: MutationsCtx["approval"] | null
  executeTool?: MutationsCtx["executeTool"]
  /** The caller's own scopes (never a widened cross-app actor): a retainer needs projects money. */
  hasScope?(scope: string): Promise<boolean>
  turn?: { get(): Promise<unknown> }
}

const ENTITY = "recurring_schedules"

export interface ScheduleLineInput {
  description: string
  qty: number
  unit_price_minor: number
  vat_bp: number
  product_ref?: string
  line_kind?: "goods" | "software" | "shipping" | "service"
}

export interface ScheduleFields {
  company_id?: string | null
  contact_id: string
  repeats: Repeats
  billing_day: string
  ends_on?: string | null
  covers?: "period_ended" | "period_ahead"
  issue_mode?: "review" | "auto"
  paid_by?: "transfer" | "card_link"
  card_link_url?: string | null
  due_rule?: "days_30" | "on_issue" | "days_n"
  due_days?: number | null
  language?: string
  lines: ScheduleLineInput[]
  notes?: string | null
  /** A person's statement of what the schedule bills when the customer also pays a live Stripe
   *  subscription (issuer-guard.ts), by id: only a person writes it. */
  billsOtherStatementId?: string | null
  /** A retainer: the project its month is reconciled on, its included minutes, its overage rate. */
  retainer_project_id?: string | null
  retainer_minutes?: number | null
  retainer_overage_rate_minor?: number | null
  retainer_rollover?: "none" | "next"
}

export interface ScheduleCreateInput extends ScheduleFields {
  issuer_profile_id: string
  /** Start the schedule now (the default) or keep it as a draft until someone starts it. */
  status?: "draft" | "active"
}

export type ScheduleUpdateInput = Partial<ScheduleFields> & {
  id: string
  /** `active` resumes a paused or draft schedule from today, `ended` stops it for good. */
  status?: "active" | "ended"
  /** The version the change was made from: a schedule saved since then refuses it. */
  expected_version?: number
  /**
   * A retainer's terms were read as this month's (`retainer_terms_month`): a save made once another
   * month's terms are the ones it would replace is refused when they differ.
   */
  terms_month?: string
}

export interface ScheduleRow extends Cadence {
  id: string
  issuer_profile_id: string
  company_id?: string | null
  /** Null once the schedule has ended and its person was deleted. */
  contact_id: string | null
  status: string
  ends_on?: string | null
  covers?: string
  issue_mode: string
  auto_enabled_by?: string | null
  auto_enabled_at?: string | null
  paid_by?: string
  card_link_url?: string | null
  due_rule?: string
  due_days?: number | null
  language?: string
  lines: ScheduleLineInput[]
  notes?: string | null
  paused_until?: string | null
  next_issue_on?: string | null
  next_draft_on?: string | null
  version: number
  last_document_id?: string | null
  bills_other_than_stripe?: string | null
  created_by?: string
  retainer_project_id?: string | null
  retainer_minutes?: number | null
  retainer_overage_rate_minor?: number | string | null
  retainer_rollover?: string
  retainer_from?: string | null
  /** The dated terms (retainerTermsOf); a row read by recurring_list carries them as a list. */
  retainer_terms?: unknown
  retainer_renewal?: unknown
  /** The signed renewals this schedule took, the replaced ones too (appliedRenewalsOf). */
  retainer_agreements?: unknown
  /** The project the months before a turn-off are on: the schedule is a retainer on no other. */
  retainer_kept_project?: string | null
  /** The change being written (writeVersion): a write that does not find its own is refused. */
  edit_claim?: string | null
  /** Set on a retainer read by recurring_list: the month its hours, rate and lines are the terms of. */
  retainer_terms_month?: string
  /** Set by recurring_list on a retainer that was turned off: its last month billed from its card. */
  retainer_until?: string | null
  /** Set by recurring_list on a retainer that was turned off: the month the run bills it from. */
  retainer_run_from?: string
}

type Fail = ErrorEnvelope

function fail(code: string, message: string): Fail {
  return { status: "error", error: { code, message } }
}

/** A day column read back: a plain `YYYY-MM-DD`, whether the store hands it as text or as a Date. */
function dayOf(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

function normalize(raw: unknown): ScheduleRow {
  const row = raw as Record<string, unknown>
  const lines =
    typeof row.lines === "string"
      ? (JSON.parse(row.lines) as ScheduleLineInput[])
      : (row.lines as ScheduleLineInput[])
  return {
    ...(row as unknown as ScheduleRow),
    lines: lines ?? [],
    ends_on: dayOf(row.ends_on),
    paused_until: dayOf(row.paused_until),
    next_issue_on: dayOf(row.next_issue_on),
    next_draft_on: dayOf(row.next_draft_on),
    auto_enabled_at: dayOf(row.auto_enabled_at),
    version: Number(row.version ?? 1),
  }
}

async function load(ctx: RecurringCtx, id: string): Promise<ScheduleRow | Fail> {
  const raw = await ctx.db.findOne(ENTITY, id)
  if (!raw) {
    return fail(
      "schedule_not_found",
      `No recurring schedule ${id}. List them with recurring_list to find the right one.`,
    )
  }
  return normalize(raw)
}

function invalid(errors: ScheduleError[]): Fail {
  return fail(
    "invalid_schedule",
    `The schedule was not saved: ${errors.map((e) => `${e.field}: ${e.message}`).join("; ")}.`,
  )
}

/** Fields the shared validation does not cover: the end date, the due terms, the card link. */
function extraErrors(s: {
  ends_on?: string | null
  due_rule?: string
  due_days?: number | null
}): ScheduleError[] {
  const errors: ScheduleError[] = []
  if (s.ends_on && !isCivilDate(s.ends_on))
    errors.push({ field: "billing_day", message: "ends_on must be a date, YYYY-MM-DD" })
  if (s.due_rule === "days_n" && !(Number.isInteger(s.due_days) && (s.due_days as number) > 0)) {
    errors.push({
      field: "billing_day",
      message: "due_rule days_n needs due_days, a whole number of days above zero",
    })
  }
  return errors
}

interface IssuerFacts {
  timezone?: string | null
  default_language?: string | null
  /** The issuer the schedule names, when the caller's role cannot read it: its zone still decides. */
  zoneOf?: string
}

/**
 * The issuer, read under the caller's own scopes: its time zone decides every date saved here.
 * A person whose role cannot read issuer profiles may still change a schedule their scope lets
 * them change: its dates then follow the issuer's zone, which the host reads for them and which
 * is all they learn of the issuer.
 */
async function issuerOf(ctx: RecurringCtx, id: string): Promise<IssuerFacts> {
  const issuer = (await ctx.db.findOne("issuer_profiles", id)) as IssuerFacts | null
  return issuer ?? { zoneOf: id }
}

async function today(
  ctx: RecurringCtx,
  issuer: IssuerFacts,
): Promise<{ ok: true; date: string } | { ok: false; error: Fail }> {
  if (issuer.zoneOf !== undefined) {
    try {
      const civil = await ctx.time.civil({
        timezoneOf: { table: "issuer_profiles", id: issuer.zoneOf },
      })
      return { ok: true, date: civil.date }
    } catch (err) {
      if ((err as { code?: unknown } | null)?.code !== "not_found") throw err
      return {
        ok: false,
        error: fail(
          "issuer_not_found",
          `No issuer profile ${issuer.zoneOf}: the schedule names one that does not exist. Nothing was saved.`,
        ),
      }
    }
  }
  const when = await civilDateOf(ctx, issuer)
  return when.ok ? when : { ok: false, error: when.error }
}

/** A price read back from a document is a string of digits: lines take it as a whole number. */
function withCoercedLines<T extends { lines?: ScheduleLineInput[] }>(input: T): T {
  if (!Array.isArray(input.lines)) return input
  const lines = input.lines.map((l) => {
    const price = l.unit_price_minor as unknown
    return typeof price === "string" && /^-?\d+$/.test(price)
      ? { ...l, unit_price_minor: Number(price) }
      : l
  })
  return { ...input, lines }
}

/** Stage-time check of a save: everything that can be refused without writing. */
export function checkScheduleInput(raw: ScheduleFields & { issue_mode?: string }): Fail | null {
  const input = withCoercedLines(raw)
  const retainer = retainerErrors(input)
  if (retainer) return retainer
  if (input.issue_mode === "auto") {
    return fail(
      "auto_needs_update",
      "A new schedule cannot issue by itself. Save it with review, then turn it on with recurring_schedule_update, which a person approves.",
    )
  }
  const errors = [...validateSchedule(input), ...extraErrors(input)]
  return errors.length > 0 ? invalid(errors) : null
}

/** What a retainer's terms must hold, and the one thing a retainer can never do: issue by itself. */
function retainerErrors(s: {
  retainer_project_id?: unknown
  retainer_minutes?: unknown
  retainer_overage_rate_minor?: unknown
  retainer_rollover?: unknown
  issue_mode?: unknown
  repeats?: unknown
}): Fail | null {
  const any =
    (s.retainer_minutes !== undefined && s.retainer_minutes !== null) ||
    (s.retainer_project_id !== undefined && s.retainer_project_id !== null)
  if (!any) return null
  const errors: string[] = []
  if (!(Number.isInteger(s.retainer_minutes) && (s.retainer_minutes as number) > 0))
    errors.push("retainer_minutes: the included hours, in minutes above zero")
  const rate = s.retainer_overage_rate_minor
  if (!(Number.isInteger(Number(rate)) && Number(rate) >= 0 && rate !== null && rate !== undefined))
    errors.push("retainer_overage_rate_minor: the overage rate in minor units, zero or more")
  if (typeof s.retainer_project_id !== "string" || s.retainer_project_id === "")
    errors.push("retainer_project_id: the project the month is reconciled on")
  // A retainer bills one month at a time from its card: a longer period would bill its whole fee
  // each month.
  if (s.repeats !== undefined && s.repeats !== "month")
    errors.push(
      `repeats: a retainer repeats every month, since each month is invoiced from the project's planned vs done card (this schedule repeats every ${String(s.repeats)})`,
    )
  if (errors.length > 0)
    return fail("invalid_schedule", `The retainer was not saved: ${errors.join("; ")}.`)
  if (s.issue_mode === "auto") {
    return fail(
      "retainer_needs_reconcile",
      "A retainer cannot issue by itself: its month is invoiced from the project's planned vs done card, which a person reconciles. Nothing was saved; keep issue_mode review.",
    )
  }
  return null
}

/** Retainer terms are money on a project: they need the person's own projects money scope. */
async function retainerScopeRefusal(
  ctx: RecurringCtx,
  patch: {
    retainer_minutes?: unknown
    retainer_project_id?: unknown
    retainer_overage_rate_minor?: unknown
    retainer_rollover?: unknown
  },
): Promise<Fail | null> {
  const touches =
    patch.retainer_minutes !== undefined ||
    patch.retainer_project_id !== undefined ||
    patch.retainer_overage_rate_minor !== undefined ||
    patch.retainer_rollover !== undefined
  if (!touches) return null
  const own = ctx.hasScope ? await ctx.hasScope("projects:money:write") : false
  if (own) return null
  return fail(
    "retainer_needs_project_money",
    "Setting a project's retainer needs the projects money scope (a project lead or finance in projects). Nothing was saved.",
  )
}

/**
 * The retainer's months on its project: this month (on a new retainer) and the next, with the
 * included hours, written through projects' own timebox tool. Best effort: the daily roll adds a
 * missing month. Returns what it wrote.
 */
export async function writeRetainerTimeboxes(
  ctx: RecurringCtx,
  s: { id: string; retainer_project_id?: string | null; retainer_minutes?: number | null },
  months: string[],
  minutes: number | null,
): Promise<string[]> {
  if (!ctx.executeTool || !s.retainer_project_id) return []
  const done: string[] = []
  for (const month of months) {
    const timebox =
      minutes === null
        ? null
        : minutes % 60 === 0
          ? `${minutes / 60}h`
          : `${Math.floor(minutes / 60)}h ${minutes % 60}`
    try {
      const env = await ctx.executeTool("projects:period_timebox_set", {
        projectId: s.retainer_project_id,
        month,
        timebox,
        sourceRef: s.id,
      })
      if (env?.status === "completed") done.push(month)
    } catch {
      // The daily roll writes it.
    }
  }
  return done
}

/**
 * One customer, one issuer (issuer-guard.ts): a schedule for a customer a live Stripe subscription
 * bills is refused unless a person's statement says what else it bills: the one the call names,
 * else the one the schedule holds. Either is checked against the customer the schedule bills as it
 * will stand, and must have been made for this schedule (or for a new one). Checked at the card and
 * again when it runs. Answers the statement it passed on.
 */
async function scheduleGuard(
  ctx: RecurringCtx,
  who: { contact_id?: string | null; company_id?: string | null },
  statementId: string | null | undefined,
  scheduleId: string | null,
  held: string | null = null,
): Promise<Fail | { statement: UsableStatement | null }> {
  const guard = await checkIssuerGuard(ctx, {
    contactId: who.contact_id ?? null,
    companyId: who.company_id ?? null,
    statementId: statementId || held,
    target: { kind: "schedule", id: scheduleId },
  })
  return guard.ok ? { statement: guard.statement ?? null } : (guard.error as Fail)
}

/**
 * The statement a schedule holds for the customer it bills: none once a change moves it to another
 * customer (a statement is about one customer, and the new one has not been asked).
 */
function heldStatement(current: ScheduleRow, patch: Partial<ScheduleFields>): string | null {
  const moved =
    (patch.contact_id !== undefined &&
      (patch.contact_id ?? null) !== (current.contact_id ?? null)) ||
    (patch.company_id !== undefined && (patch.company_id ?? null) !== (current.company_id ?? null))
  const id = (current as { bills_other_statement_id?: string | null }).bills_other_statement_id
  return moved || typeof id !== "string" || !id ? null : id
}

/** The schedule's statement columns: the one a person made, or none. */
function statementColumns(s: UsableStatement | null): Record<string, unknown> {
  return {
    bills_other_statement_id: s?.id ?? null,
    bills_other_than_stripe: s?.statement ?? null,
    bills_other_by: s?.stated_by ?? null,
  }
}

const refusedBy = (r: Fail | { statement: UsableStatement | null }): Fail | null =>
  "statement" in r ? null : r

/** Stage-time check of a new schedule: its fields, then the issuer guard. */
export async function checkScheduleCreate(
  ctx: RecurringCtx,
  raw: ScheduleFields & { issue_mode?: string },
): Promise<Fail | null> {
  return (
    checkScheduleInput(raw) ??
    (await retainerScopeRefusal(ctx, raw)) ??
    refusedBy(await scheduleGuard(ctx, raw, raw.billsOtherStatementId, null))
  )
}

/**
 * `recurring_schedule_create`'s preflight: refused as the handler would be, and a schedule that
 * passes only on a person's statement is a person's to decide (`noAutoApprove`).
 */
export async function recurringScheduleCreatePreflight(
  ctx: RecurringCtx,
  raw: ScheduleFields & { issue_mode?: string },
): Promise<{ error: Fail["error"] } | { ok: true; noAutoApprove?: true }> {
  const refused = checkScheduleInput(raw) ?? (await retainerScopeRefusal(ctx, raw))
  if (refused) return { error: refused.error }
  const guarded = await scheduleGuard(ctx, raw, raw.billsOtherStatementId, null)
  if (!("statement" in guarded)) return { error: guarded.error }
  return guarded.statement ? { ok: true, noAutoApprove: true } : { ok: true }
}

export async function recurringScheduleCreate(
  ctx: RecurringCtx,
  raw: ScheduleCreateInput,
): Promise<
  | {
      status: "completed"
      id: string
      scheduleStatus: string
      nextIssueOn: string | null
      nextDraftOn: string | null
      timeboxMonths?: string[]
      warning?: string
      message: string
    }
  | Fail
> {
  const input = withCoercedLines(raw)
  const refused = checkScheduleInput(input) ?? (await retainerScopeRefusal(ctx, input))
  if (refused) return refused
  const guarded = await scheduleGuard(ctx, input, input.billsOtherStatementId, null)
  if (!("statement" in guarded)) return guarded
  const issuer = await issuerOf(ctx, input.issuer_profile_id)
  const now = await today(ctx, issuer)
  if (!now.ok) return now.error
  const status = input.status ?? "active"
  const dates = status === "active" ? datesFrom(input, now.date) : null
  const userId = await ctx.getUserId()
  const row = {
    issuer_profile_id: input.issuer_profile_id,
    company_id: input.company_id ?? null,
    contact_id: input.contact_id,
    status,
    repeats: input.repeats,
    billing_day: input.billing_day,
    ends_on: input.ends_on ?? null,
    covers: input.covers ?? "period_ended",
    issue_mode: "review",
    paid_by: input.paid_by ?? "transfer",
    card_link_url: input.card_link_url ?? null,
    due_rule: input.due_rule ?? "days_30",
    due_days: input.due_days ?? null,
    language: input.language ?? issuer.default_language ?? "en",
    lines: input.lines.map((l) => ({ ...l, line_kind: l.line_kind ?? "service" })),
    notes: input.notes ?? null,
    ...(isRetainerSchedule(input)
      ? {
          retainer_project_id: input.retainer_project_id,
          retainer_minutes: input.retainer_minutes,
          retainer_overage_rate_minor: input.retainer_overage_rate_minor ?? 0,
          retainer_rollover: input.retainer_rollover ?? "none",
          retainer_from: monthOf(now.date),
        }
      : {}),
    ...(guarded.statement ? statementColumns(guarded.statement) : {}),
    next_issue_on: dates?.next_issue_on ?? null,
    next_draft_on: dates?.next_draft_on ?? null,
    version: 1,
    created_by: userId,
  }
  const created = (await ctx.db.insert(ENTITY, row)) as { id: string }
  // The statement belongs to this schedule from now on: no other schedule or invoice may use it.
  if (guarded.statement) await useStatement(ctx, guarded.statement, created.id, created.id)
  if (isRetainerSchedule(input)) {
    const month = monthOf(now.date)
    const months =
      status === "active"
        ? await writeRetainerTimeboxes(
            ctx,
            { id: created.id, retainer_project_id: input.retainer_project_id ?? null },
            [month, nextMonth(month)],
            Number(input.retainer_minutes),
          )
        : []
    return {
      status: "completed",
      id: created.id,
      scheduleStatus: status,
      nextIssueOn: null,
      nextDraftOn: null,
      timeboxMonths: months,
      ...(input.covers === "period_ahead" ? { warning: PREPAID_WARNING } : {}),
      message:
        `Retainer ${created.id} saved${status === "active" ? " and active" : " as a draft"}. The month-end run never drafts it: each month is invoiced from the project's planned vs done card once a person reconciles it. ` +
        (months.length > 0
          ? `Included hours are set on the project for ${months.join(" and ")}.`
          : status === "active"
            ? "The project's monthly timeboxes were not written yet; the daily roll adds them."
            : "Start it with recurring_schedule_update status active.") +
        (input.covers === "period_ahead" ? ` ${PREPAID_WARNING}` : ""),
    }
  }
  return {
    status: "completed",
    id: created.id,
    scheduleStatus: status,
    nextIssueOn: dates?.next_issue_on ?? null,
    nextDraftOn: dates?.next_draft_on ?? null,
    message: dates
      ? `Schedule ${created.id} saved and active. Its next invoice issues on ${dates.next_issue_on}; the draft is made on ${dates.next_draft_on} for review.`
      : `Schedule ${created.id} saved as a draft and bills nothing. Start it with recurring_schedule_update status active.`,
  }
}

/**
 * The schedule as it stands now, for a change to start from: a retainer that was turned off is the
 * plain schedule its run bills, whatever its earlier months hold.
 */
function standing(row: ScheduleRow): ScheduleRow {
  const off = retainerOffFrom(row)
  if (off === null) return row
  const due = row.next_issue_on ? monthOf(row.next_issue_on) : off
  // The lines of the next month the run bills, and of every month after it.
  const month = due > off || !isRetainerMonth(row, due) ? due : off
  const plain = termsForMonth(row, off)
  return { ...plain, lines: termsForMonth(row, month).lines }
}

/** A change of terms on a retainer names the version it was read at: never a signed fee reverted. */
function versionMissing(current: ScheduleRow, input: ScheduleUpdateInput): Fail | null {
  if (input.expected_version !== undefined || !isRetainerOn(current)) return null
  if (!TERM_FIELDS.some((k) => input[k] !== undefined)) return null
  return fail(
    "version_required",
    `Schedule ${current.id} is a retainer, so a change of its hours, rate, rollover or lines needs expected_version, the version it was read at: a signed renewal may have changed them since. It is now at version ${current.version}. Nothing was saved. Read it with recurring_list, then make the change on what it holds with expected_version ${current.version}.`,
  )
}

/** A retainer that was turned off moved to another project, or billed by a period that holds one of its months. */
function retainerPastRefusal(
  current: ScheduleRow,
  next: ScheduleRow,
  thisMonth: string,
): Fail | null {
  const last = lastRetainerMonth(current)
  if (isRetainerSchedule(next)) {
    // Off with months on its project, or on again since: those months are that project's.
    const kept = current.retainer_kept_project ?? (last ? current.retainer_project_id : null)
    if (!kept || next.retainer_project_id === kept) return null
    return fail(
      "invalid_schedule",
      `The retainer was not saved: retainer_project_id: schedule ${current.id} was turned off and its months ${last ? `until ${last} ` : "before that "}are reconciled on project ${kept}, so it can be a retainer on that project only. Save a new schedule for another project.`,
    )
  }
  if (next.repeats === "month") return null
  const off = retainerOffFrom(current)
  const from = off && off > thisMonth ? `${off}-01` : `${thisMonth}-01`
  const first = datesFrom(next, from).next_issue_on
  const held = periodMonths(next.repeats, first)
    .filter((m) => isRetainerMonth(current, m))
    .at(-1)
  if (!held) return null
  return fail(
    "invalid_schedule",
    `The schedule was not saved: repeats: its first ${next.repeats} would bill ${held} again, a month of its retainer. Keep it monthly until a ${next.repeats} begins after ${held}.`,
  )
}

function merged(row: ScheduleRow, patch: Partial<ScheduleFields>): ScheduleRow {
  const next = { ...row } as Record<string, unknown>
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) next[k] = v
  return next as unknown as ScheduleRow
}

/** Stage-time check of an update, against the schedule as it stands. */
export async function checkScheduleUpdate(
  ctx: RecurringCtx,
  raw: ScheduleUpdateInput,
): Promise<Fail | null> {
  const verdict = await scheduleUpdateVerdict(ctx, raw)
  return "statement" in verdict ? null : verdict
}

/**
 * `recurring_schedule_update`'s preflight: refused as the handler would be, and a change that passes
 * only on a person's statement (named, or the one the schedule holds) is a person's to decide.
 */
export async function recurringScheduleUpdatePreflight(
  ctx: RecurringCtx,
  raw: ScheduleUpdateInput,
): Promise<{ error: Fail["error"] } | { ok: true; noAutoApprove?: true }> {
  const verdict = await scheduleUpdateVerdict(ctx, raw)
  if (!("statement" in verdict)) return { error: verdict.error }
  return verdict.statement ? { ok: true, noAutoApprove: true } : { ok: true }
}

/** The update's checks, and the statement its guard passed on (none when it needed none). */
async function scheduleUpdateVerdict(
  ctx: RecurringCtx,
  raw: ScheduleUpdateInput,
): Promise<Fail | { statement: UsableStatement | null }> {
  const input = withCoercedLines(raw)
  const row = await load(ctx, input.id)
  if ("status" in row && row.status === "error") return row as Fail
  const current = row as ScheduleRow
  if (current.status === "ended") {
    return fail(
      "schedule_ended",
      `Schedule ${current.id} has ended and cannot be changed. Save a new schedule instead.`,
    )
  }
  const stale = staleVersion(current, input.expected_version) ?? versionMissing(current, input)
  if (stale) return stale
  const {
    id: _id,
    status: _status,
    expected_version: _expected,
    terms_month: _termsMonth,
    billsOtherStatementId,
    ...patch
  } = input
  const next = merged(standing(current), patch)
  const errors = [...validateSchedule(next), ...extraErrors(next)]
  if (errors.length > 0) return invalid(errors)
  const retainer =
    retainerErrors({
      ...next,
      retainer_overage_rate_minor: next.retainer_overage_rate_minor ?? 0,
    }) ?? (await retainerScopeRefusal(ctx, patch))
  if (retainer) return retainer
  const passed = await termsMonthPassed(ctx, current, input)
  if (passed) return passed
  if (isRetainerSchedule(current) && raw.status !== "ended" && current.status !== "draft") {
    const now = await today(ctx, await issuerOf(ctx, current.issuer_profile_id))
    if (!now.ok) return now.error
    const thisMonth = monthOf(now.date)
    // As it will stand: turned off by this very change, its run starts with the first month after.
    const after =
      isRetainerOn(current) && !isRetainerSchedule(next)
        ? {
            ...current,
            ...withRetainerOff(current, (await firstRunMonth(ctx, current, thisMonth)).from, []),
          }
        : current
    const past = retainerPastRefusal(after, next, thisMonth)
    if (past) return past
  }
  // Ending a schedule bills nothing more, so it never meets the guard.
  if (raw.status === "ended") return { statement: null }
  return scheduleGuard(ctx, next, billsOtherStatementId, current.id, heldStatement(current, patch))
}

/**
 * A retainer's terms read as one month's and saved when another month's are the next ones: refused
 * when the two differ, so the fee of a month already begun is never written over a signed one.
 */
async function termsMonthPassed(
  ctx: RecurringCtx,
  current: ScheduleRow,
  input: ScheduleUpdateInput,
): Promise<Fail | null> {
  const read = input.terms_month
  if (
    read === undefined ||
    !isRetainerOn(current) ||
    !TERM_FIELDS.some((k) => input[k] !== undefined)
  )
    return null
  const now = await today(ctx, await issuerOf(ctx, current.issuer_profile_id))
  if (!now.ok) return now.error
  const next = firstRetainerMonth(current, nextMonth(monthOf(now.date)))
  if (
    next === read ||
    termsSignature(termsForMonth(current, read)) === termsSignature(termsForMonth(current, next))
  )
    return null
  return fail(
    "schedule_changed",
    `The terms of schedule ${current.id} were read as ${read}'s, and a change saved now applies from ${next}, whose terms are others. Nothing was saved. Read it again with recurring_list, then make the change on what it holds now.`,
  )
}

/** Tell open views of the schedule that it changed (they read it again). */
async function announceScheduleChange(
  ctx: RecurringCtx,
  id: string,
  version: number,
): Promise<void> {
  if (!ctx.emit) return
  await ctx.emit({
    entity: "recurring_schedule",
    action: "updated",
    entityId: id,
    data: { schedule_id: id, version },
  })
}

/** A change made from an older version than the schedule now holds: refused, never written over. */
function staleVersion(current: ScheduleRow, expected: number | undefined): Fail | null {
  if (expected === undefined || expected === current.version) return null
  return fail(
    "schedule_changed",
    `Schedule ${current.id} was changed by someone else: it is now at version ${current.version}, and this change was made from version ${expected}. Nothing was saved. Read it again with recurring_list, then make the change on what it holds now.`,
  )
}

/** Claim the schedule for one change (schedule-write.ts) and read it. */
async function claimRow(
  ctx: RecurringCtx,
  id: string,
): Promise<{ token: string; row: ScheduleRow } | Fail> {
  const token = await claimSchedule(ctx, id)
  const row = await load(ctx, id)
  if ("status" in row && row.status === "error") return row as Fail
  return { token, row: row as ScheduleRow }
}

function changedMeanwhile(id: string): Fail {
  return fail(
    "schedule_changed",
    `Schedule ${id} was changed at the same moment. Nothing was saved. Read it again with recurring_list, then make the change on what it holds now.`,
  )
}

/** What turning a retainer off did, for the answer and the editor. */
export interface RetainerOff {
  /** The last month billed from the project's card; null when the retainer had begun none. */
  last_month: string | null
  /** The first month the month-end run bills. */
  run_from: string
  /** The renewals signed for later months, which the run does not bill. */
  dropped: Array<{ agreement_number: string; from: string }>
}

/** What turning a retainer on did, for the answer and the editor. */
export interface RetainerOnResult {
  /** The first month billed from the project's card from now on. */
  from: string
  /** The last month the month-end run already holds, which it bills. */
  on_run: string | null
  /** The signed terms the ones saved replace. */
  gone: { agreement_number: string; from: string } | null
}

export async function recurringScheduleUpdate(
  ctx: RecurringCtx,
  raw: ScheduleUpdateInput,
): Promise<
  | {
      status: "completed"
      id: string
      version: number
      issueMode: string
      scheduleStatus: string
      nextIssueOn: string | null
      retainerOff?: RetainerOff
      retainerOn?: RetainerOnResult
      warning?: string
      message: string
    }
  | Fail
> {
  const input = withCoercedLines(raw)
  const read = await load(ctx, input.id)
  const verdict = await scheduleUpdateVerdict(ctx, input)
  if (!("statement" in verdict)) return verdict
  const issuer = await issuerOf(ctx, (read as ScheduleRow).issuer_profile_id)
  const now = await today(ctx, issuer)
  if (!now.ok) return now.error
  const claimed = await claimRow(ctx, input.id)
  if ("status" in claimed) return claimed
  const current = claimed.row
  // What was checked is what is claimed: a change made in between is never written over.
  if (current.version !== (read as ScheduleRow).version) return changedMeanwhile(current.id)

  const {
    id: _id,
    status: wanted,
    expected_version: _expected,
    terms_month: _termsMonth,
    billsOtherStatementId: _statementId,
    ...patch
  } = input
  const next = merged(standing(current), patch)
  const data: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) data[k] = v
  // The statement the schedule bills on from here: the one the call named, kept for this schedule,
  // or the one it holds while its customer is unchanged. A new customer clears the old one.
  // (Checked by scheduleUpdateVerdict above, on the version claimed here.)
  const held = heldStatement(current, patch)
  const said = verdict.statement
  if (said && said.id !== held) {
    Object.assign(data, statementColumns(said))
    await useStatement(ctx, said, current.id, current.id)
  } else if (
    !said &&
    !held &&
    (current as { bills_other_than_stripe?: string | null }).bills_other_than_stripe
  ) {
    Object.assign(data, statementColumns(null))
  }
  if (patch.lines)
    data.lines = patch.lines.map((l) => ({ ...l, line_kind: l.line_kind ?? "service" }))
  // A retainer's new terms apply from the next month, as dated terms: this month and any earlier
  // month not invoiced yet keep theirs. A signed renewal that starts later keeps its own first
  // month. Turning the retainer off is such a change too: the run starts with the first month after.
  // A schedule that never started has no month to keep.
  const thisM = monthOf(now.date)
  const nextM = nextMonth(thisM)
  const wasRetainer = isRetainerOn(current)
  const isRetainer = isRetainerSchedule(next)
  // Its columns are the terms of a retainer's first months, so they never move once it had some.
  const hasMonths = isRetainerSchedule(current)
  // The first month its terms change from: the next one, or the first it bills after that.
  const changeM = isRetainerOn(current) ? firstRetainerMonth(current, nextM) : nextM
  const inForce = termsForMonth(current, changeM)
  const touched = TERM_FIELDS.some((k) => data[k] !== undefined)
  const notStarted = current.status === "draft" && retainerTermsOf(current).length === 0
  const newLines = data.lines as ScheduleLineInput[] | undefined
  let termsFrom: string | null = null
  let off: (RetainerOff & { covered: CoveredMonth | null }) | null = null
  let again: "from" | "stays" | null = null
  let startM = nextM
  let onRun: MonthOnRun | null = null
  let signedGone: RetainerTerms | null = null
  const strip = (...keys: string[]) => {
    for (const k of keys) delete data[k]
  }
  if (wasRetainer && isRetainer && touched && !notStarted) {
    const after = merged(inForce, data as Partial<ScheduleFields>)
    strip(...TERM_FIELDS)
    if (termsSignature(after) !== termsSignature(inForce)) {
      Object.assign(data, withTermsFrom(current, changeM, after))
      termsFrom = changeM
    }
  } else if (isRetainer && !hasMonths) {
    // A schedule made a retainer during a month keeps that month on the run, on its own lines, and
    // every month the run already holds: the retainer bills from the first month after. Terms left
    // from an earlier time as a retainer are over.
    onRun = await lastMonthOnRun(ctx, current.id, thisM)
    if (onRun) startM = nextMonth(onRun.month)
    data.retainer_from = startM
    data.retainer_terms = null
    data.retainer_renewal = null
    if (newLines !== undefined && !notStarted) {
      Object.assign(data, withTermsFrom({}, startM, { ...next, lines: newLines }))
      strip("lines")
    }
  } else if (isRetainer && !wasRetainer) {
    // A retainer again: from the first month the run does not hold yet, the next one unless it
    // drafted further. The months before it was not off for yet stay its own.
    onRun = await lastMonthOnRun(ctx, current.id, thisM)
    if (onRun) startM = nextMonth(onRun.month)
    const kept = retainerTermsOf(current).filter((t) => t.from < startM)
    const before = { ...current, retainer_terms: kept, retainer_renewal: null }
    again = isRetainerMonth(before, startM) ? "stays" : "from"
    const moves = data.retainer_project_id !== undefined && lastRetainerMonth(current) === null
    strip(...TERM_FIELDS, ...(moves ? [] : ["retainer_project_id"]))
    // The signed terms the turn-off dropped: those that start later come back, and those that
    // would be in force by then are kept when the lines are still theirs.
    const dropped = droppedTermsOf(current)
    const later = dropped.filter((t) => t.from > startM)
    const due = dropped.filter((t) => t.from <= startM).at(-1) ?? null
    const keepsDue = due !== null && linesSignature(due.lines) === linesSignature(next.lines)
    if (due && !keepsDue) signedGone = due
    const signed = keepsDue ? due : (kept.filter((t) => !t.off).at(-1) ?? null)
    const all = { ...before, retainer_terms: [...kept, ...later] }
    Object.assign(
      data,
      !keepsDue && termsSignature(next) === termsSignature(termsForMonth(before, startM))
        ? { retainer_terms: all.retainer_terms, retainer_renewal: null }
        : withTermsFrom(all, startM, next, signed),
    )
  } else if (wasRetainer && !isRetainer && current.status === "draft") {
    // Never started: a plain schedule, with the lines in force.
    if (newLines === undefined) data.lines = inForce.lines
    data.retainer_from = null
    data.retainer_terms = null
    data.retainer_renewal = null
  } else if (wasRetainer && !isRetainer) {
    const start = await firstRunMonth(ctx, current, thisM)
    strip(...TERM_FIELDS, "retainer_project_id")
    // The run bills the lines in force the month it starts, never those a renewal replaced.
    Object.assign(
      data,
      withRetainerOff(current, start.from, newLines ?? termsForMonth(current, start.from).lines),
    )
    off = turnedOff(current, { ...current, ...data } as ScheduleRow, start)
  } else if (hasMonths && !wasRetainer) {
    // Off already: only the lines the run bills change.
    strip(...TERM_FIELDS, "retainer_project_id")
    if (newLines !== undefined) Object.assign(data, withPlainLines(current, thisM, newLines))
  }
  // Ended while on: its months to come end as at a turn-off, so the running month and any earlier
  // one not invoiced yet stay on their card.
  if (wanted === "ended" && isRetainer && hasMonths && current.status !== "draft") {
    const ending = { ...current, ...data } as ScheduleRow
    const start = await firstRunMonth(ctx, ending, thisM)
    Object.assign(
      data,
      withRetainerOff(ending, start.from, termsForMonth(ending, start.from).lines),
    )
    off = turnedOff(ending, { ...ending, ...data } as ScheduleRow, start)
  }
  if (off?.last_month) data.retainer_kept_project = current.retainer_project_id
  if (data.retainer_terms !== undefined) {
    const applied = appliedRenewalsOf(current)
    if (applied.length > 0) data.retainer_agreements = applied
  }

  // Who turned automatic issuing on is the person who decided it: the approver of an agent's
  // request, or the person who clicked.
  if (patch.issue_mode && patch.issue_mode !== current.issue_mode) {
    if (patch.issue_mode === "auto") {
      data.auto_enabled_by = ctx.approval?.approvalDeciderId ?? (await ctx.getUserId())
      data.auto_enabled_at = now.date
    } else {
      data.auto_enabled_by = null
      data.auto_enabled_at = null
    }
  }

  let status = current.status
  const stored = () => ({ ...current, ...data }) as ScheduleRow
  if (wanted === "ended") {
    status = "ended"
    data.next_issue_on = null
    data.next_draft_on = null
  } else if (wanted === "active" && current.status !== "active") {
    status = "active"
    data.paused_until = null
    Object.assign(data, await runDatesFrom(ctx, stored(), now.date))
  } else if (
    current.status === "active" &&
    (patch.billing_day !== undefined || patch.repeats !== undefined)
  ) {
    Object.assign(data, await runDatesFrom(ctx, stored(), now.date))
  } else if (off && current.status !== "draft") {
    // A month the run still owes from before the retainer keeps its day; a retainer month never does.
    const due = current.next_issue_on
    if (!due || !(await runBills(ctx, stored(), due)))
      Object.assign(data, await runDatesFrom(ctx, stored(), due && due > now.date ? due : now.date))
  }
  data.status = status
  data.version = current.version + 1
  if (!(await writeVersion(ctx, { token: claimed.token, version: current.version }, data)))
    return changedMeanwhile(current.id)
  await announceScheduleChange(ctx, current.id, current.version + 1)
  // The next month's timebox follows its terms: this month keeps its own. Ending a retainer
  // removes its months to come (the derived rows are the signal projects reads).
  let retainerNote = ""
  const after = next
  const row = stored()
  const keptMonth = lastRetainerMonth(row)
  if (status === "ended" && hasMonths && !wasRetainer && !off) {
    // Off already: only its earlier months are left, on the card.
    if (keptMonth) retainerNote = keptText("The retainer is off", keptMonth)
  } else if (isRetainer || wasRetainer) {
    const target = {
      id: current.id,
      retainer_project_id: after.retainer_project_id ?? current.retainer_project_id ?? null,
    }
    if (status === "ended" || !isRetainer) {
      const from = off ? off.run_from : nextM
      await writeRetainerTimeboxes(ctx, target, [from > nextM ? from : nextM], null)
      retainerNote = off
        ? offText(row, off, thisM, status)
        : ` Its months after this one are taken off the project.`
    } else {
      const firstM = firstRetainerMonth(row, nextM)
      const later = retainerTermsOf(row).find((t) => t.from > firstM)
      if (again)
        retainerNote =
          (again === "stays"
            ? " It stays a retainer: no month to come goes to the month-end run."
            : ` It is a retainer again from ${startM}; the month-end run still bills the months before it was off for.`) +
          onRunText(onRun) +
          (signedGone
            ? ` ${signedGone.agreement_number ?? signedGone.agreement_id} (signed from ${signedGone.from}) no longer applies: the terms saved now replace it.`
            : "") +
          (later?.agreement_number
            ? ` From ${later.from} the signed terms of ${later.agreement_number} apply.`
            : "")
      else if (!wasRetainer)
        retainerNote =
          ` It is a retainer from ${startM}; the month-end run still bills the months before, on their own lines.` +
          onRunText(onRun)
      else if (termsFrom)
        retainerNote =
          ` New retainer terms apply from ${termsFrom}; this month and earlier months not invoiced yet keep their hours, fee, overage rate and rollover.` +
          (later
            ? ` From ${later.from} the terms of ${later.agreement_number ?? "the later change"} apply.`
            : "")
      else if (touched && notStarted)
        retainerNote = " It has not started, so its terms apply from its first month."
      if (
        patch.retainer_minutes !== undefined ||
        patch.retainer_project_id !== undefined ||
        wanted === "active"
      ) {
        const minutes = Number(termsForMonth(row, firstM).retainer_minutes)
        const wrote = await writeRetainerTimeboxes(ctx, target, [firstM], minutes)
        retainerNote +=
          wrote.length > 0
            ? ` The project's ${firstM} timebox is ${hoursText(minutes)}.`
            : ` The project's timebox for ${firstM} is added by the daily roll.`
      }
    }
    if (status !== "ended" && isRetainer && after.covers === "period_ahead")
      retainerNote += ` ${PREPAID_WARNING}`
  }
  // Ending reaches the month-end run already drafted as a pause does: its rows not issued yet are
  // left out, so approving the run issues nothing more for it. A row billing a period whose work
  // was already delivered (billsDeliveredPeriod) stays in the run: ending stops what comes next.
  const ending =
    status === "ended"
      ? await leaveOutOpenRows(ctx, current.id, SCHEDULE_ENDED, {
          keep: (item) =>
            billsDeliveredPeriod(current as unknown as Record<string, unknown>, item, now.date),
        })
      : { leftOut: 0, kept: 0 }
  const leftOut = ending.leftOut
  const issueMode = String(data.issue_mode ?? current.issue_mode)
  const nextIssueOn =
    (data.next_issue_on as string | null | undefined) ??
    (status === "ended" ? null : (current.next_issue_on ?? null))
  // A retainer month has no issue day: it is invoiced from its card.
  const onCards = isRetainer && (!nextIssueOn || isRetainerMonth(row, monthOf(nextIssueOn)))
  return {
    status: "completed",
    id: current.id,
    version: current.version + 1,
    issueMode,
    scheduleStatus: status,
    nextIssueOn,
    ...(off && status !== "ended"
      ? {
          retainerOff: {
            last_month: off.last_month,
            run_from: off.run_from,
            dropped: off.dropped,
          },
        }
      : {}),
    ...(status !== "ended" && isRetainer && !wasRetainer
      ? {
          retainerOn: {
            from: startM,
            on_run: onRun?.month ?? null,
            gone: signedGone
              ? {
                  agreement_number: String(signedGone.agreement_number ?? signedGone.agreement_id),
                  from: signedGone.from,
                }
              : null,
          },
        }
      : {}),
    message:
      `Schedule ${current.id} changed to version ${current.version + 1}. ` +
      (status === "ended"
        ? (hasMonths && keptMonth
            ? "It has ended: its month-end run bills nothing more."
            : "It has ended and bills nothing more.") +
          (ending.kept > 0
            ? ` Its row in the open month-end run bills a period already under way, so it stays in the run and issues with it; take it out with drafts_discard if it should not.`
            : "") +
          (leftOut > 0
            ? ` Its row in the open month-end run is left out (note "${SCHEDULE_ENDED}"), so approving the run does not issue it; drafts_update with put_back puts it back, and it then issues with the run.`
            : "")
        : (isRetainer && wasRetainer) || onCards
          ? "Each month is invoiced from the project's planned vs done card; drafts already made keep their amounts."
          : `${nextIssueText(row, status, nextIssueOn)}; drafts already made keep their amounts.`) +
      retainerNote,
    ...(status !== "ended" && isRetainer && after.covers === "period_ahead"
      ? { warning: PREPAID_WARNING }
      : {}),
  }
}

/** When the schedule's next invoice issues, as it stands: never a day it will not issue on. */
function nextIssueText(row: ScheduleRow, status: string, nextIssueOn: string | null): string {
  if (nextIssueOn && row.ends_on && row.ends_on < periodStart(row.repeats, nextIssueOn))
    return `It ends on ${row.ends_on}, before the next invoice its run would issue`
  if (status === "paused")
    return `It is paused: nothing issues until it is resumed, and then from ${nextIssueOn ?? "its next billing day"} on at the earliest`
  return `Its next invoice issues on ${nextIssueOn ?? "no date"}`
}

/** What a turn-off did: the last retainer month, the run's first, and the renewals it dropped. */
function turnedOff(
  before: ScheduleRow,
  after: ScheduleRow,
  start: { from: string; covered: CoveredMonth | null },
): RetainerOff & { covered: CoveredMonth | null } {
  return {
    last_month: lastRetainerMonth(after),
    run_from: retainerOffFrom(after) ?? start.from,
    dropped: retainerTermsOf(before)
      .filter((t) => t.from > start.from && t.agreement_number && !t.off && !t.carried)
      .map((t) => ({ agreement_number: String(t.agreement_number), from: t.from })),
    covered: start.covered,
  }
}

/** A month the run already holds is billed there: said, since no card adds its hours. */
function onRunText(onRun: MonthOnRun | null): string {
  if (!onRun) return ""
  const doc = onRun.number ? `invoice ${onRun.number}` : onRun.draft ? "its draft" : "its invoice"
  return ` The month-end run already holds ${onRun.month} (${doc}), so that period is billed by the run, with no hours above it.`
}

/** The months that stay on the project's card, with the last of them. */
function keptText(what: string, last: string): string {
  return ` ${what}: its last retainer month is ${last}. That month and any earlier one not invoiced yet stay on the project's planned vs done card, with their own hours, fee and overage.`
}

/** What turning a retainer off, or ending it, means month by month. */
function offText(
  row: ScheduleRow,
  off: RetainerOff & { covered: CoveredMonth | null },
  thisMonth: string,
  status: string,
): string {
  const parts: string[] = []
  const ended = status === "ended"
  if (off.last_month === null)
    parts.push(
      `The retainer ${ended ? "has ended" : "is off"} before its first month: no month is billed from the project's card.`,
    )
  else
    parts.push(
      keptText(ended ? "The retainer has ended" : "The retainer is off", off.last_month).trim(),
    )
  if (off.covered)
    parts.push(
      `${off.covered.month} stays a retainer month because its ${off.covered.by}${off.covered.number ? ` ${off.covered.number}` : ""} is already made.`,
    )
  if (off.last_month !== null && !ended)
    parts.push(
      off.run_from > thisMonth
        ? `The month-end run starts with ${off.run_from}.`
        : "The month-end run goes on billing the months after it.",
    )
  if (off.dropped.length > 0)
    parts.push(
      `${off.dropped.map((d) => `${d.agreement_number} (signed from ${d.from})`).join(" and ")} no longer applies${ended ? "" : `: the run bills the lines of ${off.run_from}`}.`,
    )
  if (off.last_month !== null)
    parts.push(`Its months from ${off.run_from} on are taken off the project.`)
  const months = retainerTermsOf(row)
  return months.length > 0 ? ` ${parts.join(" ")}` : ""
}

// retainer_terms_renew

export interface RetainerTermsRenewInput {
  projectId: string
  agreementId: string
  agreementNumber: string
  /** The renewal's first day (`YYYY-MM-DD`): its terms apply from that month, at the earliest the next. */
  startsOn: string
  /** Included minutes a month. */
  minutes: number
  /** The monthly fee excl. VAT, in minor units, as a decimal string. */
  feeMinor: string | number
  /** The hourly rate above the included hours, in minor units; the schedule's own when absent. */
  overageRateMinor?: string | number | null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DAY = /^\d{4}-\d{2}-\d{2}$/
const MINOR = /^\d{1,15}$/

/** The old fee line with its new price; an hours figure in its wording follows the new hours. */
function renewedLine(
  line: ScheduleLineInput,
  feeMinor: number,
  minutes: number,
): ScheduleLineInput {
  const hours = Math.round((minutes / 60) * 100) / 100
  const description = String(line.description).replace(
    /\b\d+(?:[.,]\d+)?(\s*(?:h|hours?|heures?)\b)/i,
    `${hours}$1`,
  )
  return { ...line, description, qty: 1, unit_price_minor: feeMinor }
}

/**
 * A retainer renewed by a signed agreement (agreements' call, as the person who approved its
 * send): the new included hours, fee and overage rate join the dated terms of the project's
 * retainer schedule, which every month from the renewal's first one is billed on
 * (`termsForMonth`); the months before keep theirs, so no month is billed twice or on two sets of
 * terms. Terms dated from its first month or later are replaced. The first renewed month's timebox
 * is written now when it is the next month; later ones come with the daily roll. The same
 * agreement again changes nothing.
 */
export async function retainerTermsRenew(ctx: RecurringCtx, input: RetainerTermsRenewInput) {
  const fee = String(input.feeMinor ?? "")
  const rate =
    input.overageRateMinor === undefined || input.overageRateMinor === null
      ? null
      : String(input.overageRateMinor)
  if (
    !UUID.test(String(input.projectId)) ||
    !UUID.test(String(input.agreementId)) ||
    !DAY.test(String(input.startsOn)) ||
    !(Number.isInteger(input.minutes) && input.minutes > 0) ||
    !MINOR.test(fee) ||
    Number(fee) <= 0 ||
    (rate !== null && !MINOR.test(rate))
  )
    return fail(
      "invalid_input",
      "A renewal takes the project, the agreement, its first day (YYYY-MM-DD), the included minutes a month above zero and the monthly fee in minor units. Nothing was changed.",
    )
  const refused = await retainerScopeRefusal(ctx, { retainer_minutes: input.minutes })
  if (refused) return refused
  const rows = (
    (await ctx.db.findMany(ENTITY, {
      where: { retainer_project_id: input.projectId },
      limit: 20,
    })) as unknown[]
  )
    .map(normalize)
    .filter((r) => r.status !== "ended" && isRetainerOn(r))
  const found = rows[0]
  if (!found || rows.length > 1)
    return fail(
      "no_retainer_schedule",
      found
        ? `Project ${input.projectId} has ${rows.length} retainer schedules, so ${input.agreementNumber} renewed none of them. Nothing was changed; set the new terms on the right schedule with recurring_schedule_update.`
        : `Project ${input.projectId} has no retainer schedule, so ${input.agreementNumber} has no retainer to renew. Nothing was changed.`,
    )
  const issuer = await issuerOf(ctx, found.issuer_profile_id)
  const now = await today(ctx, issuer)
  if (!now.ok) return now.error
  // A signature is never lost to a change saved at the same moment: it is taken again on what the
  // schedule holds then.
  for (let attempt = 0; attempt < 3; attempt++) {
    const claimed = await claimRow(ctx, found.id)
    if ("status" in claimed) return claimed
    const done = await renewOn(ctx, input, issuer, now.date, claimed)
    if (done) return done
  }
  return changedMeanwhile(found.id)
}

/** The renewal on the schedule as claimed; null when another change was written meanwhile. */
async function renewOn(
  ctx: RecurringCtx,
  input: RetainerTermsRenewInput,
  issuer: IssuerFacts,
  day: string,
  claimed: { token: string; row: ScheduleRow },
) {
  const current = claimed.row
  if (current.status === "ended" || !isRetainerOn(current))
    return fail(
      "no_retainer_schedule",
      `Schedule ${current.id} is no longer a retainer, so ${input.agreementNumber} has no retainer to renew. Nothing was changed.`,
    )
  const fee = String(input.feeMinor)
  const rate =
    input.overageRateMinor === undefined || input.overageRateMinor === null
      ? null
      : String(input.overageRateMinor)
  const next = nextMonth(monthOf(day))
  const asked = monthOf(input.startsOn)
  // Never a month the run holds between two times as a retainer.
  const from = firstRetainerMonth(current, asked > next ? asked : next)
  const entries = retainerTermsOf(current)
  // Every renewal it took, the ones a later agreement replaced too: a replay never brings one back.
  const applied = appliedRenewalsOf(current)
  const signed = applied.find((t) => t.agreement_id === input.agreementId)
  if (signed)
    return {
      status: "completed" as const,
      scheduleId: current.id,
      from: signed.from,
      unchanged: true,
      message: `${input.agreementNumber} already renewed retainer schedule ${current.id} from ${signed.from}${
        entries.some((t) => t.agreement_id === input.agreementId)
          ? ""
          : ", and later terms replaced it since"
      }. Nothing changed.`,
    }

  // The terms it renews: those of its first month without it. A renewal signed earlier for that
  // month or later is the one it replaces, so it is not read.
  const dated = (list: RetainerTerms[]): ScheduleRow => ({
    ...current,
    retainer_terms: list,
    retainer_renewal: null,
  })
  const base = termsForMonth(
    dated(entries.filter((t) => t.from < from || !t.agreement_id || t.carried)),
    from,
  )
  const before = termsForMonth(dated(entries), previousMonth(from))
  if (base.lines.length !== 1)
    return fail(
      "fee_lines_ambiguous",
      `Retainer schedule ${current.id} bills ${base.lines.length} fee lines, so ${input.agreementNumber}'s fee cannot replace one of them. Nothing was changed; set the new terms with recurring_schedule_update.`,
    )
  const renewal: RetainerTerms = {
    from,
    agreement_id: input.agreementId,
    agreement_number: input.agreementNumber,
    retainer_minutes: input.minutes,
    retainer_overage_rate_minor: rate ?? String(base.retainer_overage_rate_minor ?? 0),
    retainer_rollover: base.retainer_rollover === "next" ? "next" : "none",
    lines: [renewedLine(base.lines[0] as ScheduleLineInput, Number(fee), input.minutes)],
  }
  const data: Record<string, unknown> = {
    retainer_terms: [...entries.filter((t) => t.from < from), renewal],
    retainer_renewal: null,
    retainer_agreements: [
      ...applied,
      { agreement_id: input.agreementId, agreement_number: input.agreementNumber, from },
    ],
  }
  data.version = current.version + 1
  if (!(await writeVersion(ctx, { token: claimed.token, version: current.version }, data)))
    return null
  await announceScheduleChange(ctx, current.id, current.version + 1)
  const wrote =
    from === next
      ? await writeRetainerTimeboxes(
          ctx,
          { id: current.id, retainer_project_id: current.retainer_project_id ?? null },
          [from],
          input.minutes,
        )
      : []
  const currency = String((issuer as { default_currency?: string }).default_currency ?? "EUR")
  const oldFee = before.lines.reduce(
    (a, l) => a + Math.round(Number(l.qty) * Number(l.unit_price_minor)),
    0,
  )
  return {
    status: "completed" as const,
    scheduleId: current.id,
    from,
    version: current.version + 1,
    message:
      `${input.agreementNumber} renewed retainer schedule ${current.id}: from ${from}, ${hoursText(input.minutes)} included and ${formatMoneyMinor(fee, currency)} a month` +
      `${rate !== null ? `, ${formatMoneyMinor(rate, currency)} an hour above them` : ""}. ` +
      `Earlier months keep their own terms (${previousMonth(from)}: ${before.retainer_minutes ? `${hoursText(Number(before.retainer_minutes))} and ` : "on the month-end run, "}${formatMoneyMinor(oldFee, currency)}). ` +
      (wrote.length > 0
        ? `The project's ${from} timebox is ${hoursText(input.minutes)}.`
        : `The project's timebox for ${from} is written by the daily roll.`),
  }
}

export async function recurringSchedulePause(
  ctx: RecurringCtx,
  input: { id: string; until?: string | null },
  checkOnly = false,
): Promise<
  | {
      status: "completed"
      id: string
      scheduleStatus: "paused"
      until: string | null
      unchanged?: true
      message: string
    }
  | Fail
> {
  const row = await load(ctx, input.id)
  if ("status" in row && row.status === "error") return row as Fail
  const current = row as ScheduleRow
  if (current.status === "ended") {
    return fail("schedule_ended", `Schedule ${current.id} has ended, so there is nothing to pause.`)
  }
  if (current.status === "paused") {
    return {
      status: "completed",
      id: current.id,
      scheduleStatus: "paused",
      until: current.paused_until ?? null,
      unchanged: true,
      message:
        `Schedule ${current.id} was already paused${current.paused_until ? ` until ${current.paused_until}` : ""}; nothing was changed. ` +
        "To change the date, resume it with recurring_schedule_update status active and pause it again.",
    }
  }
  if (current.status !== "active") {
    return fail(
      "schedule_not_started",
      `Schedule ${current.id} is a draft and bills nothing yet, so there is nothing to pause.`,
    )
  }
  if (input.until) {
    const issuer = await issuerOf(ctx, current.issuer_profile_id)
    const now = await today(ctx, issuer)
    if (!now.ok) return now.error
    if (!isCivilDate(input.until) || input.until <= now.date) {
      return fail(
        "invalid_until",
        `until must be a date after today (${now.date}), written YYYY-MM-DD. Nothing was paused.`,
      )
    }
  }
  if (checkOnly) {
    return {
      status: "completed",
      id: current.id,
      scheduleStatus: "paused",
      until: input.until ?? null,
      message: "Checked; nothing was written.",
    }
  }
  // Written on the version it holds: a change saved meanwhile is kept, and its version never lowered.
  let version: number | null = null
  for (let attempt = 0; attempt < 3 && version === null; attempt++) {
    const claimed = await claimRow(ctx, input.id)
    if ("status" in claimed) return claimed
    if (claimed.row.status !== "active") return changedMeanwhile(current.id)
    const paused = {
      status: "paused",
      paused_until: input.until ?? null,
      version: claimed.row.version + 1,
    }
    if (await writeVersion(ctx, { token: claimed.token, version: claimed.row.version }, paused))
      version = paused.version
  }
  if (version === null) return changedMeanwhile(current.id)
  await announceScheduleChange(ctx, current.id, version)
  // A paused retainer takes its months to come off the project; resuming writes them again.
  if (isRetainerOn(current) && !checkOnly) {
    const issuer = await issuerOf(ctx, current.issuer_profile_id)
    const now = await today(ctx, issuer)
    if (now?.ok) await writeRetainerTimeboxes(ctx, current, [nextMonth(monthOf(now.date))], null)
  }
  const { leftOut } = await leaveOutOpenRows(ctx, current.id, SCHEDULE_PAUSED)
  const runNote =
    leftOut > 0
      ? ` Its row in the open month-end run is left out (note "${SCHEDULE_PAUSED}"), so approving the run does not issue it; resuming does not put it back (drafts_update with put_back does, and the row then issues with the run even while the schedule is paused).`
      : ""
  return {
    status: "completed",
    id: current.id,
    scheduleStatus: "paused",
    until: input.until ?? null,
    message:
      (input.until
        ? `Schedule ${current.id} is paused until ${input.until}. No draft is made while it is paused, and the days inside the pause are not billed afterwards.`
        : `Schedule ${current.id} is paused and bills nothing until someone resumes it with recurring_schedule_update status active.`) +
      runNote,
  }
}

/**
 * The schedules that get a draft on `today`. A paused schedule whose `until` has come is resumed
 * first, from today: every billing day inside the pause is skipped, so nothing is back-billed.
 */
export async function draftCandidates(
  ctx: RecurringCtx,
  todayDate: string,
): Promise<ScheduleRow[]> {
  const paused = (
    (await ctx.db.findMany(ENTITY, { where: { status: "paused" } })) as unknown[]
  ).map(normalize)
  for (const s of paused) {
    if (!s.paused_until || s.paused_until > todayDate) continue
    // On what it holds now: a change saved meanwhile keeps its version, and the next hour resumes it.
    const claimed = await claimRow(ctx, s.id)
    if ("status" in claimed) continue
    const { token, row } = claimed
    if (row.status !== "paused" || !row.paused_until || row.paused_until > todayDate) continue
    await writeVersion(
      ctx,
      { token, version: row.version },
      {
        status: "active",
        paused_until: null,
        version: row.version + 1,
        ...(await runDatesFrom(ctx, row, todayDate)),
      },
    )
  }
  const active = (
    (await ctx.db.findMany(ENTITY, { where: { status: "active" } })) as unknown[]
  ).map(normalize)
  return active.filter((s) => isDueForDraft(s, todayDate))
}

/** The month after this one where the issuer is; UTC's when the zone cannot be read. */
async function nextTermsMonth(ctx: RecurringCtx, issuerId: string): Promise<string> {
  try {
    const now = await today(ctx, await issuerOf(ctx, issuerId))
    if (now.ok) return nextMonth(monthOf(now.date))
  } catch {
    // A zone nobody can read never hides the list.
  }
  return nextMonth(monthOf(new Date().toISOString()))
}

export async function recurringList(
  ctx: RecurringCtx,
  input: { id?: string; status?: string; company_id?: string; limit?: number; cursor?: string },
): Promise<{ rows: ScheduleRow[]; nextCursor: string | null; nextRun: string | null }> {
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), 200)
  const offset = input.cursor && /^\d+$/.test(input.cursor) ? Number(input.cursor) : 0
  const companyId = input.company_id?.trim()
  const id = input.id?.trim()
  // A malformed id matches nothing rather than failing the read on the uuid column.
  if (companyId && !UUID.test(companyId)) return { rows: [], nextCursor: null, nextRun: null }
  if (id && !UUID.test(id)) return { rows: [], nextCursor: null, nextRun: null }
  const found = (await ctx.db.findMany(ENTITY, {
    where: {
      ...(id ? { id } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(companyId ? { company_id: companyId } : {}),
    },
    orderBy: { next_issue_on: "asc" },
    limit: limit + 1,
    offset,
  })) as unknown[]
  // The free-text `notes` stay out of the list: a row names its schedule, dates and amounts only.
  // A retainer's hours, rate, rollover and lines are those of the next month in its issuer's zone,
  // the ones a change made now replaces, with the month they are for and the dated terms. A draft
  // that has none takes a change at once, so it names no month.
  const months = new Map<string, string>()
  const rows: ScheduleRow[] = []
  for (const r of found.slice(0, limit)) {
    const {
      notes: _notes,
      retainer_terms: _terms,
      retainer_renewal: _renewal,
      retainer_agreements: _agreements,
      retainer_kept_project: _kept,
      edit_claim: _token,
      ...row
    } = normalize(r)
    if (!isRetainerSchedule(row)) {
      rows.push(row as ScheduleRow)
      continue
    }
    const stored = normalize(r)
    // A retainer that was turned off is the plain schedule its run bills, with its last month.
    const runFrom = retainerOffFrom(stored)
    if (runFrom !== null) {
      const plain = standing(stored)
      rows.push({
        ...(row as ScheduleRow),
        retainer_project_id: null,
        retainer_minutes: null,
        retainer_overage_rate_minor: null,
        retainer_rollover: plain.retainer_rollover,
        lines: plain.lines,
        retainer_until: lastRetainerMonth(stored),
        // Ended: no run bills it any more.
        ...(stored.status === "ended" ? {} : { retainer_run_from: runFrom }),
      })
      continue
    }
    const nextM =
      months.get(row.issuer_profile_id) ?? (await nextTermsMonth(ctx, row.issuer_profile_id))
    months.set(row.issuer_profile_id, nextM)
    const month = firstRetainerMonth(stored, nextM)
    const terms = termsForMonth(stored, month)
    rows.push({
      ...(row as ScheduleRow),
      retainer_minutes: terms.retainer_minutes,
      retainer_overage_rate_minor: terms.retainer_overage_rate_minor,
      retainer_rollover: terms.retainer_rollover,
      lines: terms.lines,
      ...(stored.status === "draft" && retainerTermsOf(stored).length === 0
        ? {}
        : { retainer_terms_month: month }),
      retainer_terms: retainerTermsOf(stored),
    })
  }
  const first = (await ctx.db.findMany(ENTITY, {
    where: { status: "active" },
    orderBy: { next_issue_on: "asc" },
    limit: 1,
  })) as unknown[]
  return {
    rows,
    nextCursor: found.length > limit ? String(offset + limit) : null,
    nextRun: first[0] ? (normalize(first[0]).next_issue_on ?? null) : null,
  }
}
