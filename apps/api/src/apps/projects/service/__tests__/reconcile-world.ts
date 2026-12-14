// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The world of the reconcile Create invoice tests (reconcile-create*.integration.test.ts): one org with
// the invoicing app registered from source, its people, companies, billing addresses and issuer, and
// the helpers that make projects, cards, retainers and invoices in it. Each test file that calls
// `useReconcileWorld()` gets a world of its own.

import { afterAll, beforeAll, expect } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { sql as drizzleSql } from "drizzle-orm"
import { reconcileCreateInvoice, reconcilePropose } from "~/apps/projects/handlers"
import { projectsAppManifest } from "~/apps/projects/manifest-descriptor"
import { extractRows } from "~/db"
import { __privileged_db__ as db } from "~/db/connection"
import type { UserContext } from "~/db/rls"
import { createRlsSession, withRlsContext } from "~/db/rls"
import { decideApproval } from "~/modules/approvals/decide"
import { type ExecuteToolResult, executeTool } from "~/modules/apps/execute-tool"
import { ensureAppsForOrg } from "~/modules/apps/init"
import { forgetOrgApps, primeOrgApps } from "~/modules/apps/org-apps"
import { registerApps } from "~/modules/apps/runtime"
import { initSandboxPool, shutdownSandboxPool } from "~/modules/apps/sandbox/pool"
import { createRpcBridge, createSessionRpcBridge } from "~/modules/apps/sandbox/rpc-bridge"
import { initWorkerPool, shutdownWorkerPool } from "~/modules/apps/sandbox/worker-pool"
import { addAddress } from "~/modules/contacts/addresses"
import { seedContext } from "~/seed/context"
import { type AppCell, insertAppRow, jsonCell } from "~/seed/factories/app-tables"
import { asUser } from "~/seed/factories/people/actors"
import { seedCompanies } from "~/seed/factories/people/companies"
import { resolveContacts } from "~/seed/factories/people/contacts"
import { seedTaskTime } from "~/seed/factories/projects/time"
import * as minimal from "~/seed/tiers/minimal"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"
import { awaitTimeFeatureSync } from "../time-feature"
import { awaitTimeRowWrites } from "../time-rows"

export const REPO_ROOT = join(import.meta.dir, "..", "..", "..", "..", "..", "..", "..")
export const HPD = 420
export const day = (d: number) => Math.round(d * HPD)

export const PROJECTS = ["projects:*"]
export const ISSUING = [
  "invoicing:documents:read",
  "invoicing:documents:write",
  "invoicing:settings:read",
]
export const LEAD = [...PROJECTS, "invoicing:documents:read"]
export const FINANCE = [...PROJECTS, ...ISSUING, "invoicing:approve"]

export let orgId = ""
export let owner: minimal.Session
export let otherLead: minimal.Session
export let thread = ""
export let delorme = ""
export let erika = ""
export let compta = ""
export let solo = ""
export let seule = ""
export let vide = ""
export let nue = ""

export function actorOf(userId: string, scopes: string[]): UserContext {
  return { actorType: "user", userId, orgId, scopes, dimensionGrants: { "*": ["*"] } }
}

export type Handler = (params: unknown, ctx: never) => Promise<unknown>

/**
 * A projects handler run as a person, as the core host runs it: one short transaction per bridge
 * call, so a step's writes are committed before invoicing reads them.
 */
export async function run<T = Record<string, any>>(
  handler: Handler,
  input: unknown,
  opts: {
    userId?: string
    scopes?: string[]
    origin?: string
    patch?: Record<string, unknown>
  } = {},
): Promise<T> {
  const a = actorOf(opts.userId ?? owner.userId, opts.scopes ?? FINANCE)
  const bridge = createSessionRpcBridge(
    "projects",
    a.userId,
    orgId,
    createRlsSession(a),
    projectsAppManifest as never,
    a.scopes,
    "user",
    undefined,
    {
      origin: opts.origin ?? "human-ui",
      threadId: thread,
      // As the core host passes it: a person's own click who holds the tool's approve scope.
      humanAuthorized:
        (opts.origin ?? "human-ui") === "human-ui" &&
        a.scopes.some((s) => s === "*" || s === "projects:*" || s === "projects:approve"),
    } as never,
  )
  const out = (await handler(input, { ...bridge, ...(opts.patch ?? {}) } as never)) as T
  await awaitTimeRowWrites()
  return out
}

/** A projects bridge method as the owner (setup only). */
export async function call<T = Record<string, any>>(method: string, input: unknown): Promise<T> {
  const a = actorOf(owner.userId, ["*"])
  const out = await withRlsContext(a, async (tx) => {
    const bridge = createRpcBridge(
      "projects",
      a.userId,
      orgId,
      tx,
      { name: "projects" },
      a.scopes,
      "user",
      undefined,
      { origin: "human-ui" } as never,
    )
    return JSON.parse(await bridge[method](JSON.stringify(input))) as T
  })
  await awaitTimeRowWrites()
  return out
}

export async function invoicing(
  tool: string,
  params: Record<string, unknown>,
  scopes = FINANCE,
): Promise<ExecuteToolResult<Record<string, unknown>>> {
  return executeTool<Record<string, unknown>>({
    toolName: `invoicing:${tool}`,
    orgId,
    actor: actorOf(owner.userId, scopes),
    params,
    threadId: thread,
    origin: "human-ui",
  })
}

export function invoicingDescriptor(): Record<string, unknown> {
  const manifest = JSON.parse(
    readFileSync(join(REPO_ROOT, "bundled-apps", "invoicing", "app.manifest.json"), "utf8"),
  ) as Record<string, unknown>
  return {
    ...manifest,
    trusted: false,
    _format: "manifest",
    // The image's own catalog app: what it declares for its approved runs holds.
    _firstParty: true,
    _bundlePath: join(
      REPO_ROOT,
      "bundled-apps",
      "invoicing",
      String(manifest.version),
      "bundle.js",
    ),
  }
}

export let keys = 0
/**
 * A project billed by the day at 930 EUR, closed in October: Data export planned and spent 3 d,
 * Monitoring 4 d. Answers its id and its card.
 */
export async function october(
  opts: {
    basis?: "daily" | "hourly" | "fixed" | "retainer"
    rate?: number | null
    company?: string | null
  } = {},
) {
  keys++
  const key = `INV${keys}`
  const made = await call<{ id: string }>("projects_createProject", {
    name: `Maison Delorme ${key}`,
    key,
    ...(opts.company === null ? {} : { companyId: opts.company ?? delorme }),
    timeBudgets: true,
  })
  await awaitTimeFeatureSync(orgId)
  await call("projects_timePlanSet", { projectId: made.id, basis: opts.basis ?? "daily" })
  if (opts.basis === "fixed") {
    await call("projects_billingTermsSet", {
      projectId: made.id,
      fixedPrice: 6000,
      currency: "EUR",
    })
  } else if (opts.rate !== null) {
    await call("projects_billingTermsSet", {
      projectId: made.id,
      rate: opts.rate ?? 930,
      currency: "EUR",
    })
  }
  const t: Record<string, string> = {}
  for (const [k, box] of [
    ["e", 3],
    ["m", 4],
  ] as const) {
    const task = await call<{ id: string }>("projects_createTask", {
      projectId: made.id,
      title: `Task ${k}`,
      statusLabel: "done",
      timebox: `${box} days`,
    })
    t[k] = task.id
    await db.execute(
      drizzleSql`UPDATE app_projects.tasks SET completed_at = '2026-10-20 10:00+00'::timestamptz WHERE id = ${task.id}::uuid`,
    )
    await seedTaskTime(seedContext({ orgId, now: new Date() }), actorOf(owner.userId, ["*"]), [
      { taskId: task.id, projectId: made.id, workDate: "2026-10-12", minutes: day(box) },
    ])
  }
  const card = await run(reconcilePropose, {
    project: key,
    month: "2026-10",
    lines: [
      { name: "Data export", taskIds: [t.e], proofs: [{ kind: "task", ref: t.e }] },
      { name: "Monitoring", taskIds: [t.m], proofs: [] },
    ],
  })
  if (card.error) throw new Error(`no card: ${JSON.stringify(card.error)}`)
  return { projectId: made.id, key, card }
}

export const docsOf = (projectId: string) =>
  db
    .execute(drizzleSql`
      SELECT id::text AS id, status, number, external_ref, approved_by::text AS approved_by,
             subtotal_minor::text AS excl
        FROM app_invoicing.documents
       WHERE org_id = ${orgId}::uuid AND billing_project_id = ${projectId}::uuid`)
    .then((r) => extractRows<Record<string, string | null>>(r))

export const claimsOf = (id: string) =>
  db
    .execute(drizzleSql`
      SELECT state FROM app_projects.billing_claims
       WHERE reconciliation_id = ${id}::uuid ORDER BY state`)
    .then((r) => extractRows<{ state: string }>(r).map((c) => c.state))

export const stateOf = (id: string) =>
  db
    .execute(drizzleSql`
      SELECT state, document_ref, document_id::text AS document_id
        FROM app_projects.reconciliations WHERE id = ${id}::uuid`)
    .then(
      (r) =>
        extractRows<{ state: string; document_ref: string | null; document_id: string | null }>(
          r,
        )[0],
    )

export const numbersTaken = () =>
  db
    .execute(drizzleSql`
      SELECT count(*)::int AS n FROM app_invoicing.documents
       WHERE org_id = ${orgId}::uuid AND number IS NOT NULL`)
    .then((r) => Number(extractRows<{ n: number }>(r)[0]?.n ?? 0))

export const issueApprovals = (draftId: string) =>
  db
    .execute(drizzleSql`
      SELECT status FROM kernel.approval_requests
       WHERE org_id = ${orgId}::uuid AND tool_name = 'invoicing:invoice_issue'
         AND current_payload->>'draft_id' = ${draftId}`)
    .then((r) => extractRows<{ status: string }>(r).map((a) => a.status))

export const issuerProfileId = () =>
  db
    .execute(drizzleSql`
      SELECT id::text AS id FROM app_invoicing.issuer_profiles WHERE org_id = ${orgId}::uuid LIMIT 1`)
    .then((r) => String(extractRows<{ id: string }>(r)[0]?.id))

/** A buyer's registry identity (its SIREN), as a registry check records it. */
export async function registryIdentity(contactId: string, siren: string, name: string) {
  await insertAppRow(db as never, "invoicing", "counterparty_identities", {
    id: crypto.randomUUID(),
    org_id: orgId,
    contact_id: contactId,
    customer_kind: "business",
    siren,
    registry_name: name,
    registry_country_code: "FR",
    registry_status: "A",
    registry_checked_at: "2026-10-01",
    source: "registry",
    confirmed_via: "auto",
    changed_at: "2026-10-01",
  })
}

/** A retainer schedule of 40 h a month at a 4,500.00 fee and 120.00 an hour above it. */
export async function retainerSchedule(
  projectId: string,
  from = "2026-01",
  extra: Record<string, AppCell> = {},
): Promise<string> {
  const id = crypto.randomUUID()
  await insertAppRow(db as never, "invoicing", "recurring_schedules", {
    id,
    org_id: orgId,
    issuer_profile_id: await issuerProfileId(),
    company_id: delorme,
    status: "active",
    repeats: "month",
    billing_day: "last",
    lines: jsonCell([
      { description: "Monthly retainer", qty: 1, unit_price_minor: 450000, vat_bp: 2000 },
    ]),
    created_by: owner.userId,
    retainer_project_id: projectId,
    retainer_minutes: 2400,
    retainer_overage_rate_minor: 12000,
    retainer_from: from,
    ...extra,
  })
  return id
}

/**
 * An issued advance of 4,500.00 + 20% VAT on the project for October, as advance_draft_create
 * dates it, billed to Maison Delorme's accounts desk. Answers its id.
 */
export async function issuedAdvance(projectId: string, number: string): Promise<string> {
  const id = crypto.randomUUID()
  await insertAppRow(db as never, "invoicing", "documents", {
    id,
    org_id: orgId,
    type: "invoice",
    status: "issued",
    number,
    year_of_issue: 2026,
    issued_at: "2026-10-01",
    issuer_profile_id: await issuerProfileId(),
    counterparty_contact_id: compta,
    counterparty_name: "Maison Delorme",
    counterparty_address: "4 rue des Lilas, 69002 Lyon",
    counterparty_country: "FR",
    counterparty_email: "compta@delorme.example",
    currency: "EUR",
    invoice_role: "advance",
    billing_project_id: projectId,
    service_period_start: "2026-10-01",
    service_period_end: "2026-10-31",
    subtotal_minor: 450000,
    tax_total_minor: 90000,
    grand_total_minor: 540000,
  })
  await insertAppRow(db as never, "invoicing", "document_lines", {
    id: crypto.randomUUID(),
    org_id: orgId,
    document_id: id,
    position: 1,
    description: "Advance on October",
    quantity: 1,
    unit_price_minor: 450000,
    line_kind: "service",
    tax_rate_bp: 2000,
    subtotal_minor: 450000,
    tax_minor: 90000,
    total_minor: 540000,
  })
  return id
}

export async function retainerTimebox(
  projectId: string,
  schedule: string,
  from: string,
  to: string,
) {
  await insertAppRow(db as never, "projects", "project_timeboxes", {
    id: crypto.randomUUID(),
    org_id: orgId,
    project_id: projectId,
    period_start: from,
    period_end: to,
    minutes: 2400,
    source: "retainer",
    source_ref: schedule,
    created_by: owner.userId,
  })
}

export const create = (card: Record<string, any>, opts: Parameters<typeof run>[2] = {}) =>
  run(
    reconcileCreateInvoice,
    { reconciliationId: card.reconciliationId, revision: card.revision },
    opts,
  )

/** A retainer project on 40 h at 4,500.00 and 120.00 above, with its timeboxes for the months. */
export async function retainerProject(months: string[], extra: Record<string, AppCell> = {}) {
  keys++
  const key = `INV${keys}`
  const made = await call<{ id: string }>("projects_createProject", {
    name: `Maison Delorme ${key}`,
    key,
    companyId: delorme,
    timeBudgets: true,
  })
  await awaitTimeFeatureSync(orgId)
  await call("projects_timePlanSet", { projectId: made.id, basis: "retainer" })
  const schedule = await retainerSchedule(made.id, "2026-01", extra)
  for (const m of months) {
    const last = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 0)).getUTCDate()
    await retainerTimebox(made.id, schedule, `${m}-01`, `${m}-${last}`)
  }
  return { id: made.id, key, schedule }
}

/** A task of a project closed on a day, with time on given days. */
export async function closedTask(
  projectId: string,
  title: string,
  closedOn: string | null,
  time: Array<[string, number]>,
  timebox?: string,
): Promise<string> {
  const task = await call<{ id: string }>("projects_createTask", {
    projectId,
    title,
    statusLabel: closedOn ? "done" : "todo",
    ...(timebox ? { timebox } : {}),
  })
  if (closedOn)
    await db.execute(
      drizzleSql`UPDATE app_projects.tasks SET completed_at = ${`${closedOn} 10:00+00`}::timestamptz WHERE id = ${task.id}::uuid`,
    )
  if (time.length > 0)
    await seedTaskTime(
      seedContext({ orgId, now: new Date() }),
      actorOf(owner.userId, ["*"]),
      time.map(([workDate, minutes]) => ({ taskId: task.id, projectId, workDate, minutes })),
    )
  return task.id
}

export const draftLinesOf = (documentId: unknown) =>
  db
    .execute(drizzleSql`
      SELECT description, quantity::text AS q, unit_price_minor::text AS p
        FROM app_invoicing.document_lines
       WHERE document_id = ${String(documentId)}::uuid ORDER BY position`)
    .then((r) =>
      extractRows<{ description: string; q: string; p: string }>(r).map(
        (l) => [l.description, Number(l.q), Number(l.p)] as const,
      ),
    )

/** Decide the issue approval of a draft as a person who can issue. */
export async function approveIssue(documentId: unknown) {
  const pending = extractRows<{ id: string }>(
    await db.execute(drizzleSql`
      SELECT id::text AS id FROM kernel.approval_requests
       WHERE org_id = ${orgId}::uuid AND tool_name = 'invoicing:invoice_issue'
         AND status = 'pending' AND current_payload->>'draft_id' = ${String(documentId)}`),
  )
  expect(pending).toHaveLength(1)
  return decideApproval({
    orgId,
    requestId: pending[0]!.id,
    actor: actorOf(owner.userId, FINANCE),
    decision: "approve",
  })
}

export const addTime = (projectId: string, taskId: string, time: Array<[string, number]>) =>
  seedTaskTime(
    seedContext({ orgId, now: new Date() }),
    actorOf(owner.userId, ["*"]),
    time.map(([workDate, minutes]) => ({ taskId, projectId, workDate, minutes })),
  )

export const setSchedule = (id: string, patch: { terms?: unknown; status?: string }) =>
  db.execute(drizzleSql`
    UPDATE app_invoicing.recurring_schedules
       SET retainer_terms = ${patch.terms === undefined ? null : JSON.stringify(patch.terms)}::jsonb,
           status = ${patch.status ?? "active"}
     WHERE id = ${id}::uuid`)

/** The terms of a retainer turned off from a month. */
export const offFrom = (month: string) => [
  {
    from: month,
    off: true,
    retainer_minutes: 0,
    retainer_overage_rate_minor: null,
    covers: "period_ended",
    lines: [{ description: "Upkeep", qty: 1, unit_price_minor: 100000, vat_bp: 2000 }],
  },
]

export const issuedOf = async (projectId: string) =>
  (await docsOf(projectId)).filter((d) => d.status === "issued")

/** Back-date a card's draft and its claims to a day, as if the invoice had been made then. */
export async function draftedOn(card: Record<string, any>, on: string) {
  await db.execute(
    drizzleSql`UPDATE app_projects.reconciliations SET drafted_at = ${`${on} 09:00+00`}::timestamptz
                WHERE id = ${card.reconciliationId}::uuid`,
  )
  await db.execute(
    drizzleSql`UPDATE app_projects.billing_claims
                  SET created_at = ${`${on} 09:00+00`}::timestamptz
                WHERE reconciliation_id = ${card.reconciliationId}::uuid`,
  )
}

export const proposal = (key: string, month: string, lines: unknown[] = [], extra: object = {}) =>
  run(reconcilePropose, { project: key, month, lines, ...extra })

export const lineOf = (name: string, ids: string[]) => ({ name, taskIds: ids, proofs: [] })

/** A monthly project billed by the day, with a company. */
export async function dailyProject() {
  keys++
  const key = `INV${keys}`
  const made = await call<{ id: string }>("projects_createProject", {
    name: `Maison Delorme ${key}`,
    key,
    companyId: delorme,
    timeBudgets: true,
  })
  await awaitTimeFeatureSync(orgId)
  await call("projects_timePlanSet", { projectId: made.id, basis: "daily" })
  await call("projects_billingTermsSet", { projectId: made.id, rate: 930, currency: "EUR" })
  return { id: made.id, key }
}

/** Build the world before the file's tests and take it down after them. */
export function useReconcileWorld(): void {
  beforeAll(async () => {
    await acquireTestLock()
    process.env.LIAISON_BUNDLED_APPS_FROM_SOURCE = "1"
    orgId = (await createTestOrg()).id
    await db.execute(
      drizzleSql`UPDATE kernel.organizations SET timezone = 'UTC' WHERE id = ${orgId}::uuid`,
    )
    owner = await minimal.adminSession(orgId)
    otherLead = await minimal.session(orgId, { role: "admin" })
    thread = await minimal.thread(orgId, owner.userId)
    await ensureAppsForOrg(orgId)
    await initSandboxPool()
    await initWorkerPool()
    await registerApps([invoicingDescriptor() as never], orgId)
    await primeOrgApps(orgId, 0)
    const ctx = seedContext({ orgId, now: new Date() })
    const people = new Map(
      await resolveContacts(ctx, actorOf(owner.userId, ["*"]), [
        { key: "erika", email: "erika@autre.example", name: "Erika Mustermann" },
        { key: "marc", email: "marc@delorme.example", name: "Marc Delorme" },
        { key: "compta", email: "compta@delorme.example", name: "Delorme accounts" },
        { key: "solo", email: "solo@seule.example", name: "Sacha Seule" },
        { key: "nue", email: "nadia@nue.example", name: "Nadia Nue" },
      ]),
    )
    const idOf = (key: string) => people.get(key)!.id
    erika = idOf("erika")
    compta = idOf("compta")
    solo = idOf("solo")
    const companies = await seedCompanies(
      ctx,
      actorOf(owner.userId, ["*"]),
      [
        {
          key: "delorme",
          name: "Maison Delorme",
          domain: "delorme.example",
          contactKeys: ["marc", "compta"],
        },
        { key: "autre", name: "Maison Autre", domain: "autre.example", contactKeys: ["erika"] },
        { key: "seule", name: "Maison Seule", domain: "seule.example", contactKeys: ["solo"] },
        { key: "vide", name: "Maison Vide", domain: "vide.example" },
        { key: "nue", name: "Maison Nue", domain: "nue.example", contactKeys: ["nue"] },
      ],
      { erika, marc: idOf("marc"), compta, solo, nue: idOf("nue") },
    )
    delorme = companies.delorme!
    seule = companies.seule!
    vide = companies.vide!
    nue = companies.nue!
    // Delorme's accounts desk has the billing address; Maison Seule's one person is its main contact.
    await asUser(actorOf(owner.userId, ["*"]), (tx) =>
      addAddress(tx as never, {
        orgId,
        userId: owner.userId,
        contactId: compta,
        fields: {
          role: "billing",
          street1: "4 rue des Lilas",
          postalCode: "69002",
          city: "Lyon",
          countryIso2: "FR",
        },
      }),
    )
    // Maison Seule's one person has an address that is not marked billing.
    await asUser(actorOf(owner.userId, ["*"]), (tx) =>
      addAddress(tx as never, {
        orgId,
        userId: owner.userId,
        contactId: solo,
        fields: {
          role: "other",
          street1: "9 quai Seul",
          postalCode: "13002",
          city: "Marseille",
          countryIso2: "FR",
        },
      }),
    )
    await db.execute(
      drizzleSql`UPDATE kernel.companies SET main_contact_id = ${solo}::uuid WHERE id = ${seule}::uuid`,
    )
    await db.execute(
      drizzleSql`UPDATE kernel.companies SET main_contact_id = ${idOf("nue")}::uuid WHERE id = ${nue}::uuid`,
    )
    const issuer = await invoicing(
      "settings_issuer_profile_create",
      {
        legal_name: "Studio Issuer SAS",
        country: "FR",
        vat_id: "FR40902000009",
        address: "1 rue de Test, 75011 Paris",
        siren: "902000009",
        legal_form: "SAS",
        share_capital: "10 000",
        rcs_city: "Paris",
        address_line1: "1 rue de Test",
        postcode: "75011",
        city: "Paris",
        country_code: "FR",
        default_currency: "EUR",
        default_language: "en",
      },
      ["invoicing:*"],
    )
    if (!(issuer.data as { id?: string } | undefined)?.id) {
      throw new Error(`no issuer profile: ${JSON.stringify(issuer)}`)
    }
    await registryIdentity(compta, "900000001", "MAISON DELORME")
    await registryIdentity(solo, "900000019", "MAISON SEULE")
  }, 300_000)

  afterAll(async () => {
    forgetOrgApps(orgId)
    await shutdownWorkerPool()
    await shutdownSandboxPool()
    await releaseTestLock()
  })
}

/** The next project key of this org (INV1, INV2, ...). */
export function nextKey(): string {
  keys++
  return `INV${keys}`
}
