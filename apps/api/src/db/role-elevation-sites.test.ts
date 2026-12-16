// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Containment for the request login. Request transactions (withRlsContext)
// run on the request pools, which log in as `liaison_request` when
// DATABASE_REQUEST_PASSWORD is set (db/connection.ts): a member of liaison_rls
// only, so no statement run from one can `SET ROLE` to a BYPASSRLS role, a
// table owner or a policy owner (request-login.test.ts proves it on the live
// database). The writes request transactions used to make elevated, and that
// must commit with them, are SECURITY DEFINER functions owned by
// liaison_definer (migration 0178); reads and idempotent ensures go to the
// privileged pool (privilegedFrom).
//
// Elevation by `SET ROLE` remains only where the LOGIN is the privileged one
// (DATABASE_URL). This test pins those files: a new switch to any role but a
// drop role (liaison_rls, liaison_portal), in any form the matcher in
// test-support/security/role-switch.ts knows, anywhere else needs a review,
// which means adding its file here with the reason.
import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { elevatesRole as elevates } from "../../test-support/security/role-switch"

const SRC = join(import.meta.dir, "..")

const ELEVATION_SITES: Record<string, string> = {
  "cli/app-rename.ts":
    "the operator's app-rename CLI, on its own pool over the migration login (MIGRATION_DATABASE_URL), acts as liaison_admin (the app schemas' owner) only when that login is a member; no request reaches it",
  "db/privileged.ts":
    "withPrivilegedDb / withSystemDb / withSchemaAdmin on the privileged pool; privilegedFrom elevating in place only when the transaction's login can",
  "infra/boot-phase10.ts":
    "the files SELECT policy rebuild switches to liaison_app, the cloned kernel.files table's owner, inside a withSystemDb transaction that is already liaison_admin; no request reaches it",
  "infra/events/outbox-worker.ts":
    "outbox claim / complete / cleanup, short transactions on the main pool (the privileged login)",
  "modules/sharing/service.ts":
    "asAdmin: in place on a login that can elevate only (the contact merge in withElevatableRlsFrom); refused on the request login",
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      if (name === "node_modules" || name === "tests" || name === "__fixtures__") continue
      sourceFiles(full, out)
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$|test-helpers|test-fixtures/.test(name)) {
      out.push(full)
    }
  }
  return out
}

describe("role elevation sites", () => {
  test("only the reviewed files elevate to liaison_admin or liaison_schema_admin", () => {
    const found = new Set<string>()
    for (const file of sourceFiles(SRC)) {
      const code = readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
        .join("\n")
      if (elevates(code)) found.add(relative(SRC, file))
    }
    expect([...found].sort()).toEqual(Object.keys(ELEVATION_SITES).sort())
  })

  test("the matcher tells a drop to liaison_rls from an elevation", () => {
    // Drops: the RLS entry point switches to the RLS role in the same round trip.
    expect(elevates("set_config('role', 'liaison_rls', true)")).toBe(false)
    expect(elevates("set_config('role', 'liaison_portal', true)")).toBe(false)
    expect(elevates("SET LOCAL ROLE liaison_rls")).toBe(false)
    // Elevations, literal or not.
    expect(elevates("set_config('role', 'liaison_admin', true)")).toBe(true)
    expect(elevates("set_config( 'role' , 'liaison_schema_admin', true)")).toBe(true)
    expect(elevates(`set_config('role', \${target}, true)`)).toBe(true)
    expect(elevates("SELECT set_config('role', $1, true)")).toBe(true)
    expect(elevates('SET LOCAL ROLE "liaison_admin"')).toBe(true)
    expect(elevates("SET ROLE liaison_schema_admin")).toBe(true)
    // The GUC forms of SET ROLE, back to the login, and targets that are not literals.
    expect(elevates("SET LOCAL role TO liaison_admin")).toBe(true)
    expect(elevates("SET role = 'liaison_admin'")).toBe(true)
    expect(elevates("SET LOCAL role = 'liaison_rls'")).toBe(false)
    expect(elevates("RESET ROLE")).toBe(true)
    expect(elevates("SET ROLE NONE")).toBe(true)
    expect(elevates(`SET LOCAL ROLE \${role}`)).toBe(true)
    expect(elevates("SET LOCAL ROLE ")).toBe(true)
    expect(elevates("SET LOCAL ROLE liaison_definer")).toBe(true)
    expect(
      elevates(
        "SELECT set_config('role', 'liaison_admin', true), set_config('app.current_org_id', $1, true)",
      ),
    ).toBe(true)
    // set_config takes text: an unquoted or double-quoted target is not a literal role.
    expect(elevates("set_config('role', liaison_rls, true)")).toBe(true)
    // Any other target, whatever its name: on a superuser login, SET ROLE postgres is RESET ROLE.
    expect(elevates("SET LOCAL ROLE postgres")).toBe(true)
    expect(elevates("SET ROLE pg_write_all_data")).toBe(true)
    expect(elevates("set_config('role', 'postgres', true)")).toBe(true)
    // Source text, where a string's newline is still an escape (the sites test reads files).
    expect(elevates(String.raw`"BEGIN;\nSET LOCAL ROLE liaison_admin"`)).toBe(true)
    expect(elevates(String.raw`"\nset_config('role', 'liaison_admin', true)"`)).toBe(true)
    expect(elevates(String.raw`"\nRESET ROLE"`)).toBe(true)
    expect(elevates(String.raw`"x;\nSET role = 'liaison_admin'"`)).toBe(true)
    expect(elevates(String.raw`"\nSET LOCAL ROLE liaison_rls"`)).toBe(false)
    // Prose about SET ROLE in a whole-line SQL comment is not a switch.
    expect(
      elevates("BEGIN\n  -- the old SET ROLE design granted one\n  ALTER ROLE x NOINHERIT;"),
    ).toBe(false)
    // A column named role is not the role.
    expect(elevates("ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role")).toBe(false)
    expect(elevates("UPDATE kernel.grants SET role = 'liaison_admin' WHERE id = $1")).toBe(false)
    expect(elevates("BEGIN; SET role = 'liaison_admin'")).toBe(true)
  })

  test("request transactions draw from the request pools, never a privileged-login pool", () => {
    const rls = readFileSync(join(SRC, "db/rls.ts"), "utf8")
    const imports = /import \{([^}]*)\} from "\.\/connection"/.exec(rls)?.[1] ?? ""
    expect(imports).toContain("__request_pool_db__")
    expect(imports).toContain("__jobs_pool_db__")
    expect(imports).not.toMatch(/__privileged(_pool|_jobs_pool)?_db__/)
  })
})
