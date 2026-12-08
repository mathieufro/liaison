// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The walk states of three screens fourteen days of lively activity never fill
// (`walk-states.ts` calls them, for the org's admin):
//
// - a Knowledge source link: a Google Drive file linked into Knowledge, verified,
//   with the Drive source policy set to keep content (`/knowledge/sources/<id>`:
//   title, source app, last refresh). Written through the link writers
//   (`linkRemoteDocument`, then `verifySourceLink`) with a fixture Drive adapter
//   that answers the file's metadata instead of calling Google, as the synced
//   sources factory does; the policy through `updateSourcePolicy`.
// - two node sessions on the admin's computer: one done, one that needs them.
//   Each run follows the node's own protocol: a job the computer holds under
//   lease generation 1, its session (`createSessionForJob`), the server's
//   `running` status, one event batch ingested as the node sends it
//   (`ingestBatch`: batch 1, server seq numbering), then the result reserved and
//   written (`reserveNodeJobResult`, `completeNodeJob`), which ends the session
//   and frees the lease. The computer has no credential: nothing can sign in as
//   it, and no job is ever offered to it (it never connects).
// - the pending month-end run card: a monthly schedule of the walk's own, due
//   now, for a French dealer given a billing address; the invoicing app's own
//   `recurring-draft` job (handed to the server) drafts the run and stages its
//   card. The walk states wait for that card (bounded) and name it; they write
//   no run, row or card themselves.
// - two meetings the admin sees through two calendars: their own (a primary
//   calendar of theirs, connected as theirs) and the shared team calendar, the
//   same Google event on each, as an invitation is on every guest's calendar. A
//   daily series and a one-off, all day so they sit at the top of Home's Today
//   whatever the hour of the walk. Written as Google lists them, through the
//   initial sync (`seedGoogleEvents`).
import { createHash } from "node:crypto"
import type { NodeSessionCompletion, NodeSessionEventIn } from "@liaison/shared"
import { and, eq, sql } from "drizzle-orm"
import type { GoogleEventItem } from "~/apps/calendar/sync"
import type { KnowledgeSourceRegistry } from "~/apps/knowledge/federated-search"
import {
  linkRemoteDocument,
  loadSourceLink,
  type TxRunner,
  verifySourceLink,
} from "~/apps/knowledge/source-links"
import type { KnowledgeSourceAdapter } from "~/apps/knowledge/source-protocol"
import { loadSourcePolicy, updateSourcePolicy } from "~/apps/knowledge/sources"
import { withPrivilegedDb } from "~/db/privileged"
import type { UserContext } from "~/db/rls"
import { nodeJobs, nodeSessions, nodes } from "~/db/schema/kernel"
import { schemaRef } from "~/db/schema-ref"
import { enqueueAppJobForServer } from "~/infra/jobs/jobs"
import { addAddress } from "~/modules/contacts/addresses"
import { appendServerEvents, createSessionForJob, ingestBatch } from "~/modules/node-sessions/store"
import { completeNodeJob, reserveNodeJobResult } from "~/modules/nodes/jobs"
import type { SeedContext } from "~/seed/context"
import { seedGoogleEvents, seedTeamCalendar } from "~/seed/factories/calendar/events"
import { seedRecurringSchedules } from "~/seed/factories/commerce/invoicing"
import { knowledgeAuthor } from "~/seed/factories/knowledge/articles"
import { asUser, rowsOf } from "~/seed/factories/people/actors"
import { seedCompanies } from "~/seed/factories/people/companies"
import type { SeedDemoWorldResult } from "../demo/seed-demo"
import { civil, draftDayOf, dueNowCadence } from "./addon-specs"

// ── The Knowledge source link ────────────────────────────────────────────────

/** The Drive file the walk's source link points at. */
export const WALK_DRIVE_FILE = {
  source: "google-drive",
  externalId: "1rAL-dealer-price-list-2027",
  title: "Dealer price list 2027 (PDF)",
  url: "https://drive.google.com/file/d/1rAL-dealer-price-list-2027/view",
  summary:
    "The 2027 dealer price list: net prices per model and region, the volume tiers " +
    "(5, 10 and 25 units) and the payment terms. Prices take effect on 1 January.",
} as const

/** A Drive adapter that knows the one file, as the provider would describe it. */
function walkDriveRegistry(modifiedAt: string): KnowledgeSourceRegistry {
  const adapter: KnowledgeSourceAdapter = {
    source: WALK_DRIVE_FILE.source,
    async getRemoteMetadata(input) {
      if (input.sourceEntityId !== WALK_DRIVE_FILE.externalId) return null
      return { url: WALK_DRIVE_FILE.url, title: WALK_DRIVE_FILE.title, modifiedAt }
    },
  }
  return {
    register() {},
    clearForTest() {},
    listEnabled: () => [adapter],
  }
}

/** The verified Drive link, as the admin links it. Idempotent: a re-run adopts the link. */
export async function seedWalkSourceLink(ctx: SeedContext, admin: UserContext): Promise<string> {
  const actor = knowledgeAuthor(ctx, admin)
  const registry = walkDriveRegistry(new Date(ctx.now.getTime() - 2 * 86_400_000).toISOString())
  const run: TxRunner = (fn) => asUser(admin, (tx) => fn(tx as never))
  const { id } = await linkRemoteDocument(
    run,
    {
      source: WALK_DRIVE_FILE.source,
      externalId: WALK_DRIVE_FILE.externalId,
      title: WALK_DRIVE_FILE.title,
      url: WALK_DRIVE_FILE.url,
      summary: WALK_DRIVE_FILE.summary,
    },
    registry,
    actor,
  )
  await verifySourceLink(run, id, registry, actor)
  // The source's policy keeps content (the screen shows its last refresh).
  await asUser(admin, async (tx) => {
    const policy = await loadSourcePolicy(tx as never, WALK_DRIVE_FILE.source, actor)
    if (policy.policy !== "content_cache" || policy.updatedAt === null) {
      await updateSourcePolicy(
        tx as never,
        WALK_DRIVE_FILE.source,
        { policy: "content_cache" },
        actor,
      )
    }
  })
  return id
}

// ── Node sessions ────────────────────────────────────────────────────────────

/** The admin's computer the walk's sessions ran on. */
export const WALK_NODE_DEVICE_ID = "walk-laptop"
const WALK_MODEL = "claude-sonnet-4-5"

interface WalkSessionSpec {
  key: "done" | "needs-you"
  title: string
  prompt: string
  folderName: string
  /** The node's events of its one run, without `at` (stamped when sent). */
  events: ReadonlyArray<Omit<NodeSessionEventIn, "at">>
  completion: NodeSessionCompletion
  text: string
}

const WALK_SESSIONS: readonly WalkSessionSpec[] = [
  {
    key: "done",
    title: "Export the dealer price list for January",
    prompt:
      "Regenerate the dealer price list export in price-lists with the January prices, check the totals, and tell me what changed.",
    folderName: "price-lists",
    events: [
      { type: "system", payload: { subtype: "start", text: "Session started" } },
      {
        type: "user_message",
        payload: {
          text: "Regenerate the dealer price list export in price-lists with the January prices, check the totals, and tell me what changed.",
        },
      },
      {
        type: "assistant_text",
        payload: { text: "I'll start with the export script and the January price file." },
      },
      {
        type: "tool_call",
        payload: { id: "toolu_w1", name: "Read", input: { file_path: "prices/2027-01.csv" } },
      },
      {
        type: "tool_result",
        payload: {
          id: "toolu_w1",
          isError: false,
          output:
            "model,region,net\nKestrel 6,EU,412.00\nKestrel 10,EU,689.00\nField Preamp,EU,239.00",
        },
      },
      {
        type: "tool_call",
        payload: {
          id: "toolu_w2",
          name: "Bash",
          input: { command: "make export", description: "Build the price list export" },
        },
      },
      {
        type: "tool_result",
        payload: {
          id: "toolu_w2",
          isError: false,
          output: "export/dealer-prices-2027-01.pdf written (3 pages, 42 rows), totals check OK",
        },
      },
      {
        type: "usage",
        payload: { tokensIn: 18_420, tokensOut: 1_310, model: WALK_MODEL, cacheRead: 9_800 },
      },
      {
        type: "assistant_text",
        payload: {
          text: "Done. Three prices changed for January (Kestrel 6, Kestrel 10, Field Preamp) and the totals match the price file.",
        },
      },
      {
        type: "result",
        payload: {
          text: "Exported the January dealer price list: three prices changed, totals checked.",
        },
      },
    ],
    completion: {
      by: "session",
      summary: "Exported the January dealer price list: three prices changed, totals checked.",
    },
    text: "Exported the January dealer price list.",
  },
  {
    key: "needs-you",
    title: "Find duplicate warranty returns",
    prompt:
      "Go through returns/warranty-2026.csv, find returns logged twice, and remove the duplicates.",
    folderName: "returns",
    events: [
      { type: "system", payload: { subtype: "start", text: "Session started" } },
      {
        type: "user_message",
        payload: {
          text: "Go through returns/warranty-2026.csv, find returns logged twice, and remove the duplicates.",
        },
      },
      {
        type: "tool_call",
        payload: {
          id: "toolu_w3",
          name: "Grep",
          input: { pattern: "SN-", path: "returns/warranty-2026.csv" },
        },
      },
      {
        type: "tool_result",
        payload: {
          id: "toolu_w3",
          isError: false,
          output: "214 returns, 2 serial numbers appear twice: SN-K6-01842, SN-FP-00317",
        },
      },
      {
        type: "assistant_text",
        payload: {
          text: "SN-K6-01842 is logged twice with different fault notes (no power, then cracked case). Is that one return or two? I left the file unchanged until you say which to keep.",
        },
      },
    ],
    completion: {
      by: "needs_you",
      reason: "SN-K6-01842 is logged twice with different faults: one return or two?",
    },
    text: "Two returns share a serial number; waiting for your answer.",
  },
]

export interface WalkSessionsResult {
  nodeId: string
  sessions: { done: string; needsYou: string }
}

/** The admin's computer: no credential (nothing signs in as it), never connected. */
async function ensureWalkNode(
  ctx: SeedContext,
  ownerUserId: string,
  ownerName: string,
): Promise<typeof nodes.$inferSelect> {
  return withPrivilegedDb(ctx.orgId, "seed-walk-node", async (tx) => {
    await tx
      .insert(nodes)
      .values({
        orgId: ctx.orgId,
        ownerUserId,
        deviceId: WALK_NODE_DEVICE_ID,
        name: `${ownerName.split(" ")[0] ?? ownerName}'s laptop`,
        os: "macos",
        appVersion: "1.0.0",
        credentialHash: null,
        lastSeenAt: new Date(ctx.now.getTime() - 20 * 60_000),
      })
      .onConflictDoNothing({ target: [nodes.ownerUserId, nodes.deviceId] })
    const [row] = await tx
      .select()
      .from(nodes)
      .where(
        and(
          eq(nodes.orgId, ctx.orgId),
          eq(nodes.ownerUserId, ownerUserId),
          eq(nodes.deviceId, WALK_NODE_DEVICE_ID),
        ),
      )
    if (!row) throw new Error("walk states: the walk laptop is missing after its insert")
    return row
  })
}

/** One session's whole run on the walk laptop; a re-run adopts the session of its job. */
async function seedWalkSession(
  ctx: SeedContext,
  node: typeof nodes.$inferSelect,
  agentId: string,
  spec: WalkSessionSpec,
): Promise<string> {
  const jobId = ctx.id("walk-node-job", spec.key)
  const [existing] = await withPrivilegedDb(ctx.orgId, "seed-walk-session:find", (tx) =>
    tx
      .select({ id: nodeSessions.id })
      .from(nodeSessions)
      .where(and(eq(nodeSessions.orgId, ctx.orgId), eq(nodeSessions.jobId, jobId)))
      .limit(1),
  )
  if (existing) return existing.id

  // The job, claimed by the laptop under lease generation 1, and its session.
  const sessionId = await withPrivilegedDb(ctx.orgId, "seed-walk-session:start", async (tx) => {
    const now = new Date()
    const [job] = await tx
      .insert(nodeJobs)
      .values({
        id: jobId,
        orgId: ctx.orgId,
        ownerUserId: node.ownerUserId,
        agentId,
        threadId: null,
        targetNodeId: node.id,
        nodeId: node.id,
        source: "app",
        runsOn: "node",
        kind: "unattended",
        prompt: spec.prompt,
        status: "running",
        leaseHolder: node.id,
        leaseGeneration: 1,
        leaseExpiresAt: new Date(now.getTime() + 10 * 60_000),
        claimedAt: now,
        startedAt: now,
      })
      .returning()
    if (!job) throw new Error(`walk states: no job for session '${spec.key}'`)
    const created = await createSessionForJob(tx, {
      job,
      source: "app",
      configKind: "owner",
      title: spec.title,
      prompt: spec.prompt,
      folderName: spec.folderName,
      model: WALK_MODEL,
      level: "strict",
    })
    await tx
      .update(nodeSessions)
      .set({ nodeId: node.id, startedAt: now, updatedAt: now })
      .where(and(eq(nodeSessions.id, created.row.id), eq(nodeSessions.orgId, ctx.orgId)))
    await appendServerEvents(tx, ctx.orgId, created.row.id, [
      { at: now.toISOString(), type: "status", payload: { status: "running" } },
    ])
    return created.row.id
  })

  // The node's one batch, as it sends it.
  const start = Date.now()
  const events: NodeSessionEventIn[] = spec.events.map((e, i) => ({
    ...e,
    at: new Date(start + i * 10).toISOString(),
  }))
  const batch = { jobId, leaseGeneration: 1, batchNo: 1, events }
  const hash = createHash("sha256").update(JSON.stringify(batch)).digest("hex")
  const ingested = await ingestBatch(node, sessionId, batch, hash)
  if (ingested.kind !== "appended") {
    throw new Error(`walk states: session '${spec.key}' batch not appended (${ingested.kind})`)
  }

  // The run's result: the job is done, the session ends done or needing its owner.
  const reserved = await reserveNodeJobResult(node, jobId, 1)
  if (reserved.kind !== "reserved") {
    throw new Error(`walk states: session '${spec.key}' result not reserved (${reserved.kind})`)
  }
  await completeNodeJob(reserved.job, 1, {
    requiredScopes: [],
    refusals: [],
    usage: null,
    text: spec.text,
    completion: spec.completion,
  })
  return sessionId
}

/** The admin's computer and its two ended sessions. Idempotent. */
export async function seedWalkNodeSessions(
  ctx: SeedContext,
  owner: { userId: string; name: string; agentId: string },
): Promise<WalkSessionsResult> {
  const node = await ensureWalkNode(ctx, owner.userId, owner.name)
  const ids = new Map<string, string>()
  for (const spec of WALK_SESSIONS) {
    ids.set(spec.key, await seedWalkSession(ctx, node, owner.agentId, spec))
  }
  const done = ids.get("done")
  const needsYou = ids.get("needs-you")
  if (!done || !needsYou) throw new Error("walk states: a walk session is missing")
  return { nodeId: node.id, sessions: { done, needsYou } }
}

// ── The month-end run's card ─────────────────────────────────────────────────

export interface WalkMonthEndRun {
  runId: string
  approvalId: string
}

/** How long the walk states wait for the server's draft job to stage the card, by default. */
export const WALK_MONTH_END_WAIT_MS = 120_000
const MONTH_END_POLL_MS = 2_000

/** The drafted run whose card waits for a decision, read as the admin (null: none yet). */
async function pendingMonthEndRun(
  ctx: SeedContext,
  admin: UserContext,
): Promise<WalkMonthEndRun | null> {
  const runs = await withPrivilegedDb(ctx.orgId, "seed-walk-month-end:run", async (tx) =>
    rowsOf<{ id: string; approval: string }>(
      await tx.execute(
        sql`SELECT id::text AS id, approval_request_id AS approval
            FROM ${sql.raw(schemaRef("app_invoicing"))}.recurring_runs
            WHERE org_id = ${ctx.orgId}::uuid AND status = 'drafted'
              AND approval_request_id ~ '^[0-9a-f-]{36}$'
            ORDER BY issue_on`,
      ),
    ),
  )
  for (const run of runs) {
    // The card as the admin reads it: pending, theirs to decide.
    const [card] = await asUser(admin, async (tx) =>
      rowsOf<{ id: string }>(
        await tx.execute(
          sql`SELECT id::text AS id FROM ${sql.raw(schemaRef("kernel"))}.approval_requests
              WHERE id = ${run.approval}::uuid AND status = 'pending'`,
        ),
      ),
    )
    if (card) return { runId: run.id, approvalId: card.id }
  }
  return null
}

/** The dealer the walk's month-end schedule bills: domestic (French VAT), so no VIES check. */
export const WALK_MONTH_END_PARTY = "dealer-fr-lyo"
const WALK_MONTH_END_BILLING = {
  role: "billing" as const,
  street1: "14 rue des Tanneurs",
  postalCode: "69002",
  city: "Lyon",
  countryIso2: "FR",
}

/**
 * The month-end run the invoicing app's `recurring-draft` job drafted, with its
 * pending card. The lively add-ons' schedule due now bills an EU dealer under
 * reverse charge, whose row waits for a fix on a box (no billing address, no
 * VIES), so it never gets a card. The walk adds a schedule of its own due now,
 * for a French dealer given a billing address (through the contact address
 * writer), hands the draft job to the server and waits up to `waitMs` for the
 * card the job stages (the walk's row joins the same run, beside the one to
 * fix). Null when it did not come in time; the job still stages it on its
 * hourly tick.
 */
export async function seedWalkMonthEndRun(
  ctx: SeedContext,
  world: SeedDemoWorldResult,
  admin: UserContext,
  waitMs: number,
): Promise<WalkMonthEndRun | null> {
  const found = await pendingMonthEndRun(ctx, admin)
  if (found) return found
  const commerce = world.commerce
  if (!commerce) return null
  const contactId = commerce.contactIdsByKey[WALK_MONTH_END_PARTY]
  if (!contactId) throw new Error(`walk states: no contact for ${WALK_MONTH_END_PARTY}`)
  const dealer = world.org.world.dealers.find((d) => `dealer-${d.key}` === WALK_MONTH_END_PARTY)
  if (!dealer) throw new Error(`walk states: no dealer ${WALK_MONTH_END_PARTY}`)
  await asUser(admin, (tx) =>
    addAddress(tx as never, {
      orgId: ctx.orgId,
      userId: admin.userId,
      contactId,
      fields: WALK_MONTH_END_BILLING,
    }),
  )
  const companyIds = await seedCompanies(
    ctx,
    admin,
    [{ key: WALK_MONTH_END_PARTY, name: dealer.name }],
    {},
    { onlyExisting: true },
  )
  const due = dueNowCadence(ctx.now)
  await seedRecurringSchedules(ctx, commerce.issuerProfileId, [
    {
      key: "walk:month-end-showroom-support",
      contactId,
      companyId: companyIds[WALK_MONTH_END_PARTY] ?? null,
      repeats: "month",
      billingDay: due.billingDay,
      status: "active",
      lines: [
        {
          description: "Showroom support plan, {period}",
          qty: 1,
          unitPriceMinor: 29_000,
          vatBp: 2000,
        },
      ],
      nextIssueOn: civil(due.issue),
      nextDraftOn: civil(draftDayOf(due.issue)),
    },
  ])
  if (waitMs <= 0) return null
  await enqueueAppJobForServer(
    "invoicing",
    "recurring-draft",
    { orgId: ctx.orgId },
    { jobId: `walk-recurring-draft-${ctx.orgId}-${ctx.now.getTime()}` },
  )
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, MONTH_END_POLL_MS))
    const run = await pendingMonthEndRun(ctx, admin)
    if (run) return run
  }
  return null
}

/** The link as the admin's Knowledge reads it (for the walk-states test). */
export async function readWalkSourceLink(ctx: SeedContext, admin: UserContext, id: string) {
  return asUser(admin, (tx) => loadSourceLink(tx as never, id, knowledgeAuthor(ctx, admin)))
}

// ── The meetings seen through two calendars ─────────────────────────────────

/** The demo world's shared team calendar (its provider id, `seed-support.ts`). */
const TEAM_CALENDAR_EXTERNAL_ID = "demo-team-calendar"

/** The civil date `days` after `date` (YYYY-MM-DD). */
function plusDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/**
 * The two meetings as Google lists them, around `today` (the org's civil date): a daily
 * all-day series from yesterday and a one-off all-day conference from yesterday to the day
 * after tomorrow, both with the admin and a teammate as guests. Each covers the walk's day
 * and the next, so a walk that crosses midnight still has them in Today.
 */
export function walkSharedMeetingItems(
  today: string,
  guests: { admin: string; teammate: string },
): GoogleEventItem[] {
  const attendees = [
    { email: guests.admin, responseStatus: "accepted" },
    { email: guests.teammate, responseStatus: "accepted", organizer: true },
  ]
  const common = {
    status: "confirmed",
    etag: '"walk-shared-1"',
    updated: `${plusDays(today, -2)}T09:00:00.000Z`,
    organizer: { email: guests.teammate },
    attendees,
  }
  return [
    {
      ...common,
      id: "walksharedcomex",
      summary: "Comex week",
      start: { date: plusDays(today, -1) },
      end: { date: today },
      recurrence: ["RRULE:FREQ=DAILY;COUNT=10"],
    },
    {
      ...common,
      id: "walkshareddealerconf",
      summary: "Dealer conference",
      location: "Lyon",
      start: { date: plusDays(today, -1) },
      end: { date: plusDays(today, 3) },
    },
  ]
}

/**
 * The admin's own calendar (connected as theirs, primary) and the team calendar both get the
 * two meetings, under the same Google ids: Home's Today must list each once.
 */
export async function seedWalkSharedMeetings(
  ctx: SeedContext,
  world: SeedDemoWorldResult,
  admin: UserContext,
  adminPerson: { email: string; name: string },
): Promise<{ calendarIds: string[]; googleIds: string[] }> {
  const timezone = world.org.timezone
  const own = await seedTeamCalendar(ctx, admin, {
    accountEmail: adminPerson.email,
    calendarExternalId: adminPerson.email,
    calendarName: adminPerson.name,
    timezone,
    people: {},
    events: [],
    owner: "person",
  })
  const [team] = await withPrivilegedDb(ctx.orgId, "seed-walk-shared-meetings:team", async (tx) =>
    rowsOf<{ id: string; account: string }>(
      await tx.execute(
        sql`SELECT id::text AS id, account_id::text AS account
            FROM ${sql.raw(schemaRef("app_calendar"))}.calendars
            WHERE org_id = ${ctx.orgId}::uuid AND google_calendar_id = ${TEAM_CALENDAR_EXTERNAL_ID}
            LIMIT 1`,
      ),
    ),
  )
  if (!team) throw new Error("walk states: the world has no team calendar")
  const teammate = world.org.people.find((p) => p.userId !== world.org.adminUserId)
  if (!teammate) throw new Error("walk states: the world has no teammate for the meetings")
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(ctx.now)
  const items = walkSharedMeetingItems(today, {
    admin: adminPerson.email,
    teammate: teammate.email,
  })
  for (const calendar of [
    { calendarId: own.calendarId, accountId: own.accountId },
    { calendarId: team.id, accountId: team.account },
  ]) {
    await seedGoogleEvents(ctx, admin, { ...calendar, items })
  }
  return { calendarIds: [own.calendarId, team.id], googleIds: items.map((i) => i.id) }
}
