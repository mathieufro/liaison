// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The month-end run on the real kernel, sandbox and Postgres: drafted on Friday, approved with no
// number taken, issued on Monday from 08:00 in Paris one transaction per draft. A failed draft
// rolls back alone; two issues racing on one approved row issue one document and take one number;
// a run draft is refused by invoice_issue; the issued document carries the period's key.
import { afterAll, afterEach, beforeAll, describe, expect, it, setSystemTime } from "bun:test"
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  type PDFRawStream,
} from "pdf-lib"
import { sql } from "~/db"
import type { UserContext } from "~/db/rls"
import { processOutboxBatch } from "~/infra/events/outbox-worker"
import { dispatchAppJobWithContext } from "~/infra/jobs/job-context"
import {
  deferJobWorkersUntilBootComplete,
  getJobQueue,
  JobsTestAccess,
  startDeferredJobWorkers,
} from "~/infra/jobs/jobs"
import { ObjectStorageTestAccess } from "~/infra/storage/object-storage"
import { redis } from "~/lib/redis"
import { decideApproval } from "~/modules/approvals/decide"
import { resetAppRegistries } from "~/modules/apps/app-registries"
import { executeTool, executeToolCore } from "~/modules/apps/execute-tool"
import { registerApps } from "~/modules/apps/runtime"
import { initSandboxPool, shutdownSandboxPool } from "~/modules/apps/sandbox/pool"
import { initWorkerPool, shutdownWorkerPool } from "~/modules/apps/sandbox/worker-pool"
import { AppDayCapTestAccess } from "~/modules/apps/usage/app-day-cap"
import { registerTranslatorConsumer } from "~/modules/attention/translator"
import { appDayKey } from "~/modules/org/caps"
import { extractPdfText } from "~/modules/pdf/pdf-text"
import { registerTemplate } from "~/modules/pdf/registry"
import { getFileBytes } from "~/modules/pdf/render"
import { insertSql } from "~/seed/factories/org/test-rows"
import * as minimal from "~/seed/tiers/minimal"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

const REPO_ROOT = join(import.meta.dir, "..", "..", "..", "..", "..")

function invoicingDescriptor(): Record<string, unknown> {
  const manifest = JSON.parse(
    readFileSync(join(REPO_ROOT, "bundled-apps", "invoicing", "app.manifest.json"), "utf8"),
  ) as Record<string, unknown>
  return {
    ...manifest,
    trusted: false,
    // As the image's own catalog artifact installs it: sandboxed, and vouched for.
    _firstParty: true,
    _format: "manifest",
    _bundlePath: join(
      REPO_ROOT,
      "bundled-apps",
      "invoicing",
      String(manifest.version),
      "bundle.js",
    ),
  }
}

async function registerInvoiceTemplate(): Promise<void> {
  const build = Bun.spawnSync(
    [
      process.execPath,
      "build",
      join(REPO_ROOT, "bundled-apps", "invoicing", "templates", "invoice.ts"),
      "--target",
      "bun",
      "--external",
      "node:*",
    ],
    { stdout: "pipe", stderr: "pipe" },
  )
  if (build.exitCode !== 0) throw new Error(`template build failed: ${build.stderr.toString()}`)
  let js = build.stdout.toString()
  const block = /export\s*\{([^}]*)\};?\s*$/.exec(js)
  const local = block?.[1]
    ?.split(",")
    .map((x) => x.trim())
    .map((x) => /^(\w+)\s+as\s+renderTemplate$/.exec(x)?.[1] ?? (x === "renderTemplate" ? x : null))
    .find((x) => x)
  if (!block || !local) throw new Error("template exports no renderTemplate")
  js = `${js.slice(0, block.index)}\nglobalThis.renderTemplate = ${local};\n`
  registerTemplate("invoicing", "invoicing:invoice_v1", js)
}

const SCOPES = [
  "invoicing:documents:read",
  "invoicing:documents:write",
  "invoicing:settings:read",
  "invoicing:settings:write",
  "invoicing:approve",
]
let ORG = ""
let actor: UserContext

type Row = Record<string, unknown>

async function tool(toolName: string, params: Row): Promise<{ data?: Row; error?: string }> {
  try {
    const res = await executeTool<Row>({
      toolName: `invoicing:${toolName}`,
      orgId: ORG,
      actor,
      params,
      origin: "human-ui",
    })
    return { data: res.data as Row }
  } catch (err) {
    const e = err as { message?: string; details?: { code?: string } }
    return { error: `${e.details?.code ?? ""} ${e.message ?? String(err)}` }
  }
}

/** A call the app's own background code makes (its job's `ctx.executeTool`). */
async function ownJobCall(toolName: string, params: Row): Promise<{ data?: Row; error?: string }> {
  const env = await executeToolCore({
    toolName: `invoicing:${toolName}`,
    orgId: ORG,
    actor: { actorType: "system", orgId: ORG, purpose: "job", scopes: ["invoicing:*"] },
    params,
    origin: "system",
    internalCall: { callerApp: "invoicing" },
  })
  if ("error" in env) return { error: `${env.error.code} ${env.error.message}` }
  return { data: ("data" in env ? env.data : undefined) as Row }
}

async function runJob(name: string): Promise<void> {
  const handler = JobsTestAccess.getHandler("invoicing", name)
  if (!handler) throw new Error(`${name} not registered`)
  await dispatchAppJobWithContext(
    handler,
    { orgId: ORG },
    { actorType: "system", orgId: ORG, purpose: "job", scopes: ["invoicing:*"] },
    "session",
  )
}

/**
 * An issuer in Paris with `n` monthly schedules due for their draft on Friday 27 November 2026.
 * `french`: its customers are French businesses, so its invoices are e-invoices. `schedule`: the
 * schedules' own columns.
 */
async function monthEnd(
  n: number,
  opts: { french?: boolean; schedule?: Row } = {},
): Promise<{ issuer: string; schedules: string[]; previous: string[] }> {
  const created = await tool("settings_issuer_profile_create", {
    legal_name: `Studio ${randomUUID().slice(0, 8)}`,
    country: "FR",
    legal_form: "SAS",
    share_capital: "10 000",
    rcs_city: "Paris",
    siren: "902000009",
    vat_id: "FR40902000009",
    address: "1 rue de Test, 75011 Paris",
    default_currency: "EUR",
    default_language: "en",
    ...(opts.french
      ? {
          siren: "902000009",
          address_line1: "1 rue de Test",
          postcode: "75011",
          city: "Paris",
          country_code: "FR",
        }
      : {}),
  })
  const issuer = String(created.data?.id)
  await sql`UPDATE app_invoicing.issuer_profiles SET timezone = 'Europe/Paris' WHERE id = ${issuer}`
  const schedules: string[] = []
  const previous: string[] = []
  for (let i = 1; i <= n; i++) {
    // A real contact with a billing address: each draft is made out to the contact as it reads now.
    const contact = await minimal.contact(
      ORG,
      `client${i}-${randomUUID().slice(0, 8)}@example.com`,
      { name: `Client ${i}` },
    )
    await minimal.contactAddress(ORG, contact, {
      role: "billing",
      ...(opts.french
        ? { street1: "10 rue Domestic", postalCode: "69002", city: "Lyon", countryIso2: "FR" }
        : {
            street1: `Hauptstrasse ${i}`,
            postalCode: "10115",
            city: "Berlin",
            countryIso2: "DE",
          }),
    })
    if (opts.french) {
      await sql.unsafe(
        insertSql("app_invoicing.counterparty_identities", {
          id: randomUUID(),
          org_id: ORG,
          contact_id: contact,
          customer_kind: "business",
          siren: "900000001",
          registry_name: `Client ${i}`,
          registry_line1: "10 rue Domestic",
          registry_postcode: "69002",
          registry_city: "Lyon",
          registry_country_code: "FR",
          registry_status: "A",
          registry_checked_at: "2026-10-01",
          source: "registry",
          confirmed_via: "auto",
          changed_at: "2026-10-01",
        }),
      )
    }
    const prev = randomUUID()
    const id = randomUUID()
    await sql.unsafe(
      insertSql("app_invoicing.documents", {
        id: prev,
        org_id: ORG,
        type: "invoice",
        status: "issued",
        issuer_profile_id: issuer,
        counterparty_contact_id: contact,
        counterparty_name: `Client ${i}`,
        counterparty_address: opts.french
          ? "10 rue Domestic, 69002 Lyon"
          : `Hauptstrasse ${i}, 10115 Berlin`,
        counterparty_country: opts.french ? "FR" : "DE",
        customer_kind: opts.french ? "business" : "individual",
        counterparty_email: `client${i}@example.com`,
        currency: "EUR",
        external_refs: { raw: "'{}'::jsonb" },
        lifecycle_log: { raw: "'[]'::jsonb" },
      }),
    )
    await sql.unsafe(
      insertSql("app_invoicing.recurring_schedules", {
        id,
        org_id: ORG,
        issuer_profile_id: issuer,
        contact_id: contact,
        status: "active",
        repeats: "month",
        billing_day: "last",
        lines: {
          raw: `'${JSON.stringify([{ description: `Retainer ${i} {period}`, qty: 1, unit_price_minor: 10000 * i, vat_bp: 2000, line_kind: "service" }])}'::jsonb`,
        },
        next_issue_on: "2026-11-30",
        next_draft_on: "2026-11-27",
        last_document_id: prev,
        created_by: actor.userId,
        ...opts.schedule,
      }),
    )
    schedules.push(id)
    previous.push(prev)
  }
  return { issuer, schedules, previous }
}

async function runOf(issuer: string): Promise<Row> {
  const [run] = await sql<
    Row[]
  >`SELECT id::text, status, approval_request_id, approved_by::text FROM app_invoicing.recurring_runs WHERE issuer_profile_id = ${issuer}`
  if (!run) throw new Error("no run")
  return run
}

async function itemsOf(runId: string): Promise<Row[]> {
  return sql<
    Row[]
  >`SELECT id::text, state, document_id::text, issued_number, position FROM app_invoicing.recurring_run_items WHERE run_id = ${runId} ORDER BY position`
}

async function documentsOf(issuer: string): Promise<Row[]> {
  return sql<
    Row[]
  >`SELECT id::text, status, number, number_int, external_ref, external_refs, lifecycle_log, to_char(issued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS issued_on, year_of_issue FROM app_invoicing.documents WHERE issuer_profile_id = ${issuer} AND (status = 'draft' OR external_ref IS NOT NULL) ORDER BY number_int NULLS LAST`
}

async function sequenceOf(issuer: string): Promise<number> {
  const [row] = await sql<
    Array<{ value: number | string }>
  >`SELECT value FROM kernel.app_sequences WHERE org_id = ${ORG} AND key = ${`invoicing:doc_number:${issuer}:invoice:2026`}`
  return Number(row?.value ?? 0)
}

/** Deliver the queued app events, so their attention items exist. */
async function drainOutbox(): Promise<void> {
  for (let i = 0; i < 50; i++) {
    if (!(await processOutboxBatch())) break
  }
}

/** Draft on Friday 27 November, approve the card, move the clock to Monday 30 November 08:30 Paris. */
async function draftAndApprove(n: number) {
  const fx = await monthEnd(n)
  setSystemTime(new Date("2026-11-27T09:00:00Z"))
  await runJob("recurring-draft")
  const run = await runOf(fx.issuer)
  expect(run.status).toBe("drafted")
  await decideApproval({
    orgId: ORG,
    requestId: String(run.approval_request_id),
    actor,
    decision: "approve",
  })
  setSystemTime(new Date("2026-11-30T07:30:00Z"))
  return { ...fx, runId: String(run.id) }
}

describe("the month-end run on the real kernel", () => {
  beforeAll(async () => {
    await acquireTestLock()
    // Every job here runs through `runJob`, at the clock the test set. A card approved inside the
    // issue window also enqueues `recurring-issue`; this process's job worker would run that one
    // too, at whatever clock the test moves to next, racing the test's own tick (one issues, the
    // other finds the row issued and returns before the PDF exists). The workers wait.
    deferJobWorkersUntilBootComplete()
    process.env.LIAISON_BUNDLED_APPS_FROM_SOURCE = "1"
    const org = await createTestOrg()
    ORG = org.id
    const admin = await minimal.person(ORG, { role: "admin" })
    actor = { actorType: "user", userId: admin.id, orgId: ORG, scopes: SCOPES, dimensionGrants: {} }
    await initSandboxPool()
    await initWorkerPool()
    await registerApps([invoicingDescriptor() as never], ORG)
    await registerInvoiceTemplate()
    // The attention items come from the app's events, through the outbox.
    registerTranslatorConsumer()
  }, 120_000)

  afterEach(async () => {
    setSystemTime()
    ObjectStorageTestAccess.resetClient()
    await sql`DROP TRIGGER IF EXISTS refuse_one_issue ON app_invoicing.documents`
    await sql`DROP TRIGGER IF EXISTS refuse_one_line ON app_invoicing.document_lines`
  })

  afterAll(async () => {
    setSystemTime()
    await sql`DROP FUNCTION IF EXISTS app_invoicing.refuse_one_issue_fn()`
    await sql`DROP FUNCTION IF EXISTS app_invoicing.refuse_one_line_fn()`
    // The jobs the approvals enqueued never run: the next file starts with none of this org's.
    const queued = await getJobQueue("invoicing", "recurring-issue").getJobs([
      "waiting",
      "prioritized",
      "delayed",
    ])
    for (const job of queued) {
      if ((job?.data as { orgId?: unknown } | undefined)?.orgId === ORG) await job.remove()
    }
    startDeferredJobWorkers()
    await shutdownWorkerPool()
    await shutdownSandboxPool()
    resetAppRegistries()
    await releaseTestLock()
  })

  it("approval records each item's hash and assigns no number", async () => {
    const fx = await draftAndApprove(2)
    const run = await runOf(fx.issuer)
    expect(run).toMatchObject({ status: "approved", approved_by: actor.userId })
    const items = await itemsOf(fx.runId)
    expect(items.map((i) => i.state)).toEqual(["approved", "approved"])
    const docs = await documentsOf(fx.issuer)
    expect(docs.every((d) => d.status === "draft" && d.number === null)).toBe(true)
    expect(await sequenceOf(fx.issuer)).toBe(0)
  }, 120_000)

  it("invoice_issue on a run draft is refused and names the run", async () => {
    const fx = await draftAndApprove(1)
    const [item] = await itemsOf(fx.runId)
    const res = await tool("invoice_issue", { draft_id: String(item?.document_id) })
    expect(JSON.stringify(res)).toContain("belongs to the month-end run")
    expect(JSON.stringify(res)).toContain(fx.runId)
    expect(await sequenceOf(fx.issuer)).toBe(0)
  }, 120_000)

  it("two issue ticks racing on one approved item issue one document and take one number", async () => {
    const fx = await draftAndApprove(1)
    const [item] = await itemsOf(fx.runId)
    await sql`UPDATE app_invoicing.recurring_runs SET status = 'issuing' WHERE id = ${fx.runId}`
    // A barrier: both calls are built, then released together on two connections.
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    const racer = async () => {
      await gate
      return ownJobCall("recurring_item_issue", { item_id: String(item?.id) })
    }
    const both = Promise.all([racer(), racer()])
    release()
    const results = await both
    const done = results.filter((r) => (r.data as Row | undefined)?.status === "completed")
    expect(done).toHaveLength(1)
    expect(JSON.stringify(results)).toContain("is already issued")
    const issued = (await documentsOf(fx.issuer)).filter((d) => d.number !== null)
    expect(issued).toHaveLength(1)
    expect(await sequenceOf(fx.issuer)).toBe(1)
  }, 120_000)

  it("a person, an API client and an MCP client cannot issue a run item; the app's own call before the window is refused too", async () => {
    const fx = await draftAndApprove(1)
    const [item] = await itemsOf(fx.runId)
    const params = { item_id: String(item?.id) }
    // A person's click (the REST tool route) and an MCP client, both holding the tool's scope.
    const person = await tool("recurring_item_issue", params)
    expect(person.error).toContain("internal use")
    const mcp = await executeToolCore({
      toolName: "invoicing:recurring_item_issue",
      orgId: ORG,
      actor,
      params,
      origin: "mcp",
    })
    expect("error" in mcp ? mcp.error.code : mcp).toBe("forbidden")
    // The app's own call on Monday 07:59 in Paris, before the 08:00 window.
    setSystemTime(new Date("2026-11-30T06:59:00Z"))
    const early = await ownJobCall("recurring_item_issue", params)
    expect(early.error).toContain("outside_issue_window")
    expect(early.error).toContain("no number was used")
    // Past the last issue day.
    setSystemTime(new Date("2026-12-12T09:00:00Z"))
    const late = await ownJobCall("recurring_item_issue", params)
    expect(late.error).toContain("outside_issue_window")
    expect((await itemsOf(fx.runId)).map((i) => i.state)).toEqual(["approved"])
    expect(await sequenceOf(fx.issuer)).toBe(0)
    // In the window the same call issues.
    setSystemTime(new Date("2026-11-30T07:30:00Z"))
    expect((await ownJobCall("recurring_item_issue", params)).data?.status).toBe("completed")
  }, 120_000)

  it("after issue the item, external_ref and the change log all name the issued document", async () => {
    const fx = await draftAndApprove(1)
    const [before] = await itemsOf(fx.runId)
    await runJob("recurring-issue")
    const [after] = await itemsOf(fx.runId)
    const [doc] = (await documentsOf(fx.issuer)).filter((d) => d.number !== null)
    expect(after?.document_id).toBe(String(doc?.id))
    expect(after?.document_id).not.toBe(before?.document_id)
    expect(doc?.external_ref).toBe(`recurring:${fx.schedules[0]}:2026-11`)
    expect((doc?.external_refs as Row | undefined)?.recurring_run_item_id).toBe(after?.id)
    expect(JSON.stringify(doc?.lifecycle_log)).toContain("drafted")
    // Legal date: Monday 30 November in Paris, numbered in 2026.
    expect(doc).toMatchObject({ issued_on: "2026-11-30", year_of_issue: 2026 })
    expect((await runOf(fx.issuer)).status).toBe("issued")
    const draftLeft =
      await sql`SELECT id FROM app_invoicing.documents WHERE id = ${String(before?.document_id)}`
    expect(draftLeft).toHaveLength(0)
  }, 120_000)

  it("a forced failure on item 4 of 7 leaves 6 issued with consecutive numbers, item 4 an unnumbered draft, the sequence advanced by 6, the run partial and one attention item naming it", async () => {
    const fx = await draftAndApprove(7)
    const items = await itemsOf(fx.runId)
    const fourth = items[3]
    const [draft4] = await sql<
      Row[]
    >`SELECT external_ref FROM app_invoicing.documents WHERE id = ${String(fourth?.document_id)}`
    // The issued document of item 4 cannot be written: its number is taken, then refused.
    await sql.unsafe(`CREATE OR REPLACE FUNCTION app_invoicing.refuse_one_issue_fn() RETURNS trigger AS $$
      BEGIN IF NEW.external_ref = '${String(draft4?.external_ref)}' AND NEW.number IS NOT NULL THEN RAISE EXCEPTION 'forced failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`)
    await sql.unsafe(
      `CREATE TRIGGER refuse_one_issue BEFORE INSERT OR UPDATE ON app_invoicing.documents FOR EACH ROW EXECUTE FUNCTION app_invoicing.refuse_one_issue_fn()`,
    )
    await runJob("recurring-issue")
    const after = await itemsOf(fx.runId)
    expect(after.map((i) => i.state)).toEqual([
      "issued",
      "issued",
      "issued",
      "failed",
      "issued",
      "issued",
      "issued",
    ])
    const numbered = (await documentsOf(fx.issuer))
      .filter((d) => d.number_int !== null)
      .map((d) => Number(d.number_int))
    expect(numbered).toEqual([1, 2, 3, 4, 5, 6])
    const [d4] = await sql<
      Row[]
    >`SELECT status, number FROM app_invoicing.documents WHERE id = ${String(fourth?.document_id)}`
    expect(d4).toMatchObject({ status: "draft", number: null })
    expect(await sequenceOf(fx.issuer)).toBe(6)
    expect((await runOf(fx.issuer)).status).toBe("partial")
    await drainOutbox()
    const attention = await sql<
      Row[]
    >`SELECT summary FROM kernel.attention_events WHERE org_id = ${ORG} AND user_id = ${actor.userId} AND kind = 'invoicing:recurring_run.partial'`
    expect(attention).toHaveLength(1)
    // A person's line: the customer, the amount and why, never the draft id or the agent's text.
    const [c4] = await sql<
      Row[]
    >`SELECT counterparty_name FROM app_invoicing.documents WHERE id = ${String(fourth?.document_id)}`
    const line = String(attention[0]?.summary)
    expect(line).toContain(String(c4?.counterparty_name))
    expect(line).not.toContain(String(fourth?.document_id))
    expect(line).not.toContain("__")
  }, 180_000)

  it("running the job twice at the same time makes one run, one item and one draft per schedule, and one approval", async () => {
    const fx = await monthEnd(3)
    setSystemTime(new Date("2026-11-27T09:00:00Z"))
    await Promise.all([runJob("recurring-draft"), runJob("recurring-draft")])
    const runs = await sql<
      Row[]
    >`SELECT id::text FROM app_invoicing.recurring_runs WHERE issuer_profile_id = ${fx.issuer}`
    expect(runs).toHaveLength(1)
    const runId = String(runs[0]?.id)
    expect(await itemsOf(runId)).toHaveLength(3)
    const drafts = await sql<
      Row[]
    >`SELECT id FROM app_invoicing.documents WHERE issuer_profile_id = ${fx.issuer} AND status = 'draft'`
    expect(drafts).toHaveLength(3)
    const cards = await sql<
      Row[]
    >`SELECT route_person_id::text FROM kernel.approval_requests WHERE org_id = ${ORG} AND tool_name LIKE '%recurring_run_issue' AND tool_params->>'run_id' = ${runId}`
    expect(cards).toHaveLength(1)
    // The card is for the rows' account manager (the run's approval route).
    expect(cards[0]?.route_person_id).toBe(actor.userId)
  }, 120_000)

  it("a failure between a draft and its lines leaves no draft, and the next tick writes it whole", async () => {
    const fx = await monthEnd(2)
    setSystemTime(new Date("2026-11-27T09:00:00Z"))
    // The line of the second schedule cannot be written: its document is already inserted.
    await sql.unsafe(`CREATE OR REPLACE FUNCTION app_invoicing.refuse_one_line_fn() RETURNS trigger AS $$
      BEGIN IF NEW.description LIKE 'Retainer 2 %' THEN RAISE EXCEPTION 'forced line failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`)
    await sql.unsafe(
      `CREATE TRIGGER refuse_one_line BEFORE INSERT ON app_invoicing.document_lines FOR EACH ROW EXECUTE FUNCTION app_invoicing.refuse_one_line_fn()`,
    )
    await runJob("recurring-draft")
    const draftOf = async (schedule: string | undefined): Promise<Row[]> => [
      ...(await sql<
        Row[]
      >`SELECT d.id::text, (SELECT count(*)::int FROM app_invoicing.document_lines l WHERE l.document_id = d.id) AS lines FROM app_invoicing.documents d WHERE d.external_ref = ${`recurring:${schedule}:2026-11`}`),
    ]
    expect(await draftOf(fx.schedules[0])).toEqual([{ id: expect.any(String), lines: 1 }])
    expect(await draftOf(fx.schedules[1])).toEqual([])
    const run = await runOf(fx.issuer)
    expect(await itemsOf(String(run.id))).toHaveLength(1)
    await sql`DROP TRIGGER refuse_one_line ON app_invoicing.document_lines`
    setSystemTime(new Date("2026-11-27T10:00:00Z"))
    await runJob("recurring-draft")
    expect(await draftOf(fx.schedules[1])).toEqual([{ id: expect.any(String), lines: 1 }])
    const items = await itemsOf(String(run.id))
    expect(items.map((i) => i.state)).toEqual(["ready", "ready"])
  }, 120_000)

  it("a forced second draft, item or run for a period fails on the unique keys", async () => {
    const fx = await monthEnd(1)
    setSystemTime(new Date("2026-11-27T09:00:00Z"))
    await runJob("recurring-draft")
    const run = await runOf(fx.issuer)
    const [item] = await sql<
      Row[]
    >`SELECT schedule_id::text, period_key, document_id::text FROM app_invoicing.recurring_run_items WHERE run_id = ${String(run.id)}`
    const code = async (q: Promise<unknown>) => {
      try {
        await q
        return "inserted"
      } catch (err) {
        return String((err as { code?: string }).code)
      }
    }
    const secondDraft = sql.unsafe(
      insertSql("app_invoicing.documents", {
        org_id: ORG,
        type: "invoice",
        status: "draft",
        issuer_profile_id: fx.issuer,
        currency: "EUR",
        external_ref: `recurring:${fx.schedules[0]}:2026-11`,
        external_refs: { raw: "'{}'::jsonb" },
        lifecycle_log: { raw: "'[]'::jsonb" },
      }),
    )
    expect(await code(secondDraft)).toBe("23505")
    const secondItem = sql.unsafe(
      insertSql("app_invoicing.recurring_run_items", {
        org_id: ORG,
        run_id: String(run.id),
        source: "schedule",
        schedule_id: String(item?.schedule_id),
        period_key: String(item?.period_key),
        period_start: "2026-11-01",
        period_end: "2026-11-30",
        document_id: String(item?.document_id),
        position: 2,
        state: "ready",
      }),
    )
    expect(await code(secondItem)).toBe("23505")
    const secondRun = sql.unsafe(
      insertSql("app_invoicing.recurring_runs", {
        org_id: ORG,
        issuer_profile_id: fx.issuer,
        issue_on: "2026-11-30",
        latest_issue_on: "2026-12-10",
        period_label: "November 2026",
      }),
    )
    expect(await code(secondRun)).toBe("23505")
  }, 120_000)

  it("a one-off issued between items 3 and 4 takes the next number and dates never decrease", async () => {
    const fx = await draftAndApprove(6)
    await sql`UPDATE app_invoicing.recurring_runs SET status = 'issuing' WHERE id = ${fx.runId}`
    const items = await itemsOf(fx.runId)
    for (const item of items.slice(0, 3)) {
      const res = await ownJobCall("recurring_item_issue", { item_id: String(item.id) })
      expect((res.data as Row | undefined)?.status).toBe("completed")
    }
    const oneOff = await tool("invoice_create_and_issue", {
      counterparty: {
        legal_name: "Erika Mustermann",
        country: "DE",
        address: "Hauptstrasse 1, 10115 Berlin",
        email: "erika@example.com",
        customer_kind: "individual",
      },
      issuer_profile_id: fx.issuer,
      currency: "EUR",
      operation_category: "services",
      items: [
        { description: "Workshop", quantity: "1", unit_price_minor: 50000, line_kind: "service" },
      ],
    })
    const oneOffId = String(oneOff.data?.document_id)
    await runJob("recurring-issue")
    const issued = await sql<
      Row[]
    >`SELECT id::text, number_int, issued_at FROM app_invoicing.documents WHERE issuer_profile_id = ${fx.issuer} AND number IS NOT NULL AND id <> ALL(${fx.previous}::uuid[]) ORDER BY number_int`
    expect(issued.map((d) => Number(d.number_int))).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(issued[3]?.id).toBe(oneOffId)
    const dates = issued.map((d) => new Date(String(d.issued_at)).getTime())
    expect(dates).toEqual([...dates].sort((a, b) => a - b))
    expect((await runOf(fx.issuer)).status).toBe("issued")
  }, 180_000)

  it("a left-out draft uses no number and the others stay consecutive", async () => {
    const fx = await draftAndApprove(4)
    const items = await itemsOf(fx.runId)
    await sql`UPDATE app_invoicing.recurring_run_items SET state = 'left_out' WHERE id = ${String(items[1]?.id)}`
    await runJob("recurring-issue")
    const after = await itemsOf(fx.runId)
    expect(after.map((i) => i.state)).toEqual(["issued", "left_out", "issued", "issued"])
    const [left] = await sql<
      Row[]
    >`SELECT status, number FROM app_invoicing.documents WHERE id = ${String(items[1]?.document_id)}`
    expect(left).toMatchObject({ status: "draft", number: null })
    expect(await sequenceOf(fx.issuer)).toBe(3)
    expect((await runOf(fx.issuer)).status).toBe("issued")
  }, 180_000)

  it("sixty items cross three ticks and the run stays issuing until done", async () => {
    const fx = await draftAndApprove(60)
    const issuedCount = async () =>
      (await itemsOf(fx.runId)).filter((i) => i.state === "issued").length
    await runJob("recurring-issue")
    expect(await issuedCount()).toBe(25)
    expect((await runOf(fx.issuer)).status).toBe("issuing")
    await runJob("recurring-issue")
    expect(await issuedCount()).toBe(50)
    expect((await runOf(fx.issuer)).status).toBe("issuing")
    await runJob("recurring-issue")
    expect(await issuedCount()).toBe(60)
    expect((await runOf(fx.issuer)).status).toBe("issued")
    expect(await sequenceOf(fx.issuer)).toBe(60)
  }, 900_000)

  it("an org at its app day cap on the last issue day sees the hold once, nothing issues, and the next day the run is late, never silently", async () => {
    const decider = await minimal.person(ORG, { role: "member" })
    await minimal.grantScope(decider.id, "invoicing:approve")
    const seat = await minimal.person(ORG, { role: "member" })
    await minimal.grantScope(seat.id, "invoicing:documents:write")
    const fx = await draftAndApprove(1)
    // Monday 30 November, 08:30 in Paris: the issue day is also the last issue day.
    AppDayCapTestAccess.setReader(async () => ({
      appRunsPerDay: 1,
      appBridgeCallsPerDay: null,
      appCpuMsPerDay: null,
    }))
    const key = appDayKey("appRunsPerDay", ORG, "2026-11-30")
    await redis.set(key, "5")
    try {
      await runJob("recurring-issue")
      await runJob("recurring-issue")
      await drainOutbox()
      const held = await sql<
        Row[]
      >`SELECT summary FROM kernel.attention_events WHERE org_id = ${ORG} AND user_id = ${actor.userId} AND kind = 'invoicing:recurring_run.held'`
      expect(held).toHaveLength(1)
      expect(String(held[0]?.summary)).toContain("held until 2026-12-01")
      const told = await sql<
        Row[]
      >`SELECT user_id::text AS id FROM kernel.attention_events WHERE org_id = ${ORG} AND kind = 'invoicing:recurring_run.held'`
      expect(told.map((r) => r.id)).toContain(decider.id)
      expect(told.map((r) => r.id)).not.toContain(seat.id)
      expect(await sequenceOf(fx.issuer)).toBe(0)
      expect((await itemsOf(fx.runId)).map((i) => i.state)).toEqual(["approved"])
    } finally {
      await redis.del(key)
      AppDayCapTestAccess.setReader(null)
    }
    // Tuesday 1 December: the cap is gone, the last day has passed; nothing issues by itself.
    setSystemTime(new Date("2026-12-01T06:00:00Z"))
    await runJob("recurring-issue")
    await runJob("recurring-legal-date")
    await drainOutbox()
    expect(await sequenceOf(fx.issuer)).toBe(0)
    expect((await runOf(fx.issuer)).status).toBe("late")
    const late = await sql<
      Row[]
    >`SELECT id FROM kernel.attention_events WHERE org_id = ${ORG} AND user_id = ${actor.userId} AND kind = 'invoicing:recurring_run.late' AND entity_id = ${fx.runId}`
    expect(late).toHaveLength(1)
  }, 180_000)

  /** A row added to a run by hand, for a French private customer, with no tax rate on its line. */
  const addRow = (runId: string, over: Row = {}) =>
    tool("drafts_create", {
      type: "invoice",
      run_id: runId,
      counterparty_contact_id: null,
      counterparty_name: "Camille Rousseau",
      counterparty_email: "camille@example.com",
      counterparty_address: "3 rue des Lilas, 69001 Lyon",
      counterparty_country: "FR",
      customer_kind: "individual",
      items: [{ description: "Extra hour", quantity: "1", unit_price_minor: "10000" }],
      ...over,
    })

  const docById = async (id: unknown) =>
    (
      await sql<
        Row[]
      >`SELECT status, number, grand_total_minor::text AS total, operation_category, approved_by::text AS approved_by,
               to_char(due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS due, to_char(issued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS issued_on,
               service_period_start::text AS ps, service_period_end::text AS pe
          FROM app_invoicing.documents WHERE id = ${String(id)}`
    )[0] as Row

  const approve = (requestId: unknown, by: UserContext = actor) =>
    decideApproval({ orgId: ORG, requestId: String(requestId), actor: by, decision: "approve" })

  const cardItemsOf = async (requestId: unknown) => {
    const [row] = await sql<
      Row[]
    >`SELECT current_payload AS p FROM kernel.approval_requests WHERE id = ${String(requestId)}`
    return (row as { p: { items: Array<{ document_id: string; total_minor: string }> } }).p.items
  }

  it("a row added by hand issues exactly what its card showed, and the run says who approved it last", async () => {
    const second = await minimal.person(ORG, { role: "admin" })
    const fx = await draftAndApprove(1)
    setSystemTime(new Date("2026-11-27T10:00:00Z"))
    const added = await addRow(fx.runId)
    expect(added.error).toBeUndefined()
    const draftId = String(added.data?.draft_id)
    // A person's own call cannot ask for a decision: the run's job stages the card.
    await runJob("recurring-issue")
    const card = (await runOf(fx.issuer)).approval_request_id
    const shown = (await cardItemsOf(card)).find((i) => i.document_id === draftId)
    expect(shown?.total_minor).toBe("12000")
    await approve(card, {
      actorType: "user",
      userId: second.id,
      orgId: ORG,
      scopes: SCOPES,
      dimensionGrants: {},
    })
    expect((await runOf(fx.issuer)).approved_by).toBe(second.id)
    setSystemTime(new Date("2026-11-30T07:30:00Z"))
    await runJob("recurring-issue")
    const items = await itemsOf(fx.runId)
    expect(items.map((i) => i.state)).toEqual(["issued", "issued"])
    expect(await docById(items[1]?.document_id)).toMatchObject({
      status: "issued",
      total: "12000",
      operation_category: "services",
      due: "2026-12-30",
      ps: "2026-11-01",
      pe: "2026-11-30",
      approved_by: second.id,
    })
    expect(await docById(items[0]?.document_id)).toMatchObject({ approved_by: actor.userId })
  }, 180_000)

  it("a row whose amount is not the approved one takes no number and asks again, then issues at the amount shown", async () => {
    const fx = await draftAndApprove(1)
    const [item] = await itemsOf(fx.runId)
    await sql`UPDATE app_invoicing.recurring_run_items SET approved_total_minor = 10000 WHERE id = ${String(item?.id)}`
    await runJob("recurring-issue")
    expect((await itemsOf(fx.runId)).map((i) => i.state)).toEqual(["waiting_reapproval"])
    expect(await sequenceOf(fx.issuer)).toBe(0)
    const card = (await runOf(fx.issuer)).approval_request_id
    const [row] = await cardItemsOf(card)
    expect(row?.total_minor).toBe("12000")
    await approve(card)
    await runJob("recurring-issue")
    const [after] = await itemsOf(fx.runId)
    expect(after?.state).toBe("issued")
    expect(await docById(after?.document_id)).toMatchObject({ total: "12000" })
    expect(await sequenceOf(fx.issuer)).toBe(1)
  }, 180_000)

  it("a late run's card issues the rows approved on it, dated that day, and a row taken out never issues", async () => {
    const fx = await monthEnd(2)
    setSystemTime(new Date("2026-11-27T09:00:00Z"))
    await runJob("recurring-draft")
    const run = await runOf(fx.issuer)
    const runId = String(run.id)
    setSystemTime(new Date("2026-12-03T06:00:00Z"))
    await runJob("recurring-legal-date")
    await runJob("recurring-legal-date")
    const late = await runOf(fx.issuer)
    expect(late.status).toBe("late")
    expect(late.approval_request_id).not.toBe(run.approval_request_id)
    const cards = await sql<
      Row[]
    >`SELECT status, summary->>'title' AS title FROM kernel.approval_requests
       WHERE org_id = ${ORG} AND tool_name = 'invoicing:recurring_run_issue' AND current_payload->>'run_id' = ${runId}
       ORDER BY created_at`
    expect(cards.map((c) => c.status)).toEqual(["cancelled", "pending"])
    expect(String(cards[1]?.title)).toStartWith("Late: the invoices of November 2026")
    const items = await itemsOf(runId)
    const dropped = await tool("drafts_discard", {
      draft_id: String(items[0]?.document_id),
      applies: "this_month",
    })
    expect(dropped.error).toBeUndefined()
    // Nothing issues before a person approves the late card.
    await runJob("recurring-issue")
    expect(await sequenceOf(fx.issuer)).toBe(0)
    await approve(late.approval_request_id)
    await runJob("recurring-issue")
    await runJob("recurring-issue")
    const after = await itemsOf(runId)
    expect(after.map((i) => i.state)).toEqual(["left_out", "issued"])
    expect(await sequenceOf(fx.issuer)).toBe(1)
    expect(await docById(after[1]?.document_id)).toMatchObject({
      issued_on: "2026-12-03",
      due: "2027-01-02",
    })
    expect((await runOf(fx.issuer)).status).toBe("issued")
    // Its period is billed: the schedule drafts December next, never November again.
    await runJob("recurring-draft")
    expect(
      (await documentsOf(fx.issuer)).filter((d) => String(d.external_ref).endsWith(":2026-11")),
    ).toHaveLength(2)
    await runJob("recurring-legal-date")
    expect((await runOf(fx.issuer)).status).toBe("issued")
  }, 240_000)

  /** What the stored file of an issued invoice says: its text, and the e-invoice data inside it. */
  const issuedBytes = async (documentId: unknown) => {
    const [d] = await sql<
      Row[]
    >`SELECT pdf_file_id::text AS pdf, pdf_status, regime FROM app_invoicing.documents WHERE id = ${String(documentId)}`
    const bytes = await getFileBytes(null, String(d?.pdf))
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false })
    const af = pdf.catalog.lookupMaybe(PDFName.of("AF"), PDFArray)
    const file = af
      ? (pdf.context
          .lookup(af.get(0), PDFDict)
          .lookup(PDFName.of("EF"), PDFDict)
          .lookup(PDFName.of("F")) as PDFRawStream)
      : null
    return {
      regime: d?.regime,
      text: await extractPdfText(bytes),
      xml: file ? new TextDecoder().decode(decodePDFRawStream(file).decode()) : "",
    }
  }
  const versionOf = async (documentId: unknown) =>
    (
      await sql<
        Row[]
      >`SELECT updated_at::text AS at FROM app_invoicing.documents WHERE id = ${String(documentId)}`
    )[0]?.at
  const dueInXml = (xml: string) =>
    /<ram:DueDateDateTime>\s*<udt:DateTimeString[^>]*>(\d{8})</.exec(xml)?.[1]
  const issuedInXml = (xml: string) =>
    /<ram:IssueDateTime>\s*<udt:DateTimeString[^>]*>(\d{8})</.exec(xml)?.[1]

  it("a due date its terms gave counts from the day the invoice issues, on the row, the PDF and the e-invoice data alike", async () => {
    // Approved on its late card on 3 December, issued on the 4th, half past midnight in Paris.
    const fx = await monthEnd(1, { french: true, schedule: { due_rule: "on_issue" } })
    setSystemTime(new Date("2026-11-27T09:00:00Z"))
    await runJob("recurring-draft")
    setSystemTime(new Date("2026-12-03T06:00:00Z"))
    await runJob("recurring-legal-date")
    const late = await runOf(fx.issuer)
    await approve(late.approval_request_id)
    setSystemTime(new Date("2026-12-03T23:30:00Z"))
    await runJob("recurring-issue")
    const [item] = await itemsOf(String(late.id))
    expect(item?.state).toBe("issued")
    expect(await docById(item?.document_id)).toMatchObject({
      issued_on: "2026-12-04",
      due: "2026-12-04",
    })
    const b = await issuedBytes(item?.document_id)
    expect(b.regime).toBe("e_invoice")
    expect([issuedInXml(b.xml), dueInXml(b.xml)]).toEqual(["20261204", "20261204"])
    expect(b.text).not.toContain("Dec 3, 2026")
    expect(
      b.text.match(/Dec 4, 2026|2026-12-04|04\/12\/2026|4 Dec 2026/g)?.length,
    ).toBeGreaterThanOrEqual(2)
  }, 240_000)

  it("a run approved two days after its issue day counts its terms from the day it issues, and keeps a date a person set", async () => {
    const fx = await monthEnd(2, {
      french: true,
      schedule: {
        due_rule: "days_n",
        due_days: 10,
        next_issue_on: "2026-11-25",
        next_draft_on: "2026-11-23",
      },
    })
    setSystemTime(new Date("2026-11-23T09:00:00Z"))
    await runJob("recurring-draft")
    const run = await runOf(fx.issuer)
    const [a, b] = await itemsOf(String(run.id))
    const edited = await tool("drafts_update", {
      draft_id: String(a?.document_id),
      applies: "this_month",
      if_unchanged_since: await versionOf(a?.document_id),
      patch: { due_at: "2027-01-15" },
    })
    expect(edited.error).toBeUndefined()
    setSystemTime(new Date("2026-11-27T09:00:00Z"))
    await approve((await runOf(fx.issuer)).approval_request_id)
    await runJob("recurring-issue")
    const after = await itemsOf(String(run.id))
    expect(after.map((i) => i.state)).toEqual(["issued", "issued"])
    expect(await docById(after[0]?.document_id)).toMatchObject({
      issued_on: "2026-11-27",
      due: "2027-01-15",
    })
    expect(await docById(after[1]?.document_id)).toMatchObject({
      issued_on: "2026-11-27",
      due: "2026-12-07",
    })
    expect(dueInXml((await issuedBytes(after[0]?.document_id)).xml)).toBe("20270115")
    expect(dueInXml((await issuedBytes(after[1]?.document_id)).xml)).toBe("20261207")
    expect(b).toBeDefined()
  }, 240_000)

  it("a date a person set that has passed is never before the issue day", async () => {
    const fx = await monthEnd(1, { french: true })
    setSystemTime(new Date("2026-11-27T09:00:00Z"))
    await runJob("recurring-draft")
    const run = await runOf(fx.issuer)
    const [a] = await itemsOf(String(run.id))
    const edited = await tool("drafts_update", {
      draft_id: String(a?.document_id),
      applies: "this_month",
      if_unchanged_since: await versionOf(a?.document_id),
      patch: { due_at: "2026-11-28" },
    })
    expect(edited.error).toBeUndefined()
    await approve((await runOf(fx.issuer)).approval_request_id)
    setSystemTime(new Date("2026-11-30T07:30:00Z"))
    await runJob("recurring-issue")
    const [after] = await itemsOf(String(run.id))
    expect(await docById(after?.document_id)).toMatchObject({
      issued_on: "2026-11-30",
      due: "2026-11-30",
    })
    expect(dueInXml((await issuedBytes(after?.document_id)).xml)).toBe("20261130")
  }, 240_000)

  /** A run already late before this build: what its job left of it. */
  async function lateBefore(
    n: number,
    state: (runId: string, items: Row[], card: string) => Promise<void>,
  ) {
    const fx = await monthEnd(n)
    setSystemTime(new Date("2026-11-27T09:00:00Z"))
    await runJob("recurring-draft")
    const run = await runOf(fx.issuer)
    const runId = String(run.id)
    await state(runId, await itemsOf(runId), String(run.approval_request_id))
    await sql`UPDATE app_invoicing.recurring_runs SET status = 'late' WHERE id = ${runId}`
    setSystemTime(new Date("2027-01-05T06:00:00Z"))
    await runJob("recurring-issue")
    await runJob("recurring-legal-date")
    await runJob("recurring-legal-date")
    const cards = await sql<
      Row[]
    >`SELECT id::text AS id, status, summary->>'title' AS title FROM kernel.approval_requests
       WHERE org_id = ${ORG} AND tool_name = 'invoicing:recurring_run_issue' AND current_payload->>'run_id' = ${runId}
       ORDER BY created_at`
    return { ...fx, runId, cards }
  }
  /** Its one late card, decided: every row of it issues. */
  async function issuesFrom(r: Awaited<ReturnType<typeof lateBefore>>, states: string[]) {
    const waiting = r.cards.filter((c) => c.status === "pending")
    expect(waiting).toHaveLength(1)
    expect(String(waiting[0]?.title)).toStartWith("Late: the invoices of November 2026")
    await approve(waiting[0]?.id)
    await runJob("recurring-issue")
    await runJob("recurring-issue")
    expect((await itemsOf(r.runId)).map((i) => i.state)).toEqual(states)
    expect((await runOf(r.issuer)).status).toBe("issued")
  }

  it("a run already late whose rows were approved gets its late card", async () => {
    const r = await lateBefore(2, async (_runId, _items, card) => {
      await approve(card)
    })
    await issuesFrom(r, ["issued", "issued"])
  }, 240_000)

  it("a run already late with failed rows beside issued ones gets its late card for the failed ones", async () => {
    const r = await lateBefore(2, async (runId, items, card) => {
      await approve(card)
      setSystemTime(new Date("2026-11-30T07:30:00Z"))
      await sql`UPDATE app_invoicing.recurring_run_items SET state = 'failed' WHERE id = ${String(items[1]?.id)}`
      await runJob("recurring-issue")
      expect((await itemsOf(runId)).map((i) => i.state)).toEqual(["issued", "failed"])
    })
    await issuesFrom(r, ["issued", "issued"])
  }, 240_000)

  it("a run already late whose card was rejected before its last day gets its late card", async () => {
    const r = await lateBefore(1, async (_runId, _items, card) => {
      await decideApproval({ orgId: ORG, requestId: card, actor, decision: "deny", reason: "wait" })
    })
    await issuesFrom(r, ["issued"])
  }, 240_000)

  it("a run already late with its old card waiting has that card replaced by a late one", async () => {
    const r = await lateBefore(1, async () => {})
    expect(r.cards.map((c) => c.status)).toEqual(["cancelled", "pending"])
    await issuesFrom(r, ["issued"])
  }, 240_000)

  it("a late card a person rejected is not asked again by the jobs", async () => {
    const r = await lateBefore(1, async () => {})
    const waiting = r.cards.find((c) => c.status === "pending")
    await decideApproval({
      orgId: ORG,
      requestId: String(waiting?.id),
      actor,
      decision: "deny",
      reason: "no",
    })
    for (const at of ["2027-01-06T06:00:00Z", "2027-01-07T06:00:00Z"]) {
      setSystemTime(new Date(at))
      await runJob("recurring-issue")
      await runJob("recurring-legal-date")
    }
    const [n] = await sql<
      Array<{ n: number }>
    >`SELECT count(*)::int AS n FROM kernel.approval_requests
       WHERE org_id = ${ORG} AND tool_name = 'invoicing:recurring_run_issue' AND current_payload->>'run_id' = ${r.runId}`
    expect(n?.n).toBe(2)
  }, 240_000)

  it("the Home rows of a run reach the people who can decide it, never a seat that only writes documents, and say no deadline the card says", async () => {
    const decider = await minimal.person(ORG, { role: "member" })
    await minimal.grantScope(decider.id, "invoicing:documents:write")
    await minimal.grantScope(decider.id, "invoicing:approve")
    const seat = await minimal.person(ORG, { role: "member" })
    await minimal.grantScope(seat.id, "invoicing:documents:write")
    const rowsOf = async (userId: string, kind: string, entityId: string) =>
      sql<
        Row[]
      >`SELECT summary FROM kernel.attention_events WHERE org_id = ${ORG} AND user_id = ${userId} AND kind = ${`invoicing:recurring_run.${kind}`} AND entity_id = ${entityId}`

    // Due: a run nobody decided on its last day.
    const fx = await monthEnd(1)
    setSystemTime(new Date("2026-11-27T09:00:00Z"))
    await runJob("recurring-draft")
    const run = await runOf(fx.issuer)
    const runId = String(run.id)
    setSystemTime(new Date("2026-11-28T06:00:00Z"))
    await runJob("recurring-legal-date")
    await drainOutbox()
    const due = await rowsOf(decider.id, "due", runId)
    expect(due.map((r) => r.summary)).toEqual([
      "The month-end run for November 2026 waits for approval.",
    ])
    expect(await rowsOf(seat.id, "due", runId)).toHaveLength(0)
    const [card] = await sql<
      Row[]
    >`SELECT summary::text AS s, notify_user_ids::text[] AS who FROM kernel.approval_requests WHERE id = ${String(run.approval_request_id)}`
    expect(String(card?.s)).toContain("Last day: 2026-11-30")
    // The same people as the card's.
    expect(card?.who).toContain(decider.id)
    expect(card?.who).not.toContain(seat.id)
    setSystemTime(new Date("2026-11-30T06:00:00Z"))
    await runJob("recurring-legal-date")
    await drainOutbox()
    expect((await rowsOf(decider.id, "due", runId)).map((r) => r.summary)).toContain(
      "The month-end run for November 2026 waits for approval and ends today.",
    )

    // Late and partial go to the same people (held: the day cap test above).
    setSystemTime(new Date("2026-12-01T06:00:00Z"))
    await runJob("recurring-legal-date")
    const partial = await draftAndApprove(1)
    const [item] = await itemsOf(partial.runId)
    await sql`UPDATE app_invoicing.documents SET external_ref = NULL WHERE id = ${String(item?.document_id)}`
    await runJob("recurring-issue")
    expect((await itemsOf(partial.runId)).map((i) => i.state)).toEqual(["failed"])
    await drainOutbox()
    const kindsOf = async (userId: string) =>
      (
        await sql<
          Row[]
        >`SELECT DISTINCT kind FROM kernel.attention_events WHERE org_id = ${ORG} AND user_id = ${userId} AND starts_with(kind, 'invoicing:recurring_run.') ORDER BY kind`
      ).map((r) => String(r.kind).split(".")[1])
    expect(await kindsOf(decider.id)).toEqual(["due", "late", "partial"])
    expect(await kindsOf(seat.id)).toEqual([])
  }, 240_000)
})
