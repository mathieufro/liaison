// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The timeline's speed at a real customer's size (seed/factories/timeline/activity-scale-world.ts):
// 50 people, 20 000 mails, 500 tickets with 1 500 notes, 40 deals with 600
// subtasks, a weekly meeting over three years and 300 single ones. Each
// source's time and the route's time are recorded cold (the first call) and
// warm (p95 of 20 calls), for the first page and the third. Every source must
// answer inside the 800 ms deadline warm and the route's warm p95 stay under
// 1 000 ms; a cold miss is printed with the source named.
//
// Mail picks its read by the size of the people's conversations
// (modules/mail/activity-source.ts): a normal mailbox (10 conversations of 20)
// and many short ones (2 000 conversations of one message) are scanned, the
// company's 20 000 messages read a page per conversation. Both reads must
// answer the same rows, on the first page and the third, in every world.

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import postgres from "postgres"
import { sql } from "~/db/connection"
import { type UserContext, withRlsContext } from "~/db/rls"
import {
  agentInstructionsRegistry,
  initializedOrgRuntimes,
  skillRegistry,
  toolRegistry,
} from "~/modules/apps/app-registries"
import { ensureAppsForOrg } from "~/modules/apps/init"
import { ACTIVITY_DEADLINE_MS, readActivity, withReadOnlySource } from "~/modules/contacts/activity"
import { type MailActivityStrategy, mailActivityRows } from "~/modules/mail/activity-source"
import { seedContext } from "~/seed/context"
import { insertSql, type RowValue } from "~/seed/factories/org/test-rows"
import {
  FILLED_KERNEL_TABLES,
  SCALE,
  seedActivityScaleWorld,
} from "~/seed/factories/timeline/activity-scale-world"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"
import { seedCalendarAccount } from "../../../test-support/seed/calendar"
import { ensureMailAccount } from "../../../test-support/seed/mail"

const ORG = crypto.randomUUID()
const ADMIN = crypto.randomUUID()
const tag = ORG.slice(0, 8)
const admin: UserContext = {
  actorType: "user",
  userId: ADMIN,
  orgId: ORG,
  scopes: ["*"],
  dimensionGrants: { "*": ["*"] },
}
const SOURCES = ["calendar", "mail", "projects", "tickets"] as const

async function insertRow(table: string, cols: Record<string, RowValue>): Promise<void> {
  await sql.unsafe(insertSql(table, cols))
}

/** The database under test as the kernel tables' owner. */
function ownerUrl(): string {
  if (process.env.MIGRATION_DATABASE_URL) return process.env.MIGRATION_DATABASE_URL
  const base = process.env.DB_RESET_SUPERUSER_URL ?? "postgres://postgres:postgres@localhost:5432"
  return `${base.replace(/\/$/, "")}${new URL(process.env.DATABASE_URL ?? "").pathname}`
}

function p95(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? 0
}

let companyId = ""
let mailAccountId = ""

function p50(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor((sorted.length - 1) / 2)] ?? 0
}

describe("the timeline at a real customer's size", () => {
  beforeAll(async () => {
    await acquireTestLock()
    await insertRow("kernel.organizations", { id: ORG, name: "Scale Org", slug: `scale-${tag}` })
    await insertRow("kernel.users", {
      id: ADMIN,
      org_id: ORG,
      email: `${tag}@team.example`,
      name: "Élodie Vasseur",
      status: "active",
      password_hash: "x",
    })
    await insertRow("kernel.user_scope_grants", { user_id: ADMIN, org_id: ORG, scope: "*" })
    await ensureAppsForOrg(ORG)
    const ctx = seedContext({ orgId: ORG, now: new Date() })
    mailAccountId = (
      await ensureMailAccount(ctx, {
        ownerType: "org",
        userId: ADMIN,
        email: `sales-${tag}@team.example`,
        provider: "imap",
      })
    ).accountId
    const calendarId = (
      await seedCalendarAccount(ctx, {
        userId: ADMIN,
        ownerType: "org",
        identifier: `cal-${tag}@team.example`,
        populate: false,
      })
    ).calendarId
    const [cal] = await sql<Array<{ calaccess: string }>>`
      SELECT calaccess FROM app_calendar.calendars WHERE id = ${calendarId}`
    companyId = crypto.randomUUID()
    await insertRow("kernel.companies", {
      id: companyId,
      org_id: ORG,
      handle: `@scale-${tag}`,
      name: "Big Dealer",
      created_by: ADMIN,
      org_access: "editor",
    })
    const pipelineId = crypto.randomUUID()
    const stageId = crypto.randomUUID()
    await insertRow("app_projects.projects", {
      id: pipelineId,
      org_id: ORG,
      name: "Sales",
      key: `Q${tag.slice(0, 3).toUpperCase()}`,
      owner_id: ADMIN,
      kind: "pipeline",
    })
    await insertRow("app_projects.project_statuses", {
      id: stageId,
      org_id: ORG,
      project_id: pipelineId,
      label: "Proposal",
      '"order"': 1,
      terminal: false,
    })
    await seedActivityScaleWorld({
      orgId: ORG,
      userId: ADMIN,
      companyId,
      mailAccountId,
      calendarId,
      calaccess: cal?.calaccess ?? "",
      pipelineId,
      stageId,
      tag,
    })
    const owner = postgres(ownerUrl(), { max: 1, onnotice: () => {} })
    for (const table of FILLED_KERNEL_TABLES) await owner.unsafe(`ANALYZE kernel.${table}`)
    await owner.end()
  }, 300_000)

  afterAll(async () => {
    toolRegistry.deleteByPrefix([ORG])
    skillRegistry.deleteByPrefix([ORG])
    agentInstructionsRegistry.deleteByPrefix([ORG])
    initializedOrgRuntimes.delete(ORG)
    await sql`DELETE FROM kernel.organizations WHERE id = ${ORG}`.catch(() => undefined)
    await releaseTestLock()
  })

  it("every source answers inside the deadline warm and the route's warm p95 is under one second, on the first page and the third", async () => {
    const [counts] = await sql<Array<{ mail: number; notes: number; events: number }>>`
      SELECT (SELECT count(*)::int FROM app_mail.messages WHERE org_id = ${ORG}) AS mail,
             (SELECT count(*)::int FROM app_tickets.messages WHERE org_id = ${ORG}) AS notes,
             (SELECT count(*)::int FROM app_calendar.events WHERE org_id = ${ORG}) AS events`
    expect(counts).toEqual({
      mail: SCALE.mailMessages,
      notes: SCALE.ticketNotes,
      events: SCALE.singleMeetings + 1,
    })
    const target = { companyId }
    const timed = async (source: string | null, before: string | null) => {
      const started = performance.now()
      const page = await readActivity({
        orgId: ORG,
        actor: admin,
        target,
        before,
        source,
        limit: 30,
        // The route's own deadline: the panel's budget, not an agent's read.
        deadlineMs: ACTIVITY_DEADLINE_MS,
      })
      return { ms: performance.now() - started, page }
    }
    // The cursor of the third page, read once.
    const first = await timed(null, null)
    const second = await timed(null, first.page?.nextBefore ?? null)
    const third = second.page?.nextBefore ?? null
    expect(third).not.toBeNull()

    const figures: Record<string, { cold: number; warm95: number }> = {}
    const misses: string[] = []
    for (const [label, before] of [
      ["page 1", null],
      ["page 3", third],
    ] as const) {
      for (const source of [...SOURCES, null]) {
        const name = `${source ?? "route"} ${label}`
        const cold = await timed(source, before)
        const warm: number[] = []
        for (let i = 0; i < 20; i++) {
          const run = await timed(source, before)
          warm.push(run.ms)
          if (run.page && run.page.unavailable.length > 0) {
            misses.push(
              `${name}: ${run.page.unavailable.map((u) => `${u.source} ${u.reason}`).join(", ")}`,
            )
          }
        }
        if (cold.page && cold.page.unavailable.length > 0) {
          console.log(`cold miss ${name}: ${cold.page.unavailable.map((u) => u.source).join(", ")}`)
        }
        figures[name] = { cold: Math.round(cold.ms), warm95: Math.round(p95(warm)) }
      }
    }
    console.log(`timeline at scale (ms): ${JSON.stringify(figures)}`)
    expect(misses).toEqual([])
    for (const [name, f] of Object.entries(figures)) {
      const bar = name.startsWith("route") ? 1000 : ACTIVITY_DEADLINE_MS
      expect({ name, ok: f.warm95 < bar }).toEqual({ name, ok: true })
    }
  }, 600_000)

  it("mail reads normal and many-short mailboxes by a scan, the company's by page per conversation, and both reads answer the same rows", async () => {
    const normal = crypto.randomUUID()
    const short = crypto.randomUUID()
    for (const [id, name] of [
      [normal, "Normal Mailbox"],
      [short, "Many Short Threads"],
    ] as const) {
      await insertRow("kernel.contacts", {
        id,
        org_id: ORG,
        handle: `@${name.split(" ")[0]?.toLowerCase()}-${tag}`,
        name,
        email: `${id.slice(0, 8)}-${tag}@client.example`,
        org_access: "editor",
        created_by: ADMIN,
      })
    }
    const conversations = async (contactId: string, n: number, label: string) => sql`
      INSERT INTO app_mail.conversations (org_id, account_id, owner_type, external_thread_id, subject, status, contact_id)
      SELECT ${ORG}, ${mailAccountId}, 'org', ${label} || '-' || ${tag} || '-' || g, 'Orders', 'open', ${contactId}::uuid
        FROM generate_series(1, ${n}::int) g`
    const messages = async (contactId: string, perConversation: number) => sql`
      INSERT INTO app_mail.messages (org_id, conversation_id, account_id, external_message_id, direction,
                                     subject, sent_at, synced_at, owner_type)
      SELECT ${ORG}, cv.id, ${mailAccountId}, 'x-' || cv.id || '-' || g,
             CASE WHEN g % 2 = 0 THEN 'inbound' ELSE 'outbound' END, 'Order ' || g,
             now() - (random() * interval '365 days'), now() - (random() * interval '365 days'), 'org'
        FROM app_mail.conversations cv, generate_series(1, ${perConversation}::int) g
       WHERE cv.org_id = ${ORG} AND cv.contact_id = ${contactId}::uuid`
    // Messages synced and never sent: three in a normal conversation, forty in
    // one of the company's (more than a page, so its floor is what bounds them).
    const neverSent = async (contactId: string, n: number) => sql`
      INSERT INTO app_mail.messages (org_id, conversation_id, account_id, external_message_id, direction,
                                     subject, sent_at, synced_at, owner_type)
      SELECT ${ORG}, cv.id, ${mailAccountId}, 'unsent-' || cv.id || '-' || g, 'outbound', 'Draft ' || g,
             NULL, now() - (random() * interval '365 days'), 'org'
        FROM (SELECT id FROM app_mail.conversations
               WHERE org_id = ${ORG} AND contact_id = ${contactId}::uuid ORDER BY id LIMIT 1) cv,
             generate_series(1, ${n}::int) g`
    await conversations(normal, 10, "normal")
    await messages(normal, 20)
    await neverSent(normal, 3)
    await conversations(short, 2_000, "short")
    await messages(short, 1)
    const companyPeople = (
      await sql<Array<{ id: string }>>`
        SELECT id::text AS id FROM kernel.contacts
         WHERE org_id = ${ORG} AND company_id = ${companyId} ORDER BY id`
    ).map((r) => r.id)
    await neverSent(companyPeople[0] ?? "", 40)
    // The counts the mail writer keeps.
    await sql`
      UPDATE app_mail.conversations cv
         SET message_count = (SELECT count(*) FROM app_mail.messages m
                               WHERE m.org_id = cv.org_id AND m.conversation_id = cv.id)
       WHERE cv.org_id = ${ORG}`

    const read = async (
      contactIds: string[],
      before: { at: string; id: string } | null,
      strategy?: MailActivityStrategy,
    ) => {
      let chosen: MailActivityStrategy | null = null
      const answer = await withRlsContext(admin, (tx) =>
        withReadOnlySource(tx, (ro) =>
          mailActivityRows(
            ro,
            ORG,
            { contactIds, limit: 30, before },
            { strategy, chosen: (s) => (chosen = s) },
          ),
        ),
      )
      return { rows: answer.rows, chosen: chosen as MailActivityStrategy | null }
    }
    const worlds = [
      { name: "normal", contactIds: [normal], target: { contactId: normal }, expected: "scan" },
      { name: "many short", contactIds: [short], target: { contactId: short }, expected: "scan" },
      { name: "company", contactIds: companyPeople, target: { companyId }, expected: "bounded" },
    ] as const
    const figures: Record<string, Record<string, { p50: number; p95: number }>> = {}
    for (const world of worlds) {
      // The plan: which read the size of the conversations picks.
      expect({
        world: world.name,
        chosen: (await read([...world.contactIds], null)).chosen,
      }).toEqual({ world: world.name, chosen: world.expected })
      // Exactness: the scan and the bounded read answer the same three pages.
      let before: { at: string; id: string } | null = null
      for (let page = 1; page <= 3; page++) {
        const scan = await read([...world.contactIds], before, "scan")
        const bounded = await read([...world.contactIds], before, "bounded")
        expect(scan.rows.length).toBe(30)
        expect({ world: world.name, page, rows: bounded.rows }).toEqual({
          world: world.name,
          page,
          rows: scan.rows,
        })
        const last = scan.rows[scan.rows.length - 1]
        before = last ? { at: last.at, id: last.id } : null
      }
      // Time: the source alone by each read, and the route's mail source as chosen.
      const timedRead = async (strategy?: MailActivityStrategy) => {
        const started = performance.now()
        await read([...world.contactIds], null, strategy)
        return performance.now() - started
      }
      const timedRoute = async () => {
        const started = performance.now()
        const page = await readActivity({
          orgId: ORG,
          actor: admin,
          target: world.target,
          before: null,
          source: "mail",
          limit: 30,
          deadlineMs: ACTIVITY_DEADLINE_MS,
        })
        expect(page?.unavailable ?? []).toEqual([])
        return performance.now() - started
      }
      const timings: Record<string, { p50: number; p95: number }> = {}
      figures[world.name] = timings
      for (const [label, run] of [
        ["scan", () => timedRead("scan")],
        ["bounded", () => timedRead("bounded")],
        ["route mail", timedRoute],
      ] as const) {
        await run()
        const warm: number[] = []
        for (let i = 0; i < 20; i++) warm.push(await run())
        timings[label] = { p50: Math.round(p50(warm)), p95: Math.round(p95(warm)) }
      }
      const routeP95 = timings["route mail"]?.p95 ?? Number.POSITIVE_INFINITY
      expect({ world: world.name, ok: routeP95 < ACTIVITY_DEADLINE_MS }).toEqual({
        world: world.name,
        ok: true,
      })
    }
    console.log(`mail timeline reads, warm (ms): ${JSON.stringify(figures)}`)
  }, 600_000)
})
