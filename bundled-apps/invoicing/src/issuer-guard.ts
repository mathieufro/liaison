// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The issuer guard: one customer, one issuer. A customer who pays a live Stripe subscription is
// invoiced from Stripe (by Stripe, or by Liaison from Stripe's own invoices), so a Liaison invoice
// or schedule made by hand for them would bill the same service twice. Every path that makes a
// Liaison invoice for a named customer asks here first, in its preflight AND its handler, so a
// call that skips the preflight is still refused:
//   invoice_issue, invoice_create_and_issue, drafts_create (invoice), drafts_update (buyer change),
//   recurring_schedule_create, recurring_schedule_update, and a month-end row (its state and the
//   issue of the row itself), so a schedule made before Stripe was connected stops at its next run.
// Shopify orders, credit notes and quotes never ask.
//
// The answer comes from the Stripe app's mirror (`stripe:billing_status_for_counterparty`), which
// also matches Stripe customers not yet linked to a contact by the customer's exact email, and
// says "unavailable" until the connection is connected and its customers and subscriptions are
// fully imported. Unavailable refuses: a mirror that is still importing would say "none".
//
// Invoicing's card stream row is not trusted when it is missing: the Stripe app is asked, and its
// answer decides. Stripe not connected, or the app turned off or absent, passes. Connected with no
// row (a lost connection event): the row is made and the customer is checked as usual. Stripe
// cannot be asked: unavailable, and nothing issues for that customer.
//
// What else the invoice bills, when it is not the subscription, is a PERSON's statement, never an
// agent's: a person types it in Invoicing (`bills_other_statement_create`, hidden from agents and
// refused while an agent acts), it is stored with their user id, and the issuing calls name it by
// id (`billsOtherStatementId`). It must be about the same customer. A call that leans on it is
// decided by a person (its preflight answers `noAutoApprove`). An agent's own text, an approved
// card (the agent wrote it) or an org's auto-approve rule never stand in for it, and the refusal
// is never turned into an approval card: it says what happened and that the person states it in
// Invoicing. A schedule keeps the statement it was saved with, and its month-end rows read it.
import { statementProblem } from "./bills-other"
import type { ErrorEnvelope, MutationsCtx } from "./mutations/shared"
import { ensureCardStreams, type StreamsCtx, stripeConnected } from "./streams"

export interface GuardCtx {
  db: MutationsCtx["db"]
  executeTool?: MutationsCtx["executeTool"]
  approval?: MutationsCtx["approval"] | null
  turn?: { get(): Promise<unknown> }
}

/** A person's stored statement of what else is billed (`bills_other_statements`). */
export interface SavedStatement {
  statement: string
  stated_by: string
}

export interface GuardInput {
  contactId?: string | null
  companyId?: string | null
  emails?: Array<string | null | undefined>
  /** The id of a person's statement (`bills_other_statement_create`), named by the call. */
  statementId?: unknown
  /** The statement a schedule was saved with (its month-end rows), already a person's. */
  saved?: SavedStatement | null
}

export type GuardVerdict =
  | {
      ok: true
      calls: number
      billsOther: string | null
      /** It passed only on a person's statement: the call is a person's to decide. */
      reliesOnStatement?: true
      /** The person who made that statement. */
      statedBy?: string
    }
  | { ok: false; calls: number; error: ErrorEnvelope; reason: string }

/** The reason a month-end row shows when the guard holds it. */
export const BILLED_BY_STRIPE = "Billed by Stripe"
export const STRIPE_UNREACHABLE = "Stripe could not be checked"

/**
 * The kernel's typed answers that mean the Stripe app bills nothing for this org: absent
 * (`tool_not_found`) or turned Off by an admin (`app_disabled`). Any other refusal, including
 * an app state that could not be read, is a check that failed.
 */
const STRIPE_NOT_BILLING = new Set(["tool_not_found", "app_disabled"])

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const STATEMENTS = "bills_other_statements"

const refusal = (code: string, message: string, next?: string): ErrorEnvelope => ({
  status: "error",
  error: next
    ? { code, message: `${message} Next step: ${next}`, body: { next } }
    : { code, message },
})

/** The facts of the turn this call runs in; unreadable reads as an agent acting (fail closed). */
async function actingAgent(ctx: GuardCtx): Promise<string | null> {
  if (!ctx.turn) return "unknown"
  try {
    const raw: unknown = await ctx.turn.get()
    const t = (typeof raw === "string" ? JSON.parse(raw) : raw) as {
      agentId?: string | null
    } | null
    return t?.agentId ?? null
  } catch {
    return "unknown"
  }
}

const NEXT_PERSON =
  'tell the person that Stripe already bills this customer. If this invoice bills something other than the subscription, only the person can say what: they open Invoicing, write it in "Also bills" on the invoice or schedule and issue it there. You cannot write it for them.'

/**
 * `bills_other_statement_create` (hidden from agents): a person, on their own click, says what an
 * invoice for this customer bills besides the Stripe subscription. Refused while an agent acts or
 * on an approved card (an agent's words). The text follows the one rule the editors use.
 */
export async function billsOtherStatementCreate(
  ctx: GuardCtx & { getUserId(): Promise<string> },
  input: {
    contact_id?: string | null
    company_id?: string | null
    email?: string | null
    statement?: string
  },
): Promise<{ status: "completed"; statement_id: string } | ErrorEnvelope> {
  if (ctx.approval || (await actingAgent(ctx)) !== null) {
    return refusal(
      "person_only",
      "Only a person can say what else an invoice bills besides a Stripe subscription, in Invoicing; nothing was saved.",
      NEXT_PERSON,
    )
  }
  const contactId = input.contact_id && UUID.test(input.contact_id) ? input.contact_id : null
  const companyId = input.company_id && UUID.test(input.company_id) ? input.company_id : null
  const email =
    typeof input.email === "string" && input.email.includes("@")
      ? input.email.trim().toLowerCase()
      : null
  if (!contactId && !companyId && !email)
    return refusal(
      "invalid_params",
      "Name the customer (a contact, a company or an email); nothing was saved.",
    )
  const problem = statementProblem(input.statement)
  if (problem) return refusal("invalid_statement", `${problem} Nothing was saved.`)
  const row = (await ctx.db.insert(STATEMENTS, {
    contact_id: contactId,
    company_id: companyId,
    email,
    statement: String(input.statement).trim(),
    stated_by: await ctx.getUserId(),
  })) as { id: string }
  return { status: "completed", statement_id: row.id }
}

/** The person's statement the call names, when it is about this customer; else null. */
export async function statementFor(
  ctx: GuardCtx,
  id: unknown,
  who: { contactId: string | null; companyId: string | null; emails: string[] },
): Promise<SavedStatement | null> {
  if (typeof id !== "string" || !UUID.test(id)) return null
  const row = (await ctx.db.findOne(STATEMENTS, id)) as Record<string, unknown> | null
  if (!row || typeof row.stated_by !== "string" || !row.stated_by) return null
  if (statementProblem(row.statement as string | null)) return null
  const same =
    (who.contactId !== null && row.contact_id === who.contactId) ||
    (who.companyId !== null && row.company_id === who.companyId) ||
    (typeof row.email === "string" && who.emails.includes(row.email.toLowerCase()))
  return same ? { statement: String(row.statement), stated_by: row.stated_by } : null
}

/** Card stream rows for every issuer profile, connected. A write that fails (a read-only stage) leaves the verdict unchanged. */
async function healCardStreams(ctx: GuardCtx): Promise<void> {
  try {
    await ensureCardStreams(ctx as unknown as StreamsCtx, true)
  } catch {
    // Made by the next call that may write.
  }
}

interface BillingStatus {
  connected?: boolean
  live?: boolean | null
  unavailable?: boolean
  reason?: string
  subscriptions?: Array<{ id: string; plan?: string }>
}

export async function checkIssuerGuard(ctx: GuardCtx, input: GuardInput): Promise<GuardVerdict> {
  const contactId = input.contactId && UUID.test(input.contactId) ? input.contactId : null
  const companyId = input.companyId && UUID.test(input.companyId) ? input.companyId : null
  const given = (input.emails ?? []).filter(
    (e): e is string => typeof e === "string" && e.includes("@"),
  )
  if (!contactId && !companyId && given.length === 0)
    return { ok: true, calls: 0, billsOther: null }
  // A card stream row says Stripe is connected; a missing row proves nothing (the connection event
  // may have been lost), so Stripe is asked either way and its own answer decides.
  const rowSaysConnected = await stripeConnected(ctx)
  const emails = [
    ...new Set(
      [...given, ...(await contactEmails(ctx, contactId))].map((e) => e.trim().toLowerCase()),
    ),
  ]
  if (!ctx.executeTool) {
    if (!rowSaysConnected) return { ok: true, calls: 0, billsOther: null }
    return {
      ok: false,
      calls: 0,
      reason: STRIPE_UNREACHABLE,
      error: refusal(
        "subscription_check_unavailable",
        "Stripe is connected but could not be asked whether this customer pays a subscription, so nothing was issued or saved. Try again in a few minutes.",
      ),
    }
  }
  let status: BillingStatus | null = null
  let failure = ""
  try {
    const env = await ctx.executeTool("stripe:billing_status_for_counterparty", {
      ...(contactId ? { contactId } : {}),
      ...(companyId ? { companyId } : {}),
      ...(emails.length ? { emails: emails.slice(0, 20) } : {}),
    })
    if (env.status === "completed") status = (env.result ?? null) as BillingStatus | null
    // The Stripe app is absent, or installed and turned off for this org: nothing bills from it.
    else if (env.status === "error" && STRIPE_NOT_BILLING.has(env.error.code))
      return { ok: true, calls: 1, billsOther: null }
    else failure = env.status === "error" ? env.error.message : "it asked for an approval"
  } catch (err) {
    failure = err instanceof Error ? err.message : String(err)
  }
  if (status && status.connected === false) return { ok: true, calls: 1, billsOther: null }
  // Stripe is connected but invoicing held no card stream: make it now (undecided until a person
  // picks), so the settings and the issuing paths see it from here on. The answer applies either way.
  if (status && !rowSaysConnected) await healCardStreams(ctx)
  if (!status || status.unavailable === true || typeof status.live !== "boolean") {
    const why = status?.reason || failure || "no answer"
    return {
      ok: false,
      calls: 1,
      reason: STRIPE_UNREACHABLE,
      error: refusal(
        "subscription_check_unavailable",
        `${rowSaysConnected || status ? "Stripe is connected but cannot say yet" : "Liaison could not ask Stripe whether it is connected and"} whether this customer pays a subscription (${why}), so nothing was issued or saved. Try again in a few minutes.`,
      ),
    }
  }
  if (!status.live) return { ok: true, calls: 1, billsOther: null }
  const subs = (status.subscriptions ?? [])
    .map((s) => (s.plan ? `${s.id} (${s.plan})` : s.id))
    .join(", ")
  const said =
    input.saved && !statementProblem(input.saved.statement) && input.saved.stated_by
      ? input.saved
      : await statementFor(ctx, input.statementId, { contactId, companyId, emails })
  if (said)
    return {
      ok: true,
      calls: 1,
      billsOther: said.statement,
      reliesOnStatement: true,
      statedBy: said.stated_by,
    }
  return {
    ok: false,
    calls: 1,
    reason: BILLED_BY_STRIPE,
    error: refusal(
      "subscription_stream_conflict",
      `This customer pays the live Stripe subscription ${subs}, which already invoices them, so nothing was issued or saved.`,
      NEXT_PERSON,
    ),
  }
}

/** The contact's emails as the kernel knows them, from its identifiers only (the guard also matches unlinked Stripe customers by email): a read that does not mark the turn as having read outside text. */
export async function contactEmails(
  ctx: GuardCtx,
  contactId: string | null | undefined,
): Promise<string[]> {
  if (!contactId || !UUID.test(contactId) || !ctx.executeTool) return []
  try {
    const env = await ctx.executeTool("kernel:contacts_identity", { contactId })
    if (env.status !== "completed") return []
    const e = (env.result as { contact?: { email?: unknown } } | null)?.contact?.email
    return typeof e === "string" && e.includes("@") ? [e] : []
  } catch {
    return []
  }
}
