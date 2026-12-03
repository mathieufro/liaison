// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The issuer guard: one customer, one issuer. A customer who pays a live Stripe subscription is
// invoiced from Stripe (by Stripe, or by Liaison from Stripe's own invoices), so a Liaison invoice
// or schedule made by hand for them would bill the same service twice. Every path that makes a
// Liaison invoice for a named customer asks here first, in its preflight AND its handler, so a
// call that skips the preflight is still refused:
//   invoice_issue, invoice_create_and_issue, drafts_create (invoice), drafts_update (buyer change),
//   recurring_schedule_create, recurring_schedule_update, and a month-end row (its state and the
//   issue of the row itself), so a schedule made before Stripe was connected stops at its next run,
//   and documents_convert_to_invoice (a quote or proforma turned into an invoice).
// Credit notes and quotes never ask. A Shopify order passes only when Shopify confirms it (below).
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
// refused unless a person is behind the turn with no agent acting, over MCP or not), it is stored
// with their user id, and the issuing calls name it by id (`billsOtherStatementId`). A statement is
// made for one thing (`made_for` an invoice or a schedule, `target_id` the draft, quote or schedule,
// or none for one not saved yet) and is checked, every time, against the customer the call bills
// (contact, company or email). It is used once: an issue marks it used, and a draft or a schedule
// it was named on holds it for itself. A schedule's statement stays good for that schedule while
// its customer is the one it was stated for; changing the customer clears it. A call that leans on
// it is decided by a person (its preflight answers `noAutoApprove`), and every card that leans on it
// shows its words and its author. An agent's own text, an approved card or an org's auto-approve
// rule never stand in for it, and the refusal is never turned into an approval card: it says what
// happened and that the person states it in Invoicing.
//
// A Shopify order is its own sale and passes, but only an order Shopify itself confirms
// (`shopify:orders_get`) for this customer: an order id typed on a draft proves nothing.
import { statementProblem } from "./bills-other"
import type { IssueBatchOp } from "./issue"
import type { ErrorEnvelope, MutationsCtx } from "./mutations/shared"
import { ensureCardStreams, type StreamsCtx, stripeConnected } from "./streams"

export interface GuardCtx {
  db: MutationsCtx["db"]
  executeTool?: MutationsCtx["executeTool"]
  approval?: MutationsCtx["approval"] | null
  turn?: { get(): Promise<unknown> }
}

/** What a statement was made for: an invoice (a draft, a quote to convert, one not saved yet) or a schedule. */
export type StatementKind = "invoice" | "schedule"

/** The thing a call bills: its kind and id (null for one not saved yet). */
export interface StatementTarget {
  kind: StatementKind
  id: string | null
}

/** A person's statement a call may lean on (`bills_other_statements`). */
export interface UsableStatement {
  id: string
  statement: string
  stated_by: string
}

export interface GuardInput {
  contactId?: string | null
  companyId?: string | null
  emails?: Array<string | null | undefined>
  /** The id of a person's statement (`bills_other_statement_create`), named by the call. */
  statementId?: unknown
  /** What the call bills, which the statement must have been made for. None: no statement counts. */
  target?: StatementTarget | null
  /** Named none: the statement the target holds (made for this draft or quote) counts. */
  orHeld?: boolean
  /** The Shopify order the invoice is for, when it says so: it passes only if Shopify confirms it. */
  shopifyOrderId?: unknown
}

export type GuardVerdict =
  | {
      ok: true
      calls: number
      billsOther: string | null
      /** It passed only on a person's statement: the call is a person's to decide. */
      reliesOnStatement?: true
      /** That statement. */
      statement?: UsableStatement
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

/**
 * Whether a PERSON makes this call, on their own click: the kernel says the call is a click in the
 * interface reaching this tool directly (origin `human-ui`), no agent acts in it and it is not over
 * MCP, and it is no approved card (an agent's words). A person's chat turn, a job, a routine, a
 * webhook, another app's call or a turn that cannot be read is no person's click.
 */
export async function personActs(ctx: GuardCtx): Promise<boolean> {
  if (ctx.approval || !ctx.turn) return false
  try {
    const raw: unknown = await ctx.turn.get()
    const t = (typeof raw === "string" ? JSON.parse(raw) : raw) as {
      agentId?: string | null
      origin?: string
      viaMcp?: boolean
    } | null
    return !!t && t.origin === "human-ui" && (t.agentId ?? null) === null && t.viaMcp !== true
  } catch {
    return false
  }
}

/** The next step every refusal of this guard gives: only the person says what else it bills. */
export const NEXT_PERSON =
  'tell the person that Stripe already bills this customer. If this invoice, quote or month-end row bills something other than the subscription, only the person can say what: they open it in Invoicing (the invoice, the quote, the month-end run or the schedule), write it in "Also bills" and go on from there. You cannot write it for them.'

/**
 * `bills_other_statement_create` (hidden from agents): a person, on their own click, says what an
 * invoice or a schedule for this customer bills besides the Stripe subscription. `made_for` says
 * which, and `target_id` the draft, quote or schedule it is for (none for one not saved yet).
 * Refused unless a person acts (personActs). The text follows the one rule the editors use.
 */
export async function billsOtherStatementCreate(
  ctx: GuardCtx & { getUserId(): Promise<string> },
  input: {
    contact_id?: string | null
    company_id?: string | null
    email?: string | null
    statement?: string
    made_for?: string
    target_id?: string | null
  },
): Promise<{ status: "completed"; statement_id: string } | ErrorEnvelope> {
  if (!(await personActs(ctx))) {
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
  const madeFor = input.made_for
  if (madeFor !== "invoice" && madeFor !== "schedule")
    return refusal(
      "invalid_params",
      "Say what the statement is for: made_for is invoice or schedule; nothing was saved.",
    )
  let targetId: string | null = null
  if (input.target_id !== undefined && input.target_id !== null && input.target_id !== "") {
    const found =
      UUID.test(input.target_id) &&
      (await ctx.db.findOne(
        madeFor === "schedule" ? "recurring_schedules" : "documents",
        input.target_id,
      ))
    if (!found)
      return refusal(
        "not_found",
        `No ${madeFor === "schedule" ? "schedule" : "document"} ${input.target_id} to state this for; nothing was saved.`,
      )
    targetId = input.target_id
  }
  const problem = statementProblem(input.statement)
  if (problem) return refusal("invalid_statement", `${problem} Nothing was saved.`)
  const row = (await ctx.db.insert(STATEMENTS, {
    contact_id: contactId,
    company_id: companyId,
    email,
    statement: String(input.statement).trim(),
    stated_by: await ctx.getUserId(),
    made_for: madeFor,
    target_id: targetId,
  })) as { id: string }
  return { status: "completed", statement_id: row.id }
}

type StatementRow = Record<string, unknown>

/** The reads a statement lookup needs: any store that finds rows (a read tool's too). */
interface StatementReader {
  db: {
    findOne(entity: string, id: string): Promise<unknown | null>
    findMany(
      entity: string,
      opts?: {
        where?: Record<string, unknown>
        orderBy?: Record<string, "asc" | "desc">
        limit?: number
      },
    ): Promise<unknown[]>
  }
}

async function statementRow(ctx: StatementReader, id: unknown): Promise<StatementRow | null> {
  if (typeof id !== "string" || !UUID.test(id)) return null
  const row = (await ctx.db.findOne(STATEMENTS, id)) as StatementRow | null
  if (!row || typeof row.stated_by !== "string" || !row.stated_by) return null
  if (statementProblem(row.statement as string | null)) return null
  return row
}

/**
 * The person's statement the call names, when it may be used here: about this customer, made for
 * this kind of thing and bound to this one (or to none yet), and not used already. A schedule's
 * statement stays good for its own schedule. Else null.
 */
export async function statementFor(
  ctx: GuardCtx,
  id: unknown,
  who: { contactId: string | null; companyId: string | null; emails: string[] },
  target: StatementTarget | null | undefined,
): Promise<UsableStatement | null> {
  if (!target) return null
  const row = await statementRow(ctx, id)
  if (!row || row.made_for !== target.kind) return null
  const bound = typeof row.target_id === "string" && row.target_id ? row.target_id : null
  if (bound !== null && bound !== target.id) return null
  // Used once: only a schedule keeps using the statement it was saved with.
  if (row.used_at && !(target.kind === "schedule" && bound !== null)) return null
  const emails = who.emails.map((e) => e.trim().toLowerCase())
  const same =
    (who.contactId !== null && row.contact_id === who.contactId) ||
    (who.companyId !== null && row.company_id === who.companyId) ||
    (typeof row.email === "string" && emails.includes(row.email.toLowerCase()))
  return same
    ? {
        id: String(row.id ?? id),
        statement: String(row.statement),
        stated_by: String(row.stated_by),
      }
    : null
}

/** Hold a statement for the draft or schedule it was named on (no other may use it from here). */
export async function bindStatement(
  ctx: Pick<GuardCtx, "db">,
  statement: UsableStatement,
  targetId: string,
): Promise<void> {
  await ctx.db.update(STATEMENTS, statement.id, { target_id: targetId })
}

/**
 * Claims a person's statement for one use, in one conditional write (`used_at` still empty), so
 * two issues racing on it cannot both use it. A schedule's statement already bound to that schedule
 * stays good for it. False when another use came first. `used_for` is recorded with the claim, or
 * by the commit that issues the invoice (`issueOnStatement`).
 */
async function claimStatement(
  ctx: Pick<GuardCtx, "db">,
  statement: UsableStatement,
  targetId: string | null,
  usedFor: string | null,
): Promise<string | null> {
  const usedAt = new Date().toISOString()
  const row = (await ctx.db.findOne(STATEMENTS, statement.id)) as StatementRow | null
  if (!row) return null
  const data = {
    used_at: usedAt,
    used_for: usedFor,
    ...(targetId !== null ? { target_id: targetId } : {}),
  }
  if (row.made_for === "schedule" && targetId !== null && row.target_id === targetId) {
    await ctx.db.update(STATEMENTS, statement.id, data)
    return usedAt
  }
  if (row.used_at) return null
  // This call's token, then one conditional write on it: of two racing claims only the last token
  // written can match, and only while the statement is still unused.
  const token = crypto.randomUUID()
  await ctx.db.update(STATEMENTS, statement.id, { use_claim: token })
  const { count } = await ctx.db.updateMany(STATEMENTS, {
    where: { use_claim: token, used_at: null },
    data: { ...data, use_claim: null },
  })
  return count === 1 ? usedAt : null
}

/** Marks the statement used for this target and this record; false when another use came first. */
export async function useStatement(
  ctx: Pick<GuardCtx, "db">,
  statement: UsableStatement,
  targetId: string,
  usedFor: string,
): Promise<boolean> {
  return (await claimStatement(ctx, statement, targetId, usedFor)) !== null
}

/**
 * Runs an issue that leans on a person's statement: the statement is claimed first (a second issue
 * naming it at the same moment is refused and issues nothing), then recorded as used for the
 * invoice IN THE COMMIT that issues it (`issue` appends `useWith` to its `commit_with`). It is
 * given back only when that commit did not land: a failure after it (the audit event, the PDF)
 * leaves the invoice issued and the statement used, and the error surfaces as usual. A run killed
 * between the claim and the commit leaves the statement claimed with no invoice (`used_for` empty):
 * nothing reuses it, and the person states it again. No statement: the issue just runs.
 */
export async function issueOnStatement<T>(
  ctx: Pick<GuardCtx, "db">,
  statement: UsableStatement | null | undefined,
  targetId: string | null,
  issue: (useWith: IssueBatchOp[]) => Promise<T>,
  issuedId: (result: T) => string | null,
): Promise<T | ErrorEnvelope> {
  if (!statement) return issue([])
  // Claimed as it stands (its target unchanged), so giving it back leaves it as the person made it.
  const usedAt = await claimStatement(ctx, statement, null, null)
  if (usedAt === null)
    return refusal(
      "subscription_stream_conflict",
      `The person's statement ${statement.id} was used by another invoice at the same moment, so nothing was issued.`,
      NEXT_PERSON,
    )
  const useWith: IssueBatchOp[] = [
    {
      update: STATEMENTS,
      id: statement.id,
      data: { used_for: { $ref: "document" }, target_id: targetId ?? { $ref: "document" } },
      expect: { minRows: 1, maxRows: 1 },
    },
  ]
  // Only this claim holds it until the issue settles, so giving it back is a plain write; an
  // invoice committed on it (`used_for` set in that commit) keeps it used.
  const giveBackUnlessIssued = async () => {
    const row = (await ctx.db.findOne(STATEMENTS, statement.id)) as StatementRow | null
    if (row?.used_for) return
    await ctx.db.update(STATEMENTS, statement.id, { used_at: null, used_for: null })
  }
  let result: T
  try {
    result = await issue(useWith)
  } catch (err) {
    await giveBackUnlessIssued()
    throw err
  }
  if (!issuedId(result)) await giveBackUnlessIssued()
  return result
}

/** The statement still held by a draft (named on it when it was made or changed), if any. */
export async function draftStatementId(
  ctx: StatementReader,
  draftId: string,
): Promise<string | null> {
  if (!UUID.test(draftId)) return null
  const rows = (await ctx.db.findMany(STATEMENTS, {
    where: { made_for: "invoice", target_id: draftId },
    limit: 20,
  })) as StatementRow[]
  const open = rows.find((r) => !r.used_at)
  return open ? String(open.id) : null
}

/** A statement as a card shows it: its words and who wrote them (never checked here: display only). */
export async function statementForCard(
  ctx: StatementReader,
  id: unknown,
): Promise<{ id: string; statement: string; stated_by: string } | null> {
  const row = await statementRow(ctx, id)
  return row
    ? {
        id: String(row.id ?? id),
        statement: String(row.statement),
        stated_by: String(row.stated_by),
      }
    : null
}

/**
 * A card's context read with the statement it leans on (`bills_other_statement`): the one the call
 * names, else the one the draft or quote `heldBy` holds. A read that is no object is left as is.
 */
export async function withCardStatement<T>(
  ctx: StatementReader,
  result: T,
  named: unknown,
  heldBy?: string | null,
): Promise<T> {
  if (!result || typeof result !== "object" || Array.isArray(result)) return result
  const id = named || (heldBy ? await draftStatementId(ctx, heldBy) : null)
  const statement = id ? await statementForCard(ctx, id) : null
  return statement ? { ...result, bills_other_statement: statement } : result
}

/**
 * Whether Shopify itself confirms this order (`shopify:orders_get`, by its exact gid) for this
 * customer: the order's email is one of `emails`, the customer's emails as Liaison holds them (never
 * an email the call names). An id typed on a draft that Shopify does not confirm, an order of
 * someone else, and an order or a customer with no email to compare are no Shopify sale.
 */
export async function knownShopifyOrder(
  ctx: GuardCtx,
  orderId: unknown,
  emails: string[],
): Promise<boolean> {
  const id =
    typeof orderId === "string" || typeof orderId === "number"
      ? String(orderId)
          .trim()
          .replace(/^gid:\/\/shopify\/Order\//, "")
      : ""
  if (!/^[0-9]{1,20}$/.test(id) || !ctx.executeTool) return false
  try {
    const env = await ctx.executeTool("shopify:orders_get", { id: `gid://shopify/Order/${id}` })
    if (env.status !== "completed" || !env.result || typeof env.result !== "object") return false
    const o = env.result as Record<string, unknown>
    const attrs = (o.attributes ?? {}) as Record<string, unknown>
    const got = String(o.id ?? attrs.id ?? "").replace(/^gid:\/\/shopify\/Order\//, "")
    if (got !== id) return false
    const customer = (o.customer ?? {}) as Record<string, unknown>
    const orderEmail = [o.email, attrs.email, customer.email].find(
      (e): e is string => typeof e === "string" && e.includes("@"),
    )
    if (!orderEmail || emails.length === 0) return false
    return emails.some((e) => e.trim().toLowerCase() === orderEmail.trim().toLowerCase())
  } catch {
    return false
  }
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
  const stored = await contactEmails(ctx, contactId)
  const emails = [...new Set([...given, ...stored].map((e) => e.trim().toLowerCase()))]
  // Who a Shopify order must belong to: the contact's own email as Liaison holds it. A call that
  // names only an email bills that email, so the order is matched to it; with a contact or a
  // company, an email the call names proves nothing (it could be anyone's).
  const identityEmails = contactId || companyId ? stored : given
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
  // A Shopify order Shopify confirms for this customer is its own sale, whatever Stripe says.
  const shopifySale = async () =>
    input.shopifyOrderId !== undefined &&
    input.shopifyOrderId !== null &&
    input.shopifyOrderId !== "" &&
    (await knownShopifyOrder(ctx, input.shopifyOrderId, identityEmails))
  if (!status || status.unavailable === true || typeof status.live !== "boolean") {
    if (await shopifySale()) return { ok: true, calls: 1, billsOther: null }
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
  // A person's statement, checked against this customer and this target every time.
  const named =
    input.statementId ||
    (input.orHeld && input.target?.id ? await draftStatementId(ctx, input.target.id) : null)
  const said = await statementFor(ctx, named, { contactId, companyId, emails }, input.target)
  if (said)
    return {
      ok: true,
      calls: 1,
      billsOther: said.statement,
      reliesOnStatement: true,
      statement: said,
      statedBy: said.stated_by,
    }
  if (await shopifySale()) return { ok: true, calls: 1, billsOther: null }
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
