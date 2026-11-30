// SPDX-License-Identifier: FSL-1.1-ALv2
//
// 0366 makes the per-org placeholder authors system users: the erasure's "Deleted user" sentinel
// and the calls document creator "Liaison" become user_type 'system'; an erased person's own
// tombstone, and anyone else, stays a member. The check takes the new kind, members still read
// system rows (users_members_only), and the kind is immutable again once the file has run. The
// file's own statements are replayed on scratch copies; only the schema name is swapped.
import { afterAll, beforeAll, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import postgres from "postgres"

const FILE = new URL("./0366_system_users.sql", import.meta.url).pathname
const KERN = "mig0366_kernel"

function privilegedUrl(): string {
  if (process.env.MIGRATION_DATABASE_URL) return process.env.MIGRATION_DATABASE_URL
  const base = process.env.DB_RESET_SUPERUSER_URL ?? "postgres://postgres:postgres@localhost:5432"
  const dbName = new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "")
  return `${base.replace(/\/$/, "")}/${dbName}`
}

const sql = postgres(privilegedUrl(), { max: 1, onnotice: () => {} })

const ORG = "00000000-0000-4000-8000-0000000365a1"
const id = (n: number) => `00000000-0000-4000-8000-0000000365${String(n).padStart(2, "0")}`
const ERASURE_SENTINEL = id(1)
const CALLS_CREATOR = id(2)
const ERASED_PERSON = id(3)
const PERSON = id(4)
const FOREIGN_SENTINEL_EMAIL = id(5)

beforeAll(async () => {
  await sql.unsafe(`DROP SCHEMA IF EXISTS ${KERN} CASCADE`)
  await sql.unsafe(`CREATE SCHEMA ${KERN}`)
  // 0316's shape of kernel.users, as far as this file touches it.
  await sql.unsafe(`
    CREATE TABLE ${KERN}.users (
      id uuid PRIMARY KEY, org_id uuid NOT NULL, email text NOT NULL, name text,
      status text NOT NULL DEFAULT 'active', user_type text NOT NULL DEFAULT 'member',
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT users_type_check CHECK (user_type IN ('member', 'external')));
    CREATE FUNCTION ${KERN}.has_scope(text) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE FUNCTION ${KERN}.users_type_immutable() RETURNS trigger LANGUAGE plpgsql AS $fn$
    BEGIN RAISE EXCEPTION 'user_type cannot change once a user exists'; END $fn$;
    CREATE TRIGGER users_type_immutable BEFORE UPDATE ON ${KERN}.users
      FOR EACH ROW WHEN (OLD.user_type IS DISTINCT FROM NEW.user_type)
      EXECUTE FUNCTION ${KERN}.users_type_immutable();
    CREATE POLICY users_members_only ON ${KERN}.users AS RESTRICTIVE FOR ALL TO liaison_rls
      USING (user_type = 'member' OR ${KERN}.has_scope('kernel:portal:admin'))
      WITH CHECK (user_type = 'member' OR ${KERN}.has_scope('kernel:portal:admin'));
    CREATE TABLE ${KERN}.user_roles (user_id uuid NOT NULL, role_id uuid NOT NULL);
    -- The file hands the trigger function to liaison_definer, which reads users as in kernel.
    GRANT USAGE, CREATE ON SCHEMA ${KERN} TO liaison_definer;
    GRANT SELECT ON ${KERN}.users TO liaison_definer;
    CREATE FUNCTION ${KERN}.user_roles_member_only() RETURNS trigger LANGUAGE plpgsql AS $fn$
    BEGIN
      IF EXISTS (SELECT 1 FROM ${KERN}.users u WHERE u.id = NEW.user_id AND u.user_type = 'external') THEN
        RAISE EXCEPTION 'an external user holds no role';
      END IF;
      RETURN NEW;
    END $fn$;
    CREATE TRIGGER user_roles_member_only BEFORE INSERT OR UPDATE OF user_id ON ${KERN}.user_roles
      FOR EACH ROW EXECUTE FUNCTION ${KERN}.user_roles_member_only();`)
  // The rows go into this file's scratch copies, found by name on the search path (one connection).
  await sql.unsafe(`SET search_path TO ${KERN}`)
  await sql.unsafe(`
    INSERT INTO users (id, org_id, email, name, status) VALUES
      ('${ERASURE_SENTINEL}', '${ORG}', 'deleted-user-sentinel-${ERASURE_SENTINEL}', 'Deleted user', 'deactivated'),
      ('${CALLS_CREATOR}', '${ORG}', 'calls-system-${CALLS_CREATOR}', 'Liaison', 'deactivated'),
      ('${ERASED_PERSON}', '${ORG}', 'deleted-user-${ERASED_PERSON}', 'Deleted user', 'deactivated'),
      ('${PERSON}', '${ORG}', 'person@example.com', 'Person', 'active'),
      ('${FOREIGN_SENTINEL_EMAIL}', '${ORG}', 'deleted-user-sentinel-${ERASURE_SENTINEL}x', 'X', 'deactivated');`)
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
    for (const statement of statements) if (statement.trim() !== "") await tx.unsafe(statement)
  })
}

async function kinds(): Promise<Record<string, string>> {
  const rows = (await sql.unsafe(
    `SELECT id::text, user_type FROM ${KERN}.users`,
  )) as unknown as Array<{ id: string; user_type: string }>
  return Object.fromEntries(rows.map((r) => [r.id, r.user_type]))
}

it("marks both placeholder authors system, and nobody else; a second run changes nothing", async () => {
  await apply()
  await apply()
  expect(await kinds()).toEqual({
    [ERASURE_SENTINEL]: "system",
    [CALLS_CREATOR]: "system",
    [ERASED_PERSON]: "member",
    [PERSON]: "member",
    [FOREIGN_SENTINEL_EMAIL]: "member",
  })
})

it("the check takes the system kind and still refuses an unknown one", async () => {
  await sql.unsafe(
    `INSERT INTO users (id, org_id, email, user_type) VALUES ('${id(6)}', '${ORG}', 'a', 'system')`,
  )
  await expect(
    sql.unsafe(
      `INSERT INTO users (id, org_id, email, user_type) VALUES ('${id(7)}', '${ORG}', 'b', 'robot')`,
    ),
  ).rejects.toThrow(/users_type_check/)
})

it("the kind is immutable again once the file has run", async () => {
  await expect(
    sql.unsafe(`UPDATE ${KERN}.users SET user_type = 'member' WHERE id = '${ERASURE_SENTINEL}'`),
  ).rejects.toThrow(/user_type cannot change/)
})

it("members still read system rows, never external ones", async () => {
  const [policy] = (await sql.unsafe(
    `SELECT qual, with_check FROM pg_policies WHERE schemaname = '${KERN}' AND policyname = 'users_members_only'`,
  )) as unknown as Array<{ qual: string; with_check: string }>
  for (const predicate of [policy?.qual, policy?.with_check]) {
    expect(predicate).toContain("'system'")
    expect(predicate).not.toContain("'external'")
  }
})

it("the database gives a role to members only: a system user and an external user are refused", async () => {
  const role = "00000000-0000-4000-8000-0000000366ff"
  const grant = (userId: string) =>
    sql.unsafe(`INSERT INTO user_roles (user_id, role_id) VALUES ('${userId}', '${role}')`)
  await expect(grant(CALLS_CREATOR)).rejects.toThrow("a system user holds no role")
  await expect(grant(ERASURE_SENTINEL)).rejects.toThrow("a system user holds no role")
  await sql.unsafe(
    `INSERT INTO users (id, org_id, email, user_type) VALUES ('${id(8)}', '${ORG}', 'ext', 'external')`,
  )
  await expect(grant(id(8))).rejects.toThrow("an external user holds no role")
  await grant(PERSON)
  // Moving a member's role onto a system user is refused the same.
  await expect(
    sql.unsafe(
      `UPDATE ${KERN}.user_roles SET user_id = '${CALLS_CREATOR}' WHERE user_id = '${PERSON}'`,
    ),
  ).rejects.toThrow("a system user holds no role")
})
