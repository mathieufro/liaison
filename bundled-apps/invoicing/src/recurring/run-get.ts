// SPDX-License-Identifier: FSL-1.1-ALv2
//
// One month-end run as a person or an agent reads it: its state and dates, and each row with its
// draft id, amounts, account manager, latest change and flags, so a change is made on the right
// draft with the draft tools.
import type { ErrorEnvelope } from "../mutations/shared"
import { AMOUNT_CHECK } from "./flags"
import { updatedAtOf } from "./restage"
import {
  approvalStatus,
  cardOf,
  dayOf,
  draftLines,
  draftTotals,
  jsonOf,
  type Row,
  type RunCtx,
  rowAmounts,
  runItems,
} from "./run-card"

export interface RunRow {
  item_id: string
  draft_id: string | null
  document_id: string
  state: string
  /** The state in words a person reads (an agent relays this, never `state`). */
  state_label: string
  customer: string | null
  account_manager: string | null
  net_minor: string
  vat_minor: string
  total_minor: string
  currency: string
  number: string | null
  /** The number, or when it comes: a draft has none yet and never reads "null". */
  number_label: string
  /** The invoice's due date, operation type and service period, as it would issue. */
  due_at: string | null
  operation_category: string | null
  period_start: string | null
  period_end: string | null
  updated_at: string | null
  latest_change: Record<string, unknown> | null
  flags: string[]
  failure: unknown
  /** Where the issued invoice stands with the e-invoicing platform, its collection report and payment. */
  einvoice_state: string | null
  collection_state: string | null
  payment_status: string | null
  /** An address an agent found for a row that has none, which a person uses; only on such a row. */
  fix_suggestion?: Record<string, unknown>
}

/**
 * A schedule edited after its row was drafted never moves the row: the row says so, and its own
 * edit changes this month if someone wants that too. A "from now on" written from this row is not
 * such a change.
 */
function scheduleMoved(item: Row, schedule: Row | null): string[] {
  if (!schedule || item.schedule_version === null || item.schedule_version === undefined) return []
  if (item.state === "issued" || item.state === "left_out") return []
  const patch = jsonOf<Row | null>(item.schedule_patch, null)
  const own = patch?.written === true ? Number(patch.written_version) : null
  const now = Number(schedule.version ?? 1)
  return now > Number(item.schedule_version) && now !== own
    ? ["The schedule changed after this draft"]
    : []
}

/** A late run whose card a person rejected: nothing asks again until a row changes. */
async function lateCardRejected(ctx: RunCtx, run: Row): Promise<boolean> {
  const card = run.status === "late" ? cardOf(run) : null
  return card !== null && (await approvalStatus(ctx, card)) === "denied"
}

/** A card staged for the run and not yet decided: the run still waits for it. */
function cardWaiting(run: Row, rows: readonly { state: string }[]): boolean {
  const id = run.approval_request_id
  if (typeof id !== "string" || id === "" || id === "staging") return false
  if (run.status === "late")
    return rows.some((r) => r.state === "ready" || r.state === "waiting_reapproval")
  return run.status === "drafted" || rows.some((r) => r.state === "waiting_reapproval")
}

const RUN_STATUS_LABEL: Record<string, string> = {
  drafted: "Drafted, waiting for approval",
  rejected: "Rejected, asks again on its issue day",
  approved: "Approved, not issued yet",
  issuing: "Approved and issuing",
  partial: "Issued in part: some rows could not be issued",
  issued: "Issued",
  nothing_to_issue: "Closed with nothing to issue",
  late: "Late: its last issue day passed, waiting for approval",
}

/** A run's status in words. */
export function runStatusLabel(status: unknown): string {
  return RUN_STATUS_LABEL[String(status)] ?? String(status).replace(/_/g, " ")
}

/** A row's state in words, with the day an approved row issues. */
export function rowStateLabel(state: string, issueOn: string | null): string {
  switch (state) {
    case "ready":
      return "Ready, waiting for approval"
    case "needs_fix":
      return "Needs a fix before it can be approved"
    case "approved":
      return issueOn ? `Approved, issues on ${issueOn}` : "Approved, not issued yet"
    case "waiting_reapproval":
      return "Changed after approval, waiting for a new approval"
    case "failed":
      return "Could not be issued, still a draft"
    case "issued":
      return "Issued"
    case "left_out":
      return "Taken out of this run"
    default:
      return state.replace(/_/g, " ")
  }
}

/** A row's number, or when it gets one. */
export function rowNumberLabel(
  number: string | null,
  state: string,
  issueOn: string | null,
): string {
  if (number) return number
  if (state === "left_out") return "No number: taken out of this run"
  if (state === "needs_fix") return "Not numbered yet: none until it is fixed and approved"
  return issueOn
    ? `Not numbered yet: it takes its number when it issues, on ${issueOn} or later`
    : "Not numbered yet: it takes its number when it issues"
}

function suggestionOf(item: Row): { fix_suggestion?: Record<string, unknown> } {
  const found = jsonOf<Record<string, unknown> | null>(item.fix_suggestion, null)
  return found && typeof found === "object" ? { fix_suggestion: found } : {}
}

export async function recurringRunGet(
  ctx: RunCtx,
  input: { run_id?: string },
): Promise<{ status: "completed"; run: Row; rows: RunRow[]; message: string } | ErrorEnvelope> {
  let run: Row | null = null
  if (input.run_id) run = (await ctx.db.findOne("recurring_runs", input.run_id)) as Row | null
  else
    run =
      (
        (await ctx.db.findMany("recurring_runs", {
          orderBy: { issue_on: "desc" },
          limit: 1,
        })) as Row[]
      )[0] ?? null
  if (!run) {
    return {
      status: "error",
      error: {
        code: "run_not_found",
        message: input.run_id
          ? `No month-end run ${input.run_id}.`
          : "No month-end run exists yet.",
      },
    }
  }
  const issuer = run.issuer_profile_id
    ? ((await ctx.db.findOne("issuer_profiles", String(run.issuer_profile_id))) as Row | null)
    : null
  const rows: RunRow[] = []
  const issueOn = dayOf(run.issue_on)
  for (const item of await runItems(ctx, String(run.id))) {
    const doc = (await ctx.db.findOne("documents", String(item.document_id))) as Row | null
    const schedule = item.schedule_id
      ? ((await ctx.db.findOne("recurring_schedules", String(item.schedule_id))) as Row | null)
      : null
    const lines = doc ? await draftLines(ctx, String(doc.id)) : []
    const t = !doc
      ? { net: 0n, vat: 0n, total: 0n }
      : doc.status === "draft"
        ? await rowAmounts(ctx, doc, lines, issuer)
        : draftTotals(lines)
    const log = jsonOf<Array<Record<string, unknown>>>(doc?.lifecycle_log, [])
    const number = (item.issued_number as string | null) ?? (doc?.number as string | null) ?? null
    rows.push({
      item_id: String(item.id),
      draft_id: doc && doc.status === "draft" ? String(doc.id) : null,
      document_id: String(item.document_id),
      state: String(item.state),
      state_label: rowStateLabel(String(item.state), issueOn),
      customer: (doc?.counterparty_name as string | null) ?? null,
      account_manager: (schedule?.created_by as string | null) ?? null,
      net_minor: t.net.toString(),
      vat_minor: t.vat.toString(),
      total_minor: t.total.toString(),
      currency: String(doc?.currency ?? "EUR"),
      number,
      number_label: rowNumberLabel(number, String(item.state), issueOn),
      due_at: dayOf(doc?.due_at),
      operation_category: (doc?.operation_category as string | null) ?? null,
      period_start: dayOf(doc?.service_period_start) ?? dayOf(item.period_start),
      period_end: dayOf(doc?.service_period_end) ?? dayOf(item.period_end),
      updated_at: doc ? updatedAtOf(doc) : null,
      latest_change: log.length > 0 ? (log[log.length - 1] ?? null) : null,
      flags: [
        ...(typeof item.note === "string" && item.note ? item.note.split(" · ") : []),
        ...scheduleMoved(item, schedule),
      ],
      failure: item.failure ?? null,
      einvoice_state: (doc?.einvoice_state as string | null) ?? null,
      collection_state: (doc?.collection_state as string | null) ?? null,
      payment_status: (doc?.payment_status as string | null) ?? null,
      ...suggestionOf(item),
    })
  }
  const rejected = await lateCardRejected(ctx, run)
  const runOut: Row = {
    id: String(run.id),
    status: run.status,
    status_label: runStatusLabel(run.status),
    issue_on: dayOf(run.issue_on),
    latest_issue_on: dayOf(run.latest_issue_on),
    period: run.period_label,
    approved_by: run.approved_by ?? null,
    approved_at: run.approved_at ?? null,
    auto: run.auto === true,
    approval_request_id: run.approval_request_id ?? null,
    timezone: (issuer?.timezone as string | null) ?? null,
    ...(rejected ? { card_rejected: true } : {}),
  }
  const far = rows.filter(
    (r) =>
      r.state !== "issued" &&
      r.state !== "left_out" &&
      r.flags.some((f) => f.startsWith(AMOUNT_CHECK)),
  )
  return {
    status: "completed",
    run: runOut,
    rows,
    message:
      `Run ${String(run.id)} for ${String(run.period_label)}: ${runStatusLabel(run.status)}, ${rows.length} row${rows.length === 1 ? "" : "s"}. Change a row with drafts_update on its draft_id. Tell a person each row by its customer, state_label and number_label, never by an id or a raw state.` +
      (far.length > 0
        ? ` ${far.length} row${far.length === 1 ? " bills" : "s bill"} far from the last invoice of ${far.length === 1 ? "its" : "their"} schedule (${far
            .slice(0, 3)
            .map((r) => r.customer ?? r.item_id)
            .join(
              ", ",
            )}${far.length > 3 ? ", ..." : ""}). The "Check the amount" flag names what was billed last time: check it with a person before the card is approved.`
        : "") +
      (rejected
        ? " Its late card was rejected, so nothing asks again by itself: a change of a row, or a row taken out, does."
        : "") +
      (!rejected && cardWaiting(run, rows)
        ? ` Its card (approval ${String(run.approval_request_id)}) waits for a person, who approves or rejects it on the card; no tool approves it.`
        : ""),
  }
}
