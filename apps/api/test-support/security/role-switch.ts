// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The one matcher for a role switch in SQL text, shared by the two guards that
// look for elevations: role-elevation-sites.test.ts (which files may elevate)
// and the privileged-site enumerator (enumerate.ts, which lists every
// elevation for review).
//
// Postgres switches a transaction's role through any of:
//   SET [LOCAL | SESSION] ROLE x      SET [LOCAL | SESSION] role TO x | = 'x'
//     (the `=` form only at a statement's start: UPDATE ... SET role = is a column)
//   set_config('role', 'x', is_local) RESET ROLE / SET ROLE NONE (back to the login)
// A switch is an elevation unless its target is a literal role a request may
// drop to. A target that is not a literal (an interpolation, a bind parameter,
// text cut at a template boundary) counts as an elevation: what it becomes at
// run time is not known here.

/** Roles a statement may switch DOWN to. */
export const DROP_ROLES: ReadonlySet<string> = new Set(["liaison_rls", "liaison_portal"])

/** `SET [LOCAL|SESSION] ROLE [TO] <target>` (the target possibly empty). */
const SET_ROLE = /\bSET\s+(?:LOCAL\s+|SESSION\s+)?ROLE\b(?!\s*=)(?:\s+TO\b)?\s*([^\s;,)]*)/gi
/**
 * `SET [LOCAL|SESSION] role = <target>`, at the start of a statement or a string
 * only: `UPDATE ... SET role = ...` assigns a column named role.
 */
const SET_ROLE_EQ = /(?:^|[;"'`(])\s*SET\s+(?:LOCAL\s+|SESSION\s+)?ROLE\s*=\s*([^\s;,)]*)/gim
/** `set_config('role', <target>`; the target runs to the next comma or paren. */
const SET_CONFIG_ROLE = /\bset_config\s*\(\s*'role'\s*,\s*([^,)]*)/gi
const RESET_ROLE = /\bRESET\s+ROLE\b/i

/** A literal role name (bare, "quoted" or 'quoted'), or null when the target is not a literal. */
function literalRole(target: string): string | null {
  return (
    /^(?:'([a-z_][a-z0-9_]*)'|"([a-z_][a-z0-9_]*)"|([a-z_][a-z0-9_]*))$/i
      .exec(target.trim())
      ?.slice(1)
      .find((g) => g !== undefined)
      ?.toLowerCase() ?? null
  )
}

/**
 * Whether a SET ROLE target reads as a role switch. `SET ROLE` also occurs in
 * prose (an error message saying "SET ROLE failed"): a bare word that is not a
 * liaison role and not NONE is prose, not SQL. Anything that is not a bare word
 * (an interpolation, `$1`, nothing) is a switch to an unknown role.
 */
function setRoleElevates(target: string): boolean {
  const role = literalRole(target)
  if (role === null) return true
  if (role === "none") return true
  if (!role.startsWith("liaison_")) return /^['"]/.test(target.trim())
  return !DROP_ROLES.has(role)
}

/** Whether `code` switches the role to anything but a drop role (DROP_ROLES). */
export function elevatesRole(code: string): boolean {
  if (RESET_ROLE.test(code)) return true
  for (const re of [SET_ROLE, SET_ROLE_EQ]) {
    for (const m of code.matchAll(re)) if (setRoleElevates(m[1] ?? "")) return true
  }
  for (const m of code.matchAll(SET_CONFIG_ROLE)) {
    const role = literalRole(m[1] ?? "")
    // set_config takes a text value: only a single-quoted literal names a role.
    const quoted = /^'.*'$/.test((m[1] ?? "").trim())
    if (role === null || !quoted || !DROP_ROLES.has(role)) return true
  }
  return false
}
