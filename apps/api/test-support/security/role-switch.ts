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

// The guards read SQL both decoded (the enumerator: a string literal's text) and as
// source (the sites test: a file's text, where a newline in a string is still `\n`).
// A keyword therefore starts after a non-word character or an escape like `\n`, and
// words are separated by whitespace or such escapes.
const START = String.raw`(?<=^|[^A-Za-z0-9_]|\\[ntr])`
const WS = String.raw`(?:\s|\\[ntr])`
/** A SET ROLE target: a quoted name, or a bare word up to a space, a separator, an escape or a quote. */
const TARGET = String.raw`("[^"]*"|'[^']*'|[^\s;,)\\"'\x60]*)`

/** `SET [LOCAL|SESSION] ROLE [TO] <target>` (the target possibly empty). */
const SET_ROLE = new RegExp(
  String.raw`${START}SET${WS}+(?:(?:LOCAL|SESSION)${WS}+)?ROLE\b(?!${WS}*=)(?:${WS}+TO\b)?${WS}*${TARGET}`,
  "gi",
)
/**
 * `SET [LOCAL|SESSION] role = <target>`, at the start of a statement or a string
 * only: `UPDATE ... SET role = ...` assigns a column named role.
 */
const SET_ROLE_EQ = new RegExp(
  String.raw`(?:^|[;"'\x60(]|\\[ntr])${WS}*SET${WS}+(?:(?:LOCAL|SESSION)${WS}+)?ROLE${WS}*=${WS}*${TARGET}`,
  "gim",
)
/** `set_config('role', <target>`; the target runs to the next comma or paren. */
const SET_CONFIG_ROLE = new RegExp(
  String.raw`${START}set_config${WS}*\(${WS}*'role'${WS}*,${WS}*([^,)]*)`,
  "gi",
)
const RESET_ROLE = new RegExp(String.raw`${START}RESET${WS}+ROLE\b`, "i")
/** A whole-line SQL comment inside a statement (`  -- ...`): prose, never run. */
const SQL_LINE_COMMENT = /^[ \t]*--(?:[ \t].*)?$/gm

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
 * Whether `code` switches the role to anything but a drop role (DROP_ROLES).
 * Every SET ROLE target counts, whatever its name: a privileged login is a
 * superuser on some deployments, so `SET ROLE postgres` (or the login's own
 * name) is RESET ROLE by another name. Prose that says "SET ROLE" belongs in a
 * comment: the sites test drops TypeScript comment lines, the enumerator reads
 * string literals only, and whole-line SQL comments are dropped here.
 *
 * Not caught (deliberate obfuscation, by neither guard): a keyword split across
 * string pieces ("SET LOCAL " + "ROLE x"), a 'role' name that is not a literal
 * (set_config($1, $2, true), 'role'::text, a VALUES list), a block comment before
 * the `=` form, and SET SESSION AUTHORIZATION.
 */
export function elevatesRole(code: string): boolean {
  const sql = code.replace(SQL_LINE_COMMENT, "")
  if (RESET_ROLE.test(sql)) return true
  for (const re of [SET_ROLE, SET_ROLE_EQ]) {
    for (const m of sql.matchAll(re)) {
      const role = literalRole(m[1] ?? "")
      if (role === null || !DROP_ROLES.has(role)) return true
    }
  }
  for (const m of sql.matchAll(SET_CONFIG_ROLE)) {
    const role = literalRole(m[1] ?? "")
    // set_config takes a text value: only a single-quoted literal names a role.
    const quoted = /^'.*'$/.test((m[1] ?? "").trim())
    if (role === null || !quoted || !DROP_ROLES.has(role)) return true
  }
  return false
}
