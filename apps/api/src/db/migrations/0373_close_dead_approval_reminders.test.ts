// SPDX-License-Identifier: FSL-1.1-ALv2
//
// 0373 marks read the "waiting for a decision" reminders whose request has ended, and only those:
// a reminder of a waiting request, another kind of row about an ended request and a row already
// read are left as they are. The file's own statement runs on scratch tables; only the schema name
// is swapped.
import { afterAll, beforeAll, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import postgres from "postgres"

const FILE = new URL("./0373_close_dead_approval_reminders.sql", import.meta.url).pathname
const KERN = "mig0373_kernel"

function privilegedUrl(): string {
  if (process.env.MIGRATION_DATABASE_URL) return process.env.MIGRATION_DATABASE_URL
  const base = process.env.DB_RESET_SUPERUSER_URL ?? "postgres://postgres:postgres@localhost:5432"
  const dbName = new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "")
  return `${base.replace(/\/$/, "")}/${dbName}`
}

const sql = postgres(privilegedUrl(), { max: 1, onnotice: () => {} })

/** The scratch tables (a raw insert here seeds a copy, never the kernel's own tables). */
const REQUESTS = `${KERN}.approval_requests`
const EVENTS = `${KERN}.attention_events`
const INSERT_INTO = "INSERT INTO"

const ORG = "00000000-0000-4000-8000-000000037301"
const id = (n: number) => `00000000-0000-4000-8000-0000000373${String(n).padStart(2, "0")}`

beforeAll(async () => {
  await sql.unsafe(`DROP SCHEMA IF EXISTS ${KERN} CASCADE`)
  await sql.unsafe(`CREATE SCHEMA ${KERN}`)
  await sql.unsafe(`
    CREATE TABLE ${KERN}.approval_requests (id uuid PRIMARY KEY, org_id uuid NOT NULL, status text NOT NULL);
    CREATE TABLE ${KERN}.attention_events (
      id serial PRIMARY KEY, org_id uuid NOT NULL, kind text NOT NULL, entity_id text NOT NULL,
      metadata jsonb, read_at timestamptz);`)
  const requests: Array<[number, string]> = [
    [10, "approved"],
    [11, "expired"],
    [12, "cancelled"],
    [13, "pending"],
    [14, "approving"],
    [15, "deferred"],
  ]
  for (const [n, status] of requests) {
    await sql.unsafe(`${INSERT_INTO} ${REQUESTS} VALUES ('${id(n)}', '${ORG}', '${status}')`)
    await sql.unsafe(`${INSERT_INTO} ${EVENTS} (org_id, kind, entity_id, metadata)
      VALUES ('${ORG}', 'agent_notification', '${id(n)}',
              '{"routedReminder": {"approvalId": "${id(n)}", "hours": 24}}')`)
  }
  // Another row about an ended request, not a reminder: left alone.
  await sql.unsafe(`${INSERT_INTO} ${EVENTS} (org_id, kind, entity_id, metadata)
    VALUES ('${ORG}', 'agent_notification', '${id(10)}', '{}')`)
})

afterAll(async () => {
  await sql.unsafe(`DROP SCHEMA IF EXISTS ${KERN} CASCADE`)
  await sql.end()
})

it("marks read the reminders of ended requests and keeps those still waiting", async () => {
  const statements = readFileSync(FILE, "utf8")
    .replaceAll("kernel.", `${KERN}.`)
    .split("--> statement-breakpoint")
  await sql.begin(async (tx) => {
    for (const statement of statements) if (statement.trim() !== "") await tx.unsafe(statement)
  })
  const rows = (await sql.unsafe(
    `SELECT entity_id, metadata ? 'routedReminder' AS reminder, read_at IS NOT NULL AS read
       FROM ${KERN}.attention_events ORDER BY id`,
  )) as unknown as Array<{ entity_id: string; reminder: boolean; read: boolean }>
  const read = rows.filter((r) => r.reminder && r.read).map((r) => r.entity_id)
  expect(read.sort()).toEqual([id(10), id(11), id(12)].sort())
  expect(
    rows
      .filter((r) => r.reminder && !r.read)
      .map((r) => r.entity_id)
      .sort(),
  ).toEqual([id(13), id(14), id(15)].sort())
  expect(rows.find((r) => !r.reminder)?.read).toBe(false)
})
