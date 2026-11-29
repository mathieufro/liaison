// SPDX-License-Identifier: FSL-1.1-ALv2
//
// 0363 gives mail:suppressions:approve to every role and direct grant holding mail:approve, so the
// people who decided opt-out lifts before the lift got its own deciding scope still decide them.
// A grant that already covers the new scope gets nothing, nothing is removed, and the holders'
// permission version moves only where a grant was added. The file's own statements are replayed on
// scratch copies; only the schema name is swapped.
import { afterAll, beforeAll, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import postgres from "postgres"

const FILE = new URL("./0363_mail_suppressions_approve.sql", import.meta.url).pathname
const KERN = "mig0363_kernel"

function privilegedUrl(): string {
  if (process.env.MIGRATION_DATABASE_URL) return process.env.MIGRATION_DATABASE_URL
  const base = process.env.DB_RESET_SUPERUSER_URL ?? "postgres://postgres:postgres@localhost:5432"
  const dbName = new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "")
  return `${base.replace(/\/$/, "")}/${dbName}`
}

const sql = postgres(privilegedUrl(), { max: 1, onnotice: () => {} })

const ORG = "00000000-0000-4000-8000-0000000003a1"
const id = (n: number) => `00000000-0000-4000-8000-0000000003${String(n).padStart(2, "0")}`
const ROLE_APPROVE = id(10)
const ROLE_WIDE = id(11)
const ROLE_OTHER = id(12)
const IN_APPROVE = id(1)
const IN_WIDE = id(2)
const IN_OTHER = id(3)
const GRANT_APPROVE = id(4)
const GRANT_WIDE = id(5)

beforeAll(async () => {
  await sql.unsafe(`DROP SCHEMA IF EXISTS ${KERN} CASCADE`)
  await sql.unsafe(`CREATE SCHEMA ${KERN}`)
  // The scratch tables by name: the connection sees this schema first.
  await sql.unsafe(`SET search_path TO ${KERN}, public`)
  await sql.unsafe(`
    CREATE TABLE ${KERN}.role_scope_grants (id uuid PRIMARY KEY, role_id uuid, scope text,
      UNIQUE (role_id, scope));
    CREATE TABLE ${KERN}.user_scope_grants (id uuid PRIMARY KEY, user_id uuid, org_id uuid,
      scope text, UNIQUE (user_id, org_id, scope));
    CREATE TABLE ${KERN}.user_roles (user_id uuid, org_id uuid, role_id uuid);
    CREATE TABLE ${KERN}.users (id uuid PRIMARY KEY, permission_version int NOT NULL DEFAULT 1);
    INSERT INTO role_scope_grants VALUES
      (gen_random_uuid(), '${ROLE_APPROVE}', 'mail:approve'),
      (gen_random_uuid(), '${ROLE_WIDE}', 'mail:approve'),
      (gen_random_uuid(), '${ROLE_WIDE}', 'mail:*'),
      (gen_random_uuid(), '${ROLE_OTHER}', 'mail:suppressions:read');
    INSERT INTO user_scope_grants VALUES
      (gen_random_uuid(), '${GRANT_APPROVE}', '${ORG}', 'mail:approve'),
      (gen_random_uuid(), '${GRANT_WIDE}', '${ORG}', 'mail:approve'),
      (gen_random_uuid(), '${GRANT_WIDE}', '${ORG}', 'mail:suppressions');
    INSERT INTO user_roles VALUES
      ('${IN_APPROVE}', '${ORG}', '${ROLE_APPROVE}'),
      ('${IN_WIDE}', '${ORG}', '${ROLE_WIDE}'),
      ('${IN_OTHER}', '${ORG}', '${ROLE_OTHER}');
    INSERT INTO users (id) VALUES ('${IN_APPROVE}'), ('${IN_WIDE}'), ('${IN_OTHER}'),
      ('${GRANT_APPROVE}'), ('${GRANT_WIDE}');`)
})

afterAll(async () => {
  await sql.unsafe(`DROP SCHEMA IF EXISTS ${KERN} CASCADE`)
  await sql.end()
})

async function apply(): Promise<void> {
  const statements = readFileSync(FILE, "utf8")
    .replaceAll("kernel.", `${KERN}.`)
    .split("--> statement-breakpoint")
  await sql.begin(async (tx) => {
    // The scratch tables are the test's own: the role switch has nothing to bypass here.
    for (const statement of statements)
      if (statement.trim() !== "" && !/^(SET LOCAL|RESET) ROLE/m.test(statement))
        await tx.unsafe(statement)
  })
}

it("adds the lift's deciding scope beside mail:approve, once, where nothing covers it yet", async () => {
  await apply()
  await apply()
  const roles = (await sql.unsafe(
    `SELECT role_id::text, scope FROM ${KERN}.role_scope_grants WHERE scope = 'mail:suppressions:approve'`,
  )) as unknown as Array<{ role_id: string }>
  expect(roles.map((r) => r.role_id)).toEqual([ROLE_APPROVE])
  const grants = (await sql.unsafe(
    `SELECT user_id::text FROM ${KERN}.user_scope_grants WHERE scope = 'mail:suppressions:approve'`,
  )) as unknown as Array<{ user_id: string }>
  expect(grants.map((g) => g.user_id)).toEqual([GRANT_APPROVE])
  // Nothing removed.
  const [kept] = (await sql.unsafe(
    `SELECT count(*)::int AS n FROM ${KERN}.role_scope_grants WHERE scope = 'mail:approve'`,
  )) as unknown as Array<{ n: number }>
  expect(kept?.n).toBe(2)
  // Only the people who gained a grant see their permissions refreshed (once per added grant).
  const versions = (await sql.unsafe(
    `SELECT id::text, permission_version FROM ${KERN}.users ORDER BY id`,
  )) as unknown as Array<{ id: string; permission_version: number }>
  const bumped = versions.filter((v) => v.permission_version > 1).map((v) => v.id)
  expect(bumped.sort()).toEqual([IN_APPROVE, GRANT_APPROVE].sort())
})
