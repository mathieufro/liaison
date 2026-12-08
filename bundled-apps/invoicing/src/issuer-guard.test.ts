// SPDX-License-Identifier: FSL-1.1-ALv2
//
// One customer, one issuer. Each path that makes a Liaison invoice for a named customer asks the
// Stripe app's mirror whether a live subscription already bills them, in its preflight and in its
// handler, through the Stripe app's own read (its mirror in memory here). A mirror that cannot
// answer yet refuses; Stripe never connected asks nothing; Shopify orders, credit notes and quotes
// never ask.
import { describe, expect, test } from "bun:test"
import { MemDb } from "../../stripe/src/mem-db.testkit"
import { billingStatusForCounterparty } from "../../stripe/src/tools/routes"
import { statementProblem } from "./bills-other"
import { documentCardContextHandler } from "./handlers"
import type { CivilTime } from "./issue-date"
import {
  BILLED_BY_STRIPE,
  billsOtherStatementCreate,
  checkIssuerGuard,
  NEXT_PERSON,
  STRIPE_UNREACHABLE,
  useStatement,
} from "./issuer-guard"
import {
  documentsConvertLocal,
  documentsConvertToInvoice,
  documentsConvertToInvoicePreflight,
} from "./mutations/convert-to-invoice"
import {
  draftsCreatePreflight,
  draftsCreateTool,
  draftsUpdatePreflight,
  draftsUpdateTool,
} from "./mutations/drafts"
import {
  invoiceCreateAndIssue,
  invoiceCreateAndIssuePreflight,
  invoiceIssue,
  invoiceIssuePreflight,
} from "./mutations/invoice-issue"
import { recurringItemIssue } from "./recurring/issue-job"
import { rowIssuerHold, runItemState } from "./recurring/item-state"
import { weekdayOf } from "./recurring/schedule"
import {
  checkScheduleCreate,
  checkScheduleUpdate,
  recurringScheduleCreate,
  recurringSchedulePause,
  recurringScheduleUpdate,
  recurringScheduleUpdatePreflight,
} from "./recurring/tools"
import { stripeDocumentRef } from "./streams"
import {
  summarizeConvertToInvoice,
  summarizeDraftCreate,
  summarizeDraftUpdate,
  summarizeInvoiceCreateAndIssue,
  summarizeInvoiceIssue,
  summarizeRecurringScheduleCreate,
  summarizeRecurringScheduleUpdate,
} from "./summarizers"
import { createMockDb } from "./test-db"

type Obj = Record<string, any>
const ISSUER = "11111111-1111-4111-8111-111111111111"
const PAYER = "22222222-2222-4222-8222-222222222222"
const OTHER = "33333333-3333-4333-8333-333333333333"
const DRAFT = "44444444-4444-4444-8444-444444444444"
const SCHEDULE = "55555555-5555-4555-8555-555555555555"
const ITEM = "66666666-6666-4666-8666-666666666666"
const RUN = "77777777-7777-4777-8777-777777777777"

/** The Stripe app's mirror: connected and imported unless told otherwise, one live subscription. */
function stripeMirror(
  opts: {
    state?: string
    customers?: string
    subscriptions?: string
    linked?: boolean
    permissions?: unknown
  } = {},
) {
  const db = new MemDb()
  db.seed("install_metadata", [
    { state: opts.state ?? "connected", permissions: opts.permissions ?? null },
  ])
  db.seed("sync_state", [
    { resource: "customers", status: opts.customers ?? "done" },
    { resource: "subscriptions", status: opts.subscriptions ?? "done" },
  ])
  db.seed("stripe_customers", [
    {
      stripe_id: "cus_payer",
      email: "Billing@Payer.example",
      ...(opts.linked === false ? {} : { contact_id: PAYER }),
    },
  ])
  db.seed("stripe_subscriptions", [
    { stripe_id: "sub_group", customer_id: "cus_payer", status: "active", plan_name: "Group plan" },
  ])
  return db
}

function civilOf(date: string, zone: string, hour = 9): CivilTime {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number]
  return { date, year: y, month: m, day: d, hour, minute: 0, weekday: weekdayOf(date), zone }
}

interface WorldOpts {
  connected?: boolean | "no_row"
  mirror?: MemDb
  agent?: boolean
  approved?: boolean
  stripeOff?: boolean
  /** The Stripe app installed but turned Off for this org: the kernel's refusal of every call to it. */
  stripeDisabled?: boolean
  contactEmail?: string
}

/** Invoicing's store with an issuer, a card stream row, and a ctx whose cross-app calls reach the Stripe app's read. */
function world(opts: WorldOpts = {}) {
  const db = createMockDb({
    bridgeWhereOperators: true,
    seed: {
      issuer_profiles: [
        {
          id: ISSUER,
          legal_name: "Maree Logiciel SAS",
          country: "FR",
          vat_id: "FR40902000009",
          default_currency: "EUR",
          timezone: "Europe/Paris",
        },
      ],
      ...(opts.connected === "no_row"
        ? {}
        : {
            stripe_streams: [
              {
                id: "st-1",
                issuer_profile_id: ISSUER,
                issuer: "liaison",
                stripe_connected: opts.connected !== false,
              },
            ],
          }),
    },
  })
  const mirror = opts.mirror ?? stripeMirror()
  const calls: Array<{ tool: string; params: Obj }> = []
  const approvals: Obj[] = []
  const ctx: Obj = {
    db,
    approval: opts.approved
      ? { approvalRequestId: "req-1", approvalDeciderId: "person-1", toolName: "invoicing:x" }
      : null,
    getUserId: async () => "person-1",
    turn: {
      // A person's own click (what the kernel answers for the REST tool route: no run frame, so
      // no person "behind a turn", origin human-ui), or an agent acting in that person's turn.
      get: async () =>
        opts.agent
          ? { agentId: "agent-1", hasPerson: true, origin: "in-app-agent" }
          : { agentId: null, hasPerson: false, origin: "human-ui" },
    },
    time: { civil: async ({ timezone }: { timezone: string }) => civilOf("2026-11-30", timezone) },
    emit: async () => {},
    requestApproval: async (input: Obj) => {
      approvals.push(input)
      return { approval_id: `appr-${approvals.length}`, auto_approved: false }
    },
    executeTool: async (tool: string, params: Obj) => {
      calls.push({ tool, params })
      if (tool === "kernel:contacts_identity")
        return { status: "completed", result: { contact: { email: opts.contactEmail ?? null } } }
      if (tool === "stripe:billing_status_for_counterparty") {
        if (opts.stripeOff)
          return {
            status: "error",
            error: { code: "tool_not_found", message: "tool not registered" },
          }
        if (opts.stripeDisabled)
          return {
            status: "error",
            error: { code: "app_disabled", message: "This app is turned off by your admin." },
          }
        return {
          status: "completed",
          result: await billingStatusForCounterparty(params, { db: mirror as never }),
        }
      }
      return { status: "error", error: { code: "tool_not_found", message: tool } }
    },
  }
  const stripeCalls = () => calls.filter((c) => c.tool.startsWith("stripe:")).length
  return { db, ctx, calls, stripeCalls, approvals, mirror }
}

async function seedDraft(db: Obj, extra: Obj = {}) {
  await db.insert("documents", {
    id: DRAFT,
    type: "invoice",
    status: "draft",
    issuer_profile_id: ISSUER,
    counterparty_contact_id: PAYER,
    counterparty_name: "Jordan Payer",
    counterparty_email: "accounts@payer.example",
    counterparty_country: "DE",
    counterparty_address: "Hauptstrasse 1, 10115 Berlin",
    currency: "EUR",
    external_refs: {},
    lifecycle_log: [],
    ...extra,
  })
}

const counterparty = (contactId: string) => ({
  contact_id: contactId,
  legal_name: "Jordan Payer",
  address: "Hauptstrasse 1, 10115 Berlin",
  country: "DE",
  email: "accounts@payer.example",
})
const items = [
  { description: "Consulting", quantity: "1", unit_price_minor: "50000", tax_rate_bp: 2000 },
]
const code = (r: unknown) => (r as Obj)?.error?.code ?? (r as Obj)?.code
const thrownCode = async (p: Promise<unknown>) => {
  try {
    const r = await p
    return code(r) ?? (r as Obj)?.status
  } catch (err) {
    return String((err as Error).message).split(":")[0]
  }
}

describe("the issuer guard on every path that invoices a named customer", () => {
  test("a live Stripe customer is refused on each guarded tool unless a person says what else it bills, and bypassing the preflight the handler still refuses", async () => {
    const { db, ctx } = world()
    await seedDraft(db)
    // Preflight (stage time) and handler (the call itself, the preflight never run).
    expect(code(await invoiceIssuePreflight(ctx as never, { draft_id: DRAFT }))).toBe(
      "subscription_stream_conflict",
    )
    expect(code(await invoiceIssue(ctx as never, { draft_id: DRAFT }))).toBe(
      "subscription_stream_conflict",
    )
    const create = { counterparty: counterparty(PAYER), currency: "EUR", items } as never
    expect(code(await invoiceCreateAndIssuePreflight(ctx as never, create))).toBe(
      "subscription_stream_conflict",
    )
    expect(code(await invoiceCreateAndIssue(ctx as never, create))).toBe(
      "subscription_stream_conflict",
    )
    const draft = {
      type: "invoice",
      counterparty_contact_id: PAYER,
      counterparty_name: "Jordan Payer",
      counterparty_email: "accounts@payer.example",
      counterparty_country: "DE",
      items,
    } as never
    expect(code(await draftsCreatePreflight(ctx as never, draft))).toBe(
      "subscription_stream_conflict",
    )
    expect(await thrownCode(draftsCreateTool(ctx as never, draft))).toBe(
      "subscription_stream_conflict",
    )
    // drafts_update only when the buyer changes: the buyer moves to the payer.
    await seedDraft(db, {
      id: "88888888-8888-4888-8888-888888888888",
      counterparty_contact_id: OTHER,
      counterparty_email: "x@other.example",
    })
    const move = {
      draft_id: "88888888-8888-4888-8888-888888888888",
      patch: { counterparty_contact_id: PAYER },
    }
    expect(code(await draftsUpdatePreflight(ctx as never, move as never))).toBe(
      "subscription_stream_conflict",
    )
    expect(await thrownCode(draftsUpdateTool(ctx as never, move as never))).toBe(
      "subscription_stream_conflict",
    )
    const schedule = {
      issuer_profile_id: ISSUER,
      contact_id: PAYER,
      repeats: "month",
      billing_day: "last",
      lines: [{ description: "Retainer", qty: 1, unit_price_minor: 1000, vat_bp: 2000 }],
    } as never
    expect(code(await checkScheduleCreate(ctx as never, schedule))).toBe(
      "subscription_stream_conflict",
    )
    expect(code(await recurringScheduleCreate(ctx as never, schedule))).toBe(
      "subscription_stream_conflict",
    )

    // A person states in Invoicing what else it bills (no agent acting): stored with their id,
    // and the calls that name that statement go through the guard, decided by a person.
    const stated = (await billsOtherStatementCreate(ctx as never, {
      contact_id: PAYER,
      statement: "Consulting days, not the plan",
      made_for: "invoice",
    })) as Obj
    expect(stated.status).toBe("completed")
    const sid = String(stated.statement_id)
    expect((await db.findOne("bills_other_statements", sid)) as Obj).toMatchObject({
      statement: "Consulting days, not the plan",
      stated_by: "person-1",
      made_for: "invoice",
    })
    const issuePre = await invoiceIssuePreflight(ctx as never, {
      draft_id: DRAFT,
      billsOtherStatementId: sid,
    })
    expect(code(issuePre)).not.toBe("subscription_stream_conflict")
    const guarded = await checkIssuerGuard(ctx as never, {
      contactId: PAYER,
      statementId: sid,
      target: { kind: "invoice", id: null },
    })
    expect(guarded).toMatchObject({ ok: true, billsOther: "Consulting days, not the plan" })
    expect(guarded.ok && guarded.reliesOnStatement).toBe(true)
    // A schedule needs a statement made for a schedule: the invoice's one does not carry over.
    expect(
      code(
        await recurringScheduleCreate(
          ctx as never,
          { ...(schedule as Obj), billsOtherStatementId: sid } as never,
        ),
      ),
    ).toBe("subscription_stream_conflict")
    const forSchedule = (await billsOtherStatementCreate(ctx as never, {
      contact_id: PAYER,
      statement: "Consulting days, not the plan",
      made_for: "schedule",
    })) as Obj
    expect(
      code(
        await recurringScheduleCreate(
          ctx as never,
          {
            ...(schedule as Obj),
            billsOtherStatementId: String(forSchedule.statement_id),
          } as never,
        ),
      ),
    ).toBeUndefined()
    const saved = (await db.findMany("recurring_schedules", { limit: 5 })) as Obj[]
    expect(saved[0]).toMatchObject({
      bills_other_statement_id: String(forSchedule.statement_id),
      bills_other_than_stripe: "Consulting days, not the plan",
      bills_other_by: "person-1",
    })
    // An update of that schedule keeps passing on the stored statement.
    expect(
      await checkScheduleUpdate(ctx as never, { id: String(saved[0]?.id), notes: "x" } as never),
    ).toBeNull()
    // A statement about another customer lets nothing through.
    const other = (await billsOtherStatementCreate(ctx as never, {
      contact_id: OTHER,
      statement: "Consulting days for the other one",
      made_for: "invoice",
    })) as Obj
    expect(
      code(
        await invoiceIssue(ctx as never, {
          draft_id: DRAFT,
          billsOtherStatementId: String(other.statement_id),
        }),
      ),
    ).toBe("subscription_stream_conflict")
  })

  test("an agent never supplies the statement: its own text, an approved card or an auto-approve rule let nothing through, and no card is staged", async () => {
    const draft = (said: string) =>
      ({
        type: "invoice",
        counterparty_contact_id: PAYER,
        counterparty_name: "Jordan Payer",
        counterparty_email: "a@payer.example",
        counterparty_country: "DE",
        items,
        billsOtherThanStripe: said,
      }) as never
    for (const said of ["Consulting days", "Plan renewal", "not applicable", "aucun", "false;"]) {
      const agent = world({ agent: true })
      // The agent's text is no statement, wherever it is put.
      expect(await thrownCode(draftsCreateTool(agent.ctx as never, draft(said)))).toBe(
        "subscription_stream_conflict",
      )
      expect(agent.approvals).toHaveLength(0)
      expect(await agent.db.findMany("documents", { limit: 5 })).toHaveLength(0)
      // An approved card is the agent's words too, and a policy that auto-approves the tool is
      // never asked: the refusal comes before any approval.
      const approved = world({ agent: true, approved: true })
      const v = await checkIssuerGuard(
        approved.ctx as never,
        {
          contactId: PAYER,
          billsOtherThanStripe: said,
        } as never,
      )
      expect(v.ok).toBe(false)
      const autoApproving = world({ agent: true })
      autoApproving.ctx.requestApproval = async (input: Obj) => {
        autoApproving.approvals.push(input)
        return { approval_id: "auto", auto_approved: true }
      }
      expect(await thrownCode(draftsCreateTool(autoApproving.ctx as never, draft(said)))).toBe(
        "subscription_stream_conflict",
      )
      expect(autoApproving.approvals).toHaveLength(0)
      expect(await autoApproving.db.findMany("documents", { limit: 5 })).toHaveLength(0)
    }
    // The agent cannot write a statement either, and it is told who can.
    const agent = world({ agent: true })
    const refused = (await billsOtherStatementCreate(agent.ctx as never, {
      contact_id: PAYER,
      statement: "Consulting days",
      made_for: "invoice",
    })) as Obj
    expect(refused.error.code).toBe("person_only")
    expect(await agent.db.findMany("bills_other_statements", { limit: 5 })).toHaveLength(0)
    const approvedAgent = world({ agent: true, approved: true })
    expect(
      (
        (await billsOtherStatementCreate(approvedAgent.ctx as never, {
          contact_id: PAYER,
          statement: "Consulting days",
          made_for: "invoice",
        })) as Obj
      ).error.code,
    ).toBe("person_only")
    // The refusal says what happened and the next step: the person, in Invoicing.
    const v = await checkIssuerGuard(agent.ctx as never, { contactId: PAYER })
    expect(v.ok).toBe(false)
    if (!v.ok) {
      expect(v.error.error.message).toContain("Invoicing")
      expect(String((v.error.error.body as Obj)?.next)).toContain("Invoicing")
    }
    // A statement a person made can be named by the agent; the call is then a person's to decide.
    const shared = world()
    const stated = (await billsOtherStatementCreate(shared.ctx as never, {
      contact_id: PAYER,
      statement: "Consulting days in March",
      made_for: "invoice",
    })) as Obj
    shared.ctx.turn = {
      get: async () => ({ agentId: "agent-1", hasPerson: true, origin: "in-app-agent" }),
    }
    const pre = (await draftsCreatePreflight(
      shared.ctx as never,
      {
        ...(draft("ignored") as Obj),
        billsOtherStatementId: String(stated.statement_id),
      } as never,
    )) as Obj
    expect(pre).toMatchObject({ ok: true, noAutoApprove: true })
  })

  test("a statement is a person's words: the same rule on the server and in the editor", () => {
    for (const bad of ["", "abc", "false", "FALSE;", " none ", "n/a", "No."])
      expect(statementProblem(bad)).not.toBeNull()
    for (const good of ["Consulting days in March", "aucun abonnement, formation sur site"])
      expect(statementProblem(good)).toBeNull()
  })

  test("Stripe connected but unreachable refuses with a retry line; Stripe disconnected or turned off passes; Shopify, credit notes and quotes never call it", async () => {
    const down = world()
    down.ctx.executeTool = async (tool: string) =>
      tool.startsWith("stripe:")
        ? { status: "error", error: { code: "upstream_timeout", message: "timed out" } }
        : { status: "completed", result: {} }
    await seedDraft(down.db)
    const r = (await invoiceIssue(down.ctx as never, { draft_id: DRAFT })) as Obj
    expect(r.error.code).toBe("subscription_check_unavailable")
    expect(r.error.message).toContain("Try again in a few minutes")

    // Never connected or disconnected, as Stripe itself says: the guard passes and reads no mirror.
    for (const connected of ["no_row", false] as const) {
      const off = world({ connected, mirror: stripeMirror({ state: "not_connected" }) })
      await seedDraft(off.db)
      expect(code(await invoiceIssuePreflight(off.ctx as never, { draft_id: DRAFT }))).not.toBe(
        "subscription_stream_conflict",
      )
      expect(off.stripeCalls()).toBe(1)
    }
    // The Stripe app absent: the guard passes.
    const appOff = world({ stripeOff: true })
    expect((await checkIssuerGuard(appOff.ctx as never, { contactId: PAYER })).ok).toBe(true)

    // A credit note and a quote never ask. (A Shopify order's invoice asks, and passes only when
    // Shopify confirms the order: "a Shopify order passes only when Shopify confirms it" below.)
    const w = world()
    for (const type of ["credit_note", "quote"]) {
      await draftsCreatePreflight(
        w.ctx as never,
        {
          type,
          counterparty_contact_id: PAYER,
          counterparty_name: "Jordan Payer",
          counterparty_country: "DE",
          items,
        } as never,
      )
    }
    expect(w.stripeCalls()).toBe(0)
  })

  test("with the Stripe app installed but turned off for the org, a schedule and a draft are made, and an app state that cannot be read still refuses", async () => {
    const off = world({ stripeDisabled: true })
    const schedule = {
      issuer_profile_id: ISSUER,
      contact_id: PAYER,
      repeats: "month",
      billing_day: "last",
      lines: [{ description: "Retainer", qty: 1, unit_price_minor: 1000, vat_bp: 2000 }],
    } as never
    expect(await checkScheduleCreate(off.ctx as never, schedule)).toBeNull()
    expect(code(await recurringScheduleCreate(off.ctx as never, schedule))).toBeUndefined()
    expect((await off.db.findMany("recurring_schedules", { limit: 5 })) as Obj[]).toHaveLength(1)
    const draft = {
      type: "invoice",
      counterparty_contact_id: PAYER,
      counterparty_name: "Jordan Payer",
      counterparty_email: "accounts@payer.example",
      counterparty_country: "DE",
      items,
    } as never
    expect(code(await draftsCreatePreflight(off.ctx as never, draft))).not.toBe(
      "subscription_check_unavailable",
    )
    const made = (await draftsCreateTool(off.ctx as never, draft)) as Obj
    expect(code(made)).toBeUndefined()
    expect((await checkIssuerGuard(off.ctx as never, { contactId: PAYER })).ok).toBe(true)

    // The app state that cannot be read is not "turned off": the guard refuses as before.
    const unknown = world()
    unknown.ctx.executeTool = async (tool: string) =>
      tool.startsWith("stripe:")
        ? {
            status: "error",
            error: { code: "app_state_unavailable", message: "state could not be read" },
          }
        : { status: "completed", result: {} }
    const verdict = await checkIssuerGuard(unknown.ctx as never, {
      contactId: PAYER,
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.ok ? null : verdict.error.error.code).toBe("subscription_check_unavailable")
  })

  test("with no card stream row while Stripe is connected, a Stripe-billed customer is refused as if the row existed, and the row is made", async () => {
    // The connection event was lost: invoicing holds no card stream row at all.
    const { db, ctx } = world({ connected: "no_row" })
    await seedDraft(db)
    expect(code(await invoiceIssue(ctx as never, { draft_id: DRAFT }))).toBe(
      "subscription_stream_conflict",
    )
    expect(code(await invoiceIssuePreflight(ctx as never, { draft_id: DRAFT }))).toBe(
      "subscription_stream_conflict",
    )
    // The read healed the row: connected, undecided until a person picks.
    expect(
      ((await db.findMany("stripe_streams", { limit: 5 })) as Obj[]).map((r) => [
        r.issuer_profile_id,
        r.stripe_connected,
        r.issuer,
      ]),
    ).toEqual([[ISSUER, true, "undecided"]])
    // Still no row and Stripe cannot say whether it is connected: unavailable, with the next step.
    const blind = world({ connected: "no_row" })
    blind.ctx.executeTool = async (tool: string) =>
      tool.startsWith("stripe:")
        ? { status: "error", error: { code: "upstream_timeout", message: "timed out" } }
        : { status: "completed", result: {} }
    const v = await checkIssuerGuard(blind.ctx as never, { contactId: PAYER })
    expect(v.ok ? null : v.error.error.code).toBe("subscription_check_unavailable")
    expect(v.ok ? "" : v.error.error.message).toContain("Try again in a few minutes")
  })

  test("while importing or with subscriptions unreadable the guard refuses as unavailable", async () => {
    const cases = [
      stripeMirror({ state: "importing" }),
      stripeMirror({ subscriptions: "running" }),
      stripeMirror({ state: "connected+key_invalid" }),
      stripeMirror({ state: "connected+stalled" }),
      // A key that cannot read subscriptions: the mirror holds none and would say "free to bill".
      stripeMirror({
        state: "connected+partial",
        permissions: JSON.stringify({
          checks: [
            { resource: "customers", level: "read", state: "ok" },
            { resource: "subscriptions", level: "read", state: "missing" },
          ],
        }),
      }),
    ]
    for (const mirror of cases) {
      // The customer here pays nothing: only an incomplete mirror can make the guard refuse.
      mirror.rows("stripe_subscriptions").length = 0
      const { ctx } = world({ mirror })
      const v = await checkIssuerGuard(ctx as never, { contactId: PAYER })
      expect({ ok: v.ok, code: v.ok ? null : v.error.error.code }).toEqual({
        ok: false,
        code: "subscription_check_unavailable",
      })
    }
    // A missing read elsewhere (disputes) leaves the answer intact.
    const disputes = stripeMirror({
      state: "connected+partial",
      permissions: JSON.stringify({
        checks: [
          { resource: "customers", level: "read", state: "ok" },
          { resource: "subscriptions", level: "read", state: "ok" },
          { resource: "disputes", level: "read", state: "missing" },
        ],
      }),
    })
    disputes.rows("stripe_subscriptions").length = 0
    expect(
      (
        await checkIssuerGuard(world({ mirror: disputes }).ctx as never, {
          contactId: PAYER,
        })
      ).ok,
    ).toBe(true)
  })

  test("an unlinked Stripe customer with the same email is refused", async () => {
    // Stripe's customer is not linked to the contact: only its email names them.
    const mirror = stripeMirror({ linked: false })
    const byDraftEmail = world({ mirror })
    const v = await checkIssuerGuard(byDraftEmail.ctx as never, {
      contactId: OTHER,
      emails: ["billing@payer.example"],
    })
    expect(v.ok ? null : v.error.error.code).toBe("subscription_stream_conflict")
    // The contact's own email, read from the kernel, finds them too.
    const byContact = world({ mirror, contactEmail: "BILLING@payer.example" })
    const w = await checkIssuerGuard(byContact.ctx as never, { contactId: OTHER })
    expect(w.ok ? null : w.error.error.code).toBe("subscription_stream_conflict")
    // Another email is free to bill.
    expect(
      (
        await checkIssuerGuard(world({ mirror }).ctx as never, {
          contactId: OTHER,
          emails: ["x@else.example"],
        })
      ).ok,
    ).toBe(true)
  })

  test("a manual invoice for an inline customer Stripe bills by email is refused at preflight whatever the agent writes; a customer with no live subscription still gets it", async () => {
    // The customer is given inline (no contact id) and Stripe's customer is linked to no contact:
    // only the email names them. Whatever the agent writes about what else it bills is no
    // statement, so nothing is staged for a person to approve.
    const mirror = stripeMirror({ linked: false })
    const inline = {
      legal_name: "Jordan Payer",
      address: "Hauptstrasse 1, 10115 Berlin",
      country: "DE",
      email: "billing@payer.example",
    }
    const renewal = [{ description: "Plan renewal", quantity: "1", unit_price_minor: "50000" }]
    for (const said of [undefined, "false", "Plan renewal", "not applicable", "aucun", "false;"]) {
      const { db, ctx } = world({ mirror, agent: true })
      const create = {
        counterparty: inline,
        currency: "EUR",
        items: renewal,
        ...(said === undefined ? {} : { billsOtherThanStripe: said }),
      } as never
      expect([said, code(await invoiceCreateAndIssuePreflight(ctx as never, create))]).toEqual([
        said,
        "subscription_stream_conflict",
      ])
      // Approved anyway (a card staged by an older build): the card's text is the agent's, and
      // the handler still refuses.
      const approved = world({ mirror, agent: true, approved: true })
      expect(code(await invoiceCreateAndIssue(approved.ctx as never, create))).toBe(
        "subscription_stream_conflict",
      )
      // Drafts then issue: the draft is refused, and an existing draft does not issue.
      const draft = {
        type: "invoice",
        counterparty_name: inline.legal_name,
        counterparty_email: inline.email,
        counterparty_country: inline.country,
        items: renewal,
        ...(said === undefined ? {} : { billsOtherThanStripe: said }),
      } as never
      expect(code(await draftsCreatePreflight(ctx as never, draft))).toBe(
        "subscription_stream_conflict",
      )
      await seedDraft(db, { counterparty_contact_id: null, counterparty_email: inline.email })
      expect(
        code(
          await invoiceIssuePreflight(ctx as never, {
            draft_id: DRAFT,
            ...(said === undefined ? {} : { billsOtherThanStripe: said }),
          }),
        ),
      ).toBe("subscription_stream_conflict")
    }
    // The counter-case: the same inline customer with no live subscription is invoiced by hand.
    const lapsed = stripeMirror({ linked: false })
    for (const s of lapsed.rows("stripe_subscriptions")) s.status = "canceled"
    const free = world({ mirror: lapsed, agent: true })
    expect(
      (
        await checkIssuerGuard(free.ctx as never, {
          emails: [inline.email],
        })
      ).ok,
    ).toBe(true)
    const pre = await invoiceCreateAndIssuePreflight(
      free.ctx as never,
      {
        counterparty: inline,
        currency: "EUR",
        items: renewal,
      } as never,
    )
    // Past the guard (this store's issuer lacks the e-invoicing seller facts the next check reads).
    expect(code(pre)).not.toBe("subscription_stream_conflict")
    expect(free.stripeCalls()).toBe(2)
  })

  test("converting a quote into an invoice meets the guard, locally and on the card, and a person's statement lets it through", async () => {
    const QUOTE = "99999999-9999-4999-8999-999999999999"
    const { db, ctx } = world({ agent: true })
    await seedDraft(db, {
      id: QUOTE,
      type: "quote",
      status: "accepted",
      number: "DEV-2026-0001",
      counterparty_contact_id: null,
      counterparty_email: "billing@payer.example",
    })
    await db.insert("document_lines", {
      document_id: QUOTE,
      description: "Plan renewal",
      quantity: "1",
      unit_price_minor: "50000",
      tax_rate_bp: 2000,
      position: 0,
    })
    const mirror = stripeMirror({ linked: false })
    const w = world({ mirror, agent: true })
    for (const [t, rows] of [
      ["documents", await db.findMany("documents", { limit: 5 })],
      ["document_lines", await db.findMany("document_lines", { limit: 5 })],
    ] as const)
      for (const r of rows as Obj[]) await w.db.insert(t, r)
    const input = { source_document_id: QUOTE }
    expect(code(await documentsConvertToInvoicePreflight(w.ctx as never, input))).toBe(
      "subscription_stream_conflict",
    )
    expect(code(await documentsConvertToInvoice(w.ctx as never, input))).toBe(
      "subscription_stream_conflict",
    )
    expect(code(await documentsConvertLocal(w.ctx as never, input))).toBe(
      "subscription_stream_conflict",
    )
    expect(((await w.db.findOne("documents", QUOTE)) as Obj).status).toBe("accepted")
    // A person's statement for this customer, named on the call: past the guard, for a person.
    w.ctx.turn = { get: async () => ({ agentId: null, hasPerson: false, origin: "human-ui" }) }
    const stated = (await billsOtherStatementCreate(w.ctx as never, {
      email: "Billing@Payer.example",
      statement: "Setup work quoted separately",
      made_for: "invoice",
      target_id: QUOTE,
    })) as Obj
    w.ctx.turn = {
      get: async () => ({ agentId: "agent-1", hasPerson: true, origin: "in-app-agent" }),
    }
    const pre = (await documentsConvertToInvoicePreflight(
      w.ctx as never,
      {
        ...input,
        billsOtherStatementId: String(stated.statement_id),
      } as never,
    )) as Obj
    expect(code(pre)).not.toBe("subscription_stream_conflict")
    if (pre.ok) expect(pre.noAutoApprove).toBe(true)
  })

  test("a schedule created before the connection is held at its next run once its customer has a live subscription", async () => {
    const { db, ctx, stripeCalls } = world()
    await db.insert("recurring_schedules", {
      id: SCHEDULE,
      issuer_profile_id: ISSUER,
      contact_id: PAYER,
      status: "active",
      repeats: "month",
      billing_day: "last",
      lines: [],
      version: 1,
      created_by: "person-1",
    })
    await db.insert("recurring_runs", {
      id: RUN,
      issuer_profile_id: ISSUER,
      issue_on: "2026-11-30",
      latest_issue_on: "2026-11-30",
      status: "issuing",
    })
    await seedDraft(db, { external_ref: `recurring:${SCHEDULE}:2026-11` })
    await db.insert("recurring_run_items", {
      id: ITEM,
      run_id: RUN,
      schedule_id: SCHEDULE,
      document_id: DRAFT,
      period_key: "2026-11",
      state: "approved",
      approved_hash: "h",
    })
    // The row's state shows the hold, before any card is approved.
    const draft = (await db.findOne("documents", DRAFT)) as Obj
    const schedule = (await db.findOne("recurring_schedules", SCHEDULE)) as Obj
    const hold = await rowIssuerHold(ctx as never, draft, schedule)
    expect(hold).toBe(BILLED_BY_STRIPE)
    expect(
      runItemState(draft, [{ quantity: "1", unit_price_minor: "1000", tax_rate_bp: 2000 }], hold),
    ).toEqual({ state: "needs_fix", reason: BILLED_BY_STRIPE })
    // The run's own issue path asks the guard too: the row stays a draft and no number is taken.
    const r = (await recurringItemIssue(ctx as never, { item_id: ITEM })) as Obj
    expect(r.error.code).toBe("subscription_stream_conflict")
    expect((await db.findOne("recurring_run_items", ITEM)) as Obj).toMatchObject({
      state: "needs_fix",
      note: BILLED_BY_STRIPE,
    })
    expect((await db.findOne("documents", DRAFT)) as Obj).toMatchObject({
      status: "draft",
      external_ref: `recurring:${SCHEDULE}:2026-11`,
    })
    expect(stripeCalls()).toBeGreaterThan(0)
    // A mirror that cannot answer holds the row too, with its own reason.
    const importing = world({ mirror: stripeMirror({ state: "importing" }) })
    expect(await rowIssuerHold(importing.ctx as never, draft, schedule)).toBe(STRIPE_UNREACHABLE)
  })

  test("an approved row whose schedule ended since is left out at issue, and no number is taken", async () => {
    const { db, ctx } = world()
    await db.insert("recurring_schedules", {
      id: SCHEDULE,
      issuer_profile_id: ISSUER,
      contact_id: OTHER,
      status: "ended",
      repeats: "month",
      billing_day: "last",
      lines: [],
      version: 2,
      created_by: "person-1",
    })
    await db.insert("recurring_runs", {
      id: RUN,
      issuer_profile_id: ISSUER,
      issue_on: "2026-11-30",
      latest_issue_on: "2026-11-30",
      status: "issuing",
    })
    await seedDraft(db, { external_ref: `recurring:${SCHEDULE}:2026-11` })
    await db.insert("recurring_run_items", {
      id: ITEM,
      run_id: RUN,
      schedule_id: SCHEDULE,
      document_id: DRAFT,
      period_key: "2026-11",
      state: "approved",
      approved_hash: "h",
    })
    const r = (await recurringItemIssue(ctx as never, { item_id: ITEM })) as Obj
    expect(r.error.code).toBe("schedule_stopped")
    expect((await db.findOne("recurring_run_items", ITEM)) as Obj).toMatchObject({
      state: "left_out",
      approved_hash: null,
      note: "Schedule ended",
    })
    expect((await db.findOne("documents", DRAFT)) as Obj).toMatchObject({ status: "draft" })
  })

  test("a second issue call that read the row approved, then lost the race to the first, says it is already issued", async () => {
    const { db, ctx } = world({ connected: false })
    await db.insert("recurring_schedules", {
      id: SCHEDULE,
      issuer_profile_id: ISSUER,
      contact_id: PAYER,
      status: "active",
      repeats: "month",
      billing_day: "last",
      lines: [],
      version: 2,
      created_by: "person-1",
    })
    await db.insert("recurring_runs", {
      id: RUN,
      issuer_profile_id: ISSUER,
      issue_on: "2026-11-30",
      latest_issue_on: "2026-11-30",
      status: "issuing",
    })
    await seedDraft(db, { external_ref: `recurring:${SCHEDULE}:2026-11` })
    await db.insert("recurring_run_items", {
      id: ITEM,
      run_id: RUN,
      schedule_id: SCHEDULE,
      document_id: DRAFT,
      period_key: "2026-11",
      state: "approved",
      approved_hash: "h",
    })
    // The first call commits right after this one read the row (still approved): the draft is
    // issued and the row names its number before this call reads the draft.
    const findOne = db.findOne.bind(db)
    let reads = 0
    ;(db as { findOne: typeof db.findOne }).findOne = async (table: string, id: string) => {
      const row = await findOne(table, id)
      if (table === "recurring_run_items" && ++reads === 1) {
        await db.update("documents", DRAFT, { status: "issued", number: "F-2026-0007" })
        await db.update("recurring_run_items", ITEM, {
          state: "issued",
          issued_number: "F-2026-0007",
        })
      }
      return row
    }
    const r = (await recurringItemIssue(ctx as never, { item_id: ITEM })) as Obj
    expect(r.error.code).toBe("already_issued")
    expect(r.error.message).toContain("is already issued as F-2026-0007")
    expect((await findOne("recurring_run_items", ITEM)) as Obj).toMatchObject({ state: "issued" })
  })

  test("a charge with an invoice is keyed by that invoice, so a payment invoiced by hand and the finalized invoice share one external_ref", () => {
    expect(stripeDocumentRef({ id: "ch_1", invoice: "in_1" })).toBe("stripe:in_1")
    expect(stripeDocumentRef({ id: "ch_1", invoice: null })).toBe("stripe:ch_1")
    // Both paths of one invoiced charge land on the same unique key.
    expect(stripeDocumentRef({ id: "ch_1", invoice: "in_1" })).toBe(`stripe:${"in_1"}`)
  })
})

describe("updates that never meet the guard", () => {
  test("ending a schedule bills nothing more and never asks", async () => {
    const { db, ctx, stripeCalls } = world()
    await db.insert("recurring_schedules", {
      id: SCHEDULE,
      issuer_profile_id: ISSUER,
      contact_id: PAYER,
      status: "active",
      repeats: "month",
      billing_day: "last",
      lines: [{ description: "R", qty: 1, unit_price_minor: 1000, vat_bp: 2000 }],
      version: 1,
      created_by: "p",
    })
    expect(
      code(await recurringScheduleUpdate(ctx as never, { id: SCHEDULE, status: "ended" } as never)),
    ).toBeUndefined()
    expect(stripeCalls()).toBe(0)
  })

  // A schedule held for its Stripe customer (an agent's old text, no person's statement) can
  // always be paused: pausing bills nothing, and resuming meets the guard again.
  test("pausing a schedule bills nothing and never asks, whatever it held", async () => {
    const { db, ctx, stripeCalls } = world()
    await db.insert("recurring_schedules", {
      id: SCHEDULE,
      issuer_profile_id: ISSUER,
      contact_id: PAYER,
      status: "active",
      repeats: "month",
      billing_day: "last",
      lines: [{ description: "R", qty: 1, unit_price_minor: 1000, vat_bp: 2000 }],
      bills_other_than_stripe: "Consulting days, written by an agent",
      version: 1,
      created_by: "p",
    })
    // Pausing is its own tool (an update's status is active or ended), checked and run.
    for (const checkOnly of [true, false])
      expect(
        code(await recurringSchedulePause(ctx as never, { id: SCHEDULE }, checkOnly)),
      ).toBeUndefined()
    expect(stripeCalls()).toBe(0)
    expect(((await db.findOne("recurring_schedules", SCHEDULE)) as Obj).status).toBe("paused")
    // Resuming bills again: the guard asks, and the old text is no statement.
    expect(
      code(
        await recurringScheduleUpdate(ctx as never, { id: SCHEDULE, status: "active" } as never),
      ),
    ).toBe("subscription_stream_conflict")
  })
})

describe("a person's statement is bound to its customer, its target and one use", () => {
  const THIRD = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
  const DRAFT2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
  const SCHEDULE2 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
  const PERSON = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
  const scheduleRow = (id: string, contactId: string, extra: Obj = {}) => ({
    id,
    issuer_profile_id: ISSUER,
    contact_id: contactId,
    status: "active",
    repeats: "month",
    billing_day: "last",
    lines: [{ description: "Retainer", qty: 1, unit_price_minor: 1000, vat_bp: 2000 }],
    version: 1,
    created_by: "person-1",
    ...extra,
  })
  /** A person's statement, kept on the schedule as recurring_schedule_create keeps it. */
  async function scheduleWithStatement(w: ReturnType<typeof world>, id: string, contactId: string) {
    await w.db.insert("recurring_schedules", scheduleRow(id, contactId, { issue_mode: "auto" }))
    const st = (await billsOtherStatementCreate(w.ctx as never, {
      contact_id: contactId,
      statement: "Support hours beyond the plan",
      made_for: "schedule",
      target_id: id,
    })) as Obj
    await w.db.update("recurring_schedules", id, {
      bills_other_statement_id: st.statement_id,
      bills_other_than_stripe: "Support hours beyond the plan",
      bills_other_by: "person-1",
    })
    return String(st.statement_id)
  }

  test("moving a schedule with a statement to a Stripe-billed customer is refused everywhere, its month-end row is held, and a new customer clears the statement", async () => {
    const w = world()
    await scheduleWithStatement(w, SCHEDULE, OTHER)
    // The agent's change: the schedule (issuing by itself) now bills the payer.
    const move = { id: SCHEDULE, expected_version: 1, contact_id: PAYER } as never
    expect(code(await checkScheduleUpdate(w.ctx as never, move))).toBe(
      "subscription_stream_conflict",
    )
    expect(code(await recurringScheduleUpdatePreflight(w.ctx as never, move))).toBe(
      "subscription_stream_conflict",
    )
    expect(code(await recurringScheduleUpdate(w.ctx as never, move))).toBe(
      "subscription_stream_conflict",
    )
    expect(((await w.db.findOne("recurring_schedules", SCHEDULE)) as Obj).contact_id).toBe(OTHER)
    // A month-end row of that schedule drafted for the payer is held: the statement is the other
    // customer's.
    await seedDraft(w.db)
    const draft = (await w.db.findOne("documents", DRAFT)) as Obj
    const schedule = (await w.db.findOne("recurring_schedules", SCHEDULE)) as Obj
    expect(await rowIssuerHold(w.ctx as never, draft, schedule)).toBe(BILLED_BY_STRIPE)
    // Moved to a customer Stripe does not bill: allowed, and the old customer's statement goes.
    expect(
      code(
        await recurringScheduleUpdate(
          w.ctx as never,
          { id: SCHEDULE, expected_version: 1, contact_id: THIRD } as never,
        ),
      ),
    ).toBeUndefined()
    expect((await w.db.findOne("recurring_schedules", SCHEDULE)) as Obj).toMatchObject({
      contact_id: THIRD,
      bills_other_statement_id: null,
      bills_other_than_stripe: null,
      bills_other_by: null,
    })
  })

  test("a schedule's statement serves that schedule only, every month, and any change that leans on it is a person's to decide", async () => {
    const w = world()
    const sid = await scheduleWithStatement(w, SCHEDULE, PAYER)
    const schedule = (await w.db.findOne("recurring_schedules", SCHEDULE)) as Obj
    await seedDraft(w.db)
    const draft = (await w.db.findOne("documents", DRAFT)) as Obj
    expect(await rowIssuerHold(w.ctx as never, draft, schedule)).toBeNull()
    expect(await rowIssuerHold(w.ctx as never, draft, schedule)).toBeNull()
    // Any change of it, auto-issuing included, leans on the statement: a person decides.
    for (const change of [{ notes: "x" }, { issue_mode: "auto" }])
      expect(
        await recurringScheduleUpdatePreflight(
          w.ctx as never,
          { id: SCHEDULE, expected_version: 1, ...change } as never,
        ),
      ).toEqual({ ok: true, noAutoApprove: true })
    // Another schedule of the same customer cannot borrow it, nor can an invoice.
    await w.db.insert("recurring_schedules", scheduleRow(SCHEDULE2, PAYER))
    expect(
      code(
        await checkScheduleUpdate(
          w.ctx as never,
          { id: SCHEDULE2, expected_version: 1, billsOtherStatementId: sid, notes: "y" } as never,
        ),
      ),
    ).toBe("subscription_stream_conflict")
    expect(
      code(
        await invoiceIssuePreflight(w.ctx as never, {
          draft_id: DRAFT,
          billsOtherStatementId: sid,
        }),
      ),
    ).toBe("subscription_stream_conflict")
  })

  /** The same world as a person's own click in Invoicing (not an approved card). */
  const personCtx = (w: ReturnType<typeof world>) =>
    ({
      ...w.ctx,
      approval: null,
      turn: { get: async () => ({ agentId: null, hasPerson: true, origin: "human-ui" }) },
    }) as never
  // Mutation caught: marking a statement used with a plain update, so two issues racing on one
  // statement both see it unused and both issue.
  test("two issues racing on one statement: only one claims it, before it issues", async () => {
    const w = world({ approved: true })
    const fresh = (await billsOtherStatementCreate(personCtx(w), {
      contact_id: PAYER,
      statement: "Onsite training day",
      made_for: "invoice",
    })) as Obj
    const v = await checkIssuerGuard(w.ctx as never, {
      contactId: PAYER,
      statementId: fresh.statement_id,
      target: { kind: "invoice", id: null },
    })
    if (!v.ok || !v.statement) throw new Error("the statement should be usable")
    const claims = await Promise.all([
      useStatement(w.ctx as never, v.statement, DRAFT, DRAFT),
      useStatement(w.ctx as never, v.statement, DRAFT2, DRAFT2),
    ])
    expect(claims.filter(Boolean)).toHaveLength(1)
    // Through the issuing call: an approved create-and-issue on a used statement issues nothing.
    const create = {
      counterparty: counterparty(PAYER),
      currency: "EUR",
      items,
      billsOtherStatementId: String(fresh.statement_id),
    } as never
    expect(code(await invoiceCreateAndIssue(w.ctx as never, create))).toBe(
      "subscription_stream_conflict",
    )
    // A second fresh statement: two approved issues at once, one invoice.
    const second = (await billsOtherStatementCreate(personCtx(w), {
      contact_id: PAYER,
      statement: "Onsite training day",
      made_for: "invoice",
    })) as Obj
    const twice = { ...(create as Obj), billsOtherStatementId: String(second.statement_id) }
    // An issue that fails (the issuer misses its legal details) gives the statement back.
    expect(code(await invoiceCreateAndIssue(w.ctx as never, twice as never))).toBe(
      "issuer_incomplete",
    )
    expect(
      ((await w.db.findOne("bills_other_statements", String(second.statement_id))) as Obj).used_at,
    ).toBeFalsy()
    await w.db.update("issuer_profiles", ISSUER, {
      siren: "123456782",
      legal_form: "SAS",
      share_capital: "10000 EUR",
      rcs_city: "Paris",
    })
    const results = (await Promise.all([
      invoiceCreateAndIssue(w.ctx as never, twice as never),
      invoiceCreateAndIssue(w.ctx as never, twice as never),
    ])) as Obj[]
    expect(results.filter((r) => r?.status === "completed")).toHaveLength(1)
    expect(results.filter((r) => code(r) === "subscription_stream_conflict")).toHaveLength(1)
    const used = (await w.db.findOne("bills_other_statements", String(second.statement_id))) as Obj
    expect(used.used_for).toBe(results.find((r) => r?.status === "completed")?.document_id)
  })

  test("a statement is used by the commit that issues on it: a failure after it keeps it used, one before it gives it back", async () => {
    const w = world({ approved: true })
    await w.db.update("issuer_profiles", ISSUER, {
      siren: "123456782",
      legal_form: "SAS",
      share_capital: "10000 EUR",
      rcs_city: "Paris",
    })
    const statementRow = async (id: string) =>
      (await w.db.findOne("bills_other_statements", id)) as Obj
    const invoices = async () =>
      ((await w.db.findMany("documents", { where: { type: "invoice" } })) as Obj[]).filter(
        (d) => d.status !== "draft",
      )
    const freshStatement = async () =>
      String(
        (
          (await billsOtherStatementCreate(personCtx(w), {
            contact_id: PAYER,
            statement: "Onsite training day",
            made_for: "invoice",
          })) as Obj
        ).statement_id,
      )
    const create = (sid: string) =>
      ({
        counterparty: counterparty(PAYER),
        currency: "EUR",
        items,
        billsOtherStatementId: sid,
      }) as never

    // Before the commit: the issuing batch itself fails, nothing is issued, the statement is free.
    const before = await freshStatement()
    const batch = w.db.batch.bind(w.db)
    w.db.batch = async () => {
      throw new Error("database went away")
    }
    expect(await thrownCode(invoiceCreateAndIssue(w.ctx as never, create(before)))).toBe(
      "database went away",
    )
    w.db.batch = batch
    expect(await invoices()).toHaveLength(0)
    expect(await statementRow(before)).toMatchObject({ used_at: null, used_for: null })

    // After the commit: the audit event fails, the invoice exists and the statement stays used by it.
    const after = await freshStatement()
    w.ctx.emit = async () => {
      throw new Error("audit trail down")
    }
    expect(await thrownCode(invoiceCreateAndIssue(w.ctx as never, create(after)))).toBe(
      "audit trail down",
    )
    const issued = await invoices()
    expect(issued).toHaveLength(1)
    const used = await statementRow(after)
    expect(used.used_at).toBeTruthy()
    expect(used.used_for).toBe(issued[0]?.id)
    // It lets nothing else through.
    w.ctx.emit = async () => {}
    expect(code(await invoiceCreateAndIssue(w.ctx as never, create(after)))).toBe(
      "subscription_stream_conflict",
    )
    expect(await invoices()).toHaveLength(1)
  })

  test("an invoice's statement is held by the draft it was made for and is used once", async () => {
    const w = world()
    await seedDraft(w.db)
    await seedDraft(w.db, { id: DRAFT2 })
    const st = (await billsOtherStatementCreate(w.ctx as never, {
      contact_id: PAYER,
      statement: "Onsite training day",
      made_for: "invoice",
      target_id: DRAFT,
    })) as Obj
    const sid = String(st.statement_id)
    await w.db.insert("document_lines", {
      document_id: DRAFT,
      description: "Onsite training day",
      quantity: "1",
      unit_price_minor: "50000",
      tax_rate_bp: 2000,
      position: 0,
    })
    // Another draft of the same customer cannot use it.
    expect(
      code(
        await invoiceIssuePreflight(w.ctx as never, {
          draft_id: DRAFT2,
          billsOtherStatementId: sid,
        }),
      ),
    ).toBe("subscription_stream_conflict")
    // Its own draft issues on it, named or not, decided by a person.
    for (const input of [{ draft_id: DRAFT, billsOtherStatementId: sid }, { draft_id: DRAFT }])
      expect(code(await invoiceIssuePreflight(w.ctx as never, input))).not.toBe(
        "subscription_stream_conflict",
      )
    const held = await checkIssuerGuard(w.ctx as never, {
      contactId: PAYER,
      target: { kind: "invoice", id: DRAFT },
      orHeld: true,
    })
    expect(held).toMatchObject({ ok: true, reliesOnStatement: true })
    // Once used it lets nothing through again.
    const v = await checkIssuerGuard(w.ctx as never, {
      contactId: PAYER,
      statementId: sid,
      target: { kind: "invoice", id: DRAFT },
    })
    expect(v.ok && v.statement?.id).toBe(sid)
    if (v.ok && v.statement) await useStatement(w.ctx as never, v.statement, DRAFT, DRAFT2)
    expect(code(await invoiceIssuePreflight(w.ctx as never, { draft_id: DRAFT }))).toBe(
      "subscription_stream_conflict",
    )
    // A statement for an invoice not saved yet is used once too.
    const fresh = (await billsOtherStatementCreate(w.ctx as never, {
      contact_id: PAYER,
      statement: "Onsite training day",
      made_for: "invoice",
    })) as Obj
    const create = {
      counterparty: counterparty(PAYER),
      currency: "EUR",
      items,
      billsOtherStatementId: String(fresh.statement_id),
    } as never
    expect(code(await invoiceCreateAndIssuePreflight(w.ctx as never, create))).not.toBe(
      "subscription_stream_conflict",
    )
    const again = await checkIssuerGuard(w.ctx as never, {
      contactId: PAYER,
      statementId: fresh.statement_id,
      target: { kind: "invoice", id: null },
    })
    if (again.ok && again.statement)
      await useStatement(w.ctx as never, again.statement, DRAFT2, DRAFT2)
    expect(code(await invoiceCreateAndIssuePreflight(w.ctx as never, create))).toBe(
      "subscription_stream_conflict",
    )
    // A draft made on a statement holds it: no other draft may use it afterwards.
    const forNew = (await billsOtherStatementCreate(w.ctx as never, {
      contact_id: PAYER,
      statement: "Workshop in March",
      made_for: "invoice",
    })) as Obj
    const made = (await draftsCreateTool(
      w.ctx as never,
      {
        type: "invoice",
        counterparty_contact_id: PAYER,
        counterparty_name: "Jordan Payer",
        counterparty_email: "accounts@payer.example",
        counterparty_country: "DE",
        items,
        billsOtherStatementId: String(forNew.statement_id),
      } as never,
    )) as Obj
    expect(typeof made.draft_id).toBe("string")
    expect(
      ((await w.db.findOne("bills_other_statements", String(forNew.statement_id))) as Obj)
        .target_id,
    ).toBe(made.draft_id)
    expect(
      code(
        await invoiceIssuePreflight(w.ctx as never, {
          draft_id: DRAFT2,
          billsOtherStatementId: String(forNew.statement_id),
        }),
      ),
    ).toBe("subscription_stream_conflict")
  })

  test("every card that leans on a statement shows its words and its author", async () => {
    const said = { statement: "Onsite training day", stated_by: PERSON }
    const token = `kernel:user:${PERSON}`
    const cards = [
      await summarizeInvoiceIssue({ draft_id: DRAFT }, undefined, {
        context: { type: "invoice", currency: "EUR", lines: [], bills_other_statement: said },
      }),
      await summarizeInvoiceCreateAndIssue(
        { counterparty: { legal_name: "Jordan Payer" }, items } as never,
        undefined,
        { context: { items: [], bills_other_statement: said } },
      ),
      await summarizeConvertToInvoice({ source_document_id: DRAFT }, undefined, {
        context: { id: DRAFT, type: "quote", bills_other_statement: said },
      }),
      await summarizeDraftCreate({ type: "invoice" }, undefined, {
        context: { bills_other_statement: said },
      }),
      await summarizeDraftUpdate({ patch: { counterparty_contact_id: PAYER } }, undefined, {
        context: { id: DRAFT, bills_other_statement: said },
      }),
      await summarizeRecurringScheduleCreate({ contact_id: PAYER }, undefined, {
        context: { items: [], bills_other_statement: said },
      }),
      // A change of a schedule that holds one shows it, from the schedule itself.
      await summarizeRecurringScheduleUpdate({ id: SCHEDULE, notes: "x" }, undefined, {
        context: {
          rows: [
            {
              id: SCHEDULE,
              contact_id: PAYER,
              bills_other_statement_id: DRAFT2,
              bills_other_than_stripe: said.statement,
              bills_other_by: PERSON,
            },
          ],
        },
      }),
    ]
    for (const card of cards) {
      const first = String((card as Obj).summary_detail?.lines?.[0] ?? (card as Obj).lines?.[0])
      expect(first).toContain("Onsite training day")
      expect(first).toContain(token)
    }
    // The card reads find the statement a draft holds when the call names none.
    const w = world()
    await seedDraft(w.db)
    await billsOtherStatementCreate(w.ctx as never, {
      contact_id: PAYER,
      statement: "Onsite training day",
      made_for: "invoice",
      target_id: DRAFT,
    })
    const read = (await documentCardContextHandler({ id: DRAFT }, w.ctx as never)) as Obj
    expect(read.bills_other_statement).toMatchObject({
      statement: "Onsite training day",
      stated_by: "person-1",
    })
  })
})

describe("a Shopify order passes only when Shopify confirms it", () => {
  const ORDER = "5550001"
  function withShopify(w: ReturnType<typeof world>, order: Obj | null) {
    const base = w.ctx.executeTool
    w.ctx.executeTool = async (tool: string, params: Obj) => {
      if (tool === "shopify:orders_get") {
        w.calls.push({ tool, params })
        return order
          ? { status: "completed", result: order }
          : { status: "error", error: { code: "NOT_FOUND", message: "order not found" } }
      }
      return base(tool, params)
    }
  }

  test("an order id Shopify does not confirm, typed on a draft, a create or a new draft, meets the guard", async () => {
    const w = world()
    withShopify(w, null)
    await seedDraft(w.db, { shopify_order_id: ORDER, external_refs: { shopify_order_id: ORDER } })
    await seedDraft(w.db, {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      external_refs: { shopify_order_id: ORDER },
    })
    for (const id of [DRAFT, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"]) {
      expect(code(await invoiceIssuePreflight(w.ctx as never, { draft_id: id }))).toBe(
        "subscription_stream_conflict",
      )
      expect(code(await invoiceIssue(w.ctx as never, { draft_id: id }))).toBe(
        "subscription_stream_conflict",
      )
    }
    const create = {
      counterparty: counterparty(PAYER),
      currency: "EUR",
      items,
      shopify_order_id: "5550003",
    } as never
    expect(code(await invoiceCreateAndIssuePreflight(w.ctx as never, create))).toBe(
      "subscription_stream_conflict",
    )
    const draft = {
      type: "invoice",
      counterparty_contact_id: PAYER,
      counterparty_name: "Jordan Payer",
      counterparty_email: "accounts@payer.example",
      counterparty_country: "DE",
      shopify_order_id: "5550004",
      items,
    } as never
    expect(code(await draftsCreatePreflight(w.ctx as never, draft))).toBe(
      "subscription_stream_conflict",
    )
    expect(w.calls.some((c) => c.tool === "shopify:orders_get")).toBe(true)
  })

  test("an order Shopify confirms for this customer is its own sale; someone else's order is not", async () => {
    // The customer's own email, as Liaison holds it on the contact.
    const mine = world({ contactEmail: "accounts@payer.example" })
    withShopify(mine, { id: `gid://shopify/Order/${ORDER}`, email: "Accounts@Payer.example" })
    await seedDraft(mine.db, {
      shopify_order_id: ORDER,
      external_refs: { shopify_order_id: ORDER },
    })
    expect(code(await invoiceIssuePreflight(mine.ctx as never, { draft_id: DRAFT }))).not.toBe(
      "subscription_stream_conflict",
    )
    const theirs = world()
    withShopify(theirs, { id: `gid://shopify/Order/${ORDER}`, email: "someone@else.example" })
    await seedDraft(theirs.db, {
      shopify_order_id: ORDER,
      external_refs: { shopify_order_id: ORDER },
    })
    expect(code(await invoiceIssuePreflight(theirs.ctx as never, { draft_id: DRAFT }))).toBe(
      "subscription_stream_conflict",
    )
  })

  // Mutation caught: matching the order against the email the call itself names.
  test("the order is matched against the customer's stored email, never the email the call names", async () => {
    // Contact PAYER is billed by Stripe; its stored email is billing@payer.example. The call names
    // another person's email and that person's real order.
    const w = world({ contactEmail: "billing@payer.example" })
    withShopify(w, { id: `gid://shopify/Order/${ORDER}`, email: "Someone@Else.example" })
    const create = {
      counterparty: { ...counterparty(PAYER), email: "someone@else.example" },
      currency: "EUR",
      items,
      shopify_order_id: ORDER,
    } as never
    expect(code(await invoiceCreateAndIssuePreflight(w.ctx as never, create))).toBe(
      "subscription_stream_conflict",
    )
    expect(code(await invoiceCreateAndIssue(w.ctx as never, create))).toBe(
      "subscription_stream_conflict",
    )
    expect(
      code(
        await draftsCreatePreflight(
          w.ctx as never,
          {
            type: "invoice",
            counterparty_contact_id: PAYER,
            counterparty_name: "Jordan Payer",
            counterparty_email: "someone@else.example",
            counterparty_country: "DE",
            shopify_order_id: ORDER,
            items,
          } as never,
        ),
      ),
    ).toBe("subscription_stream_conflict")
    await seedDraft(w.db, {
      counterparty_email: "someone@else.example",
      shopify_order_id: ORDER,
      external_refs: { shopify_order_id: ORDER },
    })
    expect(code(await invoiceIssuePreflight(w.ctx as never, { draft_id: DRAFT }))).toBe(
      "subscription_stream_conflict",
    )
  })

  // Mutation caught: an order or a customer with no email passing as "nothing to compare".
  test("an order with no email, or a customer with no stored email, meets the guard", async () => {
    const noOrderEmail = world({ contactEmail: "accounts@payer.example" })
    withShopify(noOrderEmail, { id: `gid://shopify/Order/${ORDER}` })
    await seedDraft(noOrderEmail.db, {
      shopify_order_id: ORDER,
      external_refs: { shopify_order_id: ORDER },
    })
    expect(code(await invoiceIssuePreflight(noOrderEmail.ctx as never, { draft_id: DRAFT }))).toBe(
      "subscription_stream_conflict",
    )
    // The draft names the order's email, but the contact holds none: nothing Liaison holds says
    // the order is this customer's.
    const noStored = world()
    withShopify(noStored, { id: `gid://shopify/Order/${ORDER}`, email: "Accounts@Payer.example" })
    await seedDraft(noStored.db, {
      shopify_order_id: ORDER,
      external_refs: { shopify_order_id: ORDER },
    })
    expect(code(await invoiceIssuePreflight(noStored.ctx as never, { draft_id: DRAFT }))).toBe(
      "subscription_stream_conflict",
    )
  })
})

describe("only a person, on their own click, writes a statement", () => {
  test("a job, a webhook, a person's coding agent over MCP or an unreadable turn cannot", async () => {
    for (const turn of [
      { agentId: null, hasPerson: false },
      { agentId: null, hasPerson: false, origin: "system" },
      // A person's chat turn is not their click: the words in it are the agent's.
      { agentId: null, hasPerson: true },
      { agentId: null, hasPerson: true, origin: "in-app-agent" },
      { agentId: null, hasPerson: true, viaMcp: true },
      { agentId: null, hasPerson: false, origin: "mcp", viaMcp: true },
      { agentId: "agent-1", hasPerson: true, origin: "in-app-agent" },
      { agentId: "agent-1", hasPerson: false, origin: "human-ui" },
      // Another app's call on a click, or an approved card: not the person's own words.
      { agentId: null, hasPerson: false, origin: "app" },
      { agentId: null, hasPerson: false, origin: "approval" },
      null,
    ]) {
      const w = world()
      w.ctx.turn = turn === null ? undefined : { get: async () => turn }
      const r = (await billsOtherStatementCreate(w.ctx as never, {
        contact_id: PAYER,
        statement: "Consulting days in March",
        made_for: "invoice",
      })) as Obj
      expect(r.error?.code).toBe("person_only")
      expect(await w.db.findMany("bills_other_statements", { limit: 5 })).toHaveLength(0)
    }
    // A person's click in Invoicing (the REST tool route): no run frame, so no person "behind a
    // turn", and the kernel says the call is the person's own (origin human-ui).
    const person = world()
    person.ctx.turn = {
      get: async () => ({ agentId: null, hasPerson: false, origin: "human-ui" }),
    }
    expect(
      (
        (await billsOtherStatementCreate(person.ctx as never, {
          contact_id: PAYER,
          statement: "Consulting days in March",
          made_for: "invoice",
        })) as Obj
      ).status,
    ).toBe("completed")
  })

  test("the refusal's next step names every place a person states it", () => {
    for (const where of ["invoice", "quote", "month-end", "schedule", "Also bills", "Invoicing"])
      expect(NEXT_PERSON).toContain(where)
  })
})
