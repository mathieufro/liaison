// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * Where an app id can live, and what an app-id rename does there (pure).
 *
 * Discovery (`app-rename-discover.ts`) finds every place an id occurs; this file
 * says, for each place, whether the rename rewrites it (and by which rule) or
 * keeps it, and why. A place with no class is UNCLASSIFIED and refuses the run:
 * the rename never sweeps text generically, it touches only classified places,
 * with rules whose inverse is exact, in both directions.
 *
 * Location keys:
 *  - columns `<schema>.<table>.<column>` (`<schema>.<table>.*` for a whole table);
 *  - database objects `object:<kind>:<schema>.<name>` (kind: schema, index,
 *    constraint, sequence, trigger, policy, function, view, comment), classified
 *    by `kernelObjectClass` from the key and the id alone;
 *  - queues `queue:<name>[:<state>]`; kernel-queue job payloads
 *    `job:<queue>:<job name>` (`job:*:<job name>` for any queue);
 *  - Redis `redis:<family>`; search `search:<index>`; env `env:<KEY>`;
 *    object storage `store:<prefix>`.
 */

/** A separator after the id that makes a prefixed value (`X:` scopes, `X__` SDK tools, `X.` keys). */
export type PrefixSep = ":" | "__" | "." | "/"

export type KeepReason = "history" | "opaque" | "backend-value" | "free-text" | "orphan"

export type JsonPathRule = "exact" | "prefix"

/**
 * Rows a json path applies to: those whose `column` holds one of `in` (e.g.
 * pending approvals). Other rows keep the value at that path as history.
 */
export interface RowFilter {
  column: string
  in: string[]
}

export interface JsonPathEntry {
  path: string
  rule: JsonPathRule
  seps?: PrefixSep[]
  bare?: boolean
  /** Only rows matching this filter (the rewrite context's `row`); absent = every row. */
  rows?: RowFilter
}

export type RenameClass =
  /** The whole value is the id. */
  | { kind: "exact" }
  /**
   * The value starts with the id and one of `seps`; `bare` also rewrites the id
   * alone. With `lead`, the id follows that fixed lead (`app:<id>/<skill>`).
   */
  | { kind: "prefix"; seps: PrefixSep[]; bare?: boolean; lead?: string }
  /** A space-separated list (`a:b c:d`), each word by the prefix rule. */
  | { kind: "words"; seps: PrefixSep[]; bare?: boolean }
  /** A text array, element by element. */
  | { kind: "array"; element: "exact" }
  | { kind: "array"; element: "prefix"; seps: PrefixSep[]; bare?: boolean }
  /** A json value, only at the listed paths (`$`, `.key`, `[*]`, `..key`). */
  | { kind: "jsonpath"; paths: JsonPathEntry[] }
  /** Free text where only `X__<tool>` / `X:<tool>` of a known tool is rewritten. */
  | { kind: "tool-tokens" }
  /** The app's catalog rows: deleted, the catalog then installs the new id. */
  | { kind: "catalog-install" }
  /** BullMQ queue state of the app: moved after the transaction. */
  | { kind: "queue" }
  /** A kernel job's payload: the id at `paths` (exact) is rewritten in place. */
  | { kind: "job-data"; paths: string[] }
  /**
   * A pending kernel job whose payload is a copy of state the boot rebuilds
   * (a fan-out tick carries its scheduler's template): when `match` finds the
   * id in it, the job and its scheduler are dropped after the transaction and
   * the boot's scheduler sync creates them again from the manifests.
   */
  | { kind: "job-resync"; match: JsonPathEntry[] }
  /** Search documents: reindexed. */
  | { kind: "search" }
  /** Redis markers and caches: deleted (each costs at most one repeated tick). */
  | { kind: "redis-flush" }
  /** Redis keys that expire on their own. */
  | { kind: "redis-ttl" }
  /** The app's Postgres schema (and what moves with it). */
  | { kind: "schema-rename" }
  /** An index or constraint whose name derives from the schema: renamed to the recomputed name. */
  | { kind: "index-recompute" }
  /** Recreated by app registration from the manifest. */
  | { kind: "regenerated"; by: "registration" }
  /**
   * The kernel files SELECT policy: only its exact `files.app = '<id>'`
   * literals are rewritten (ALTER POLICY, in the transaction); any other
   * mention of the id aborts the rename (`rewriteFilesPolicyApp`).
   */
  | { kind: "files-policy-app" }
  /** An env app list: resolved through `currentAppId` at read, reported, never rewritten. */
  | { kind: "env-list" }
  | { kind: "keep"; why: KeepReason }

export type RenameClassKind = RenameClass["kind"]

/** Classes that change values in place (the others act through another mechanism or keep). */
const VALUE_KINDS: ReadonlySet<RenameClassKind> = new Set([
  "exact",
  "prefix",
  "words",
  "array",
  "jsonpath",
  "tool-tokens",
  "job-data",
])

export function isValueClass(cls: RenameClass): boolean {
  return VALUE_KINDS.has(cls.kind)
}

// ── Token boundary ─────────────────────────────────────────────────────────

/** Identifier characters (bracket body): the id is never a hit when one touches it. */
const IDENT = "A-Za-z0-9_-"
/** The same plus `.`, for the character before a token (a host such as `api.<id>.com`). */
const IDENT_OR_DOT = "A-Za-z0-9_.-"

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** The id's schema form: `app_<id with dashes as underscores>`. */
export function appSchemaOf(id: string): string {
  return `app_${id.replace(/-/g, "_")}`
}

/** The forms discovery looks for (documentation and dry-run output). */
export function matchForms(id: string): string[] {
  return [id, `${id}:`, `${id}__`, `${id}.`, `apps.${id}.`, appSchemaOf(id), `app-${id}`, `/${id}/`]
}

/**
 * One regular expression for every form of `id`, valid in JavaScript and in
 * Postgres (ARE). The bare token must not touch an identifier character, nor
 * follow a `.` (a host such as `api.<id>.com`): `<id>:`, `<id>.`, `/<id>/` are
 * bare tokens followed by a separator. The explicit forms carry their own
 * separators: `<id>__<tool>`, `app_<id>` (followed by the end, `.`, `"` or `_`,
 * so index names match), `app-<id>`, `apps.<id>.`.
 */
export function formRegexSource(id: string): string {
  const x = escapeRe(id)
  const schema = escapeRe(appSchemaOf(id))
  return [
    `(?<![${IDENT_OR_DOT}])${x}(?![${IDENT}])`,
    `(?<![${IDENT_OR_DOT}])${x}__`,
    `(?<![A-Za-z0-9])${schema}(?![A-Za-z0-9-])`,
    `(?<![${IDENT_OR_DOT}])app-${x}(?![${IDENT}])`,
    `(?<![${IDENT}])apps\\.${x}\\.`,
  ].join("|")
}

export function formRegex(id: string): RegExp {
  return new RegExp(formRegexSource(id))
}

// ── Rewrite rules ──────────────────────────────────────────────────────────

export interface RewriteContext {
  /** Tool names (without the app prefix) a `tool-tokens` rewrite may touch. */
  tools?: ReadonlySet<string>
  /** The row's filter columns (`RowFilter.column`), for json paths limited to some rows. */
  row?: Readonly<Record<string, unknown>>
}

function rowIn(filter: RowFilter, row: RewriteContext["row"]): boolean {
  const v = row?.[filter.column]
  return typeof v === "string" && filter.in.includes(v)
}

/** The columns a class's row filters read (selected beside the value). */
export function rowFilterColumns(cls: RenameClass): string[] {
  if (cls.kind !== "jsonpath") return []
  return [...new Set(cls.paths.flatMap((p) => (p.rows ? [p.rows.column] : [])))]
}

/** The class with its row filters lifted: what it would change in a row of any state. */
export function withoutRowFilters(cls: RenameClass): RenameClass {
  if (cls.kind !== "jsonpath") return cls
  return { kind: "jsonpath", paths: cls.paths.map(({ rows: _, ...p }) => p) }
}

function rewriteJsonPaths(
  value: unknown,
  paths: readonly JsonPathEntry[],
  from: string,
  to: string,
  row: RewriteContext["row"],
): unknown {
  let out = value
  for (const p of paths) {
    if (p.rows && !rowIn(p.rows, row)) continue
    const seps = p.seps ?? [":", "__"]
    const leaf =
      p.rule === "exact"
        ? (s: string) => (s === from ? to : s)
        : (s: string) => rewritePrefix(s, from, to, seps, p.bare === true)
    out = mapAtPath(out, parsePath(p.path), leaf)
  }
  return out
}

/** True when a `job-resync` job's payload names `id` where its class looks. */
export function resyncMatches(
  cls: Extract<RenameClass, { kind: "job-resync" }>,
  data: unknown,
  id: string,
): boolean {
  const out = rewriteJsonPaths(data, cls.match, id, `${id}\u0000renamed`, undefined)
  return JSON.stringify(out) !== JSON.stringify(data)
}

function rewritePrefix(
  value: string,
  from: string,
  to: string,
  seps: readonly PrefixSep[],
  bare: boolean,
  lead = "",
): string {
  if (!value.startsWith(lead)) return value
  const rest = value.slice(lead.length)
  if (bare && rest === from) return lead + to
  for (const sep of seps) {
    if (rest.startsWith(from + sep)) return lead + to + rest.slice(from.length)
  }
  return value
}

type PathStep = { key: string } | { each: true } | { deep: string }

function parsePath(path: string): PathStep[] {
  if (!path.startsWith("$")) throw new Error(`json path must start with $: ${path}`)
  const steps: PathStep[] = []
  let rest = path.slice(1)
  while (rest.length > 0) {
    let m = /^\.\.([A-Za-z0-9_]+)/.exec(rest)
    if (m?.[1]) {
      steps.push({ deep: m[1] })
      rest = rest.slice(m[0].length)
      continue
    }
    m = /^\.([A-Za-z0-9_]+)/.exec(rest)
    if (m?.[1]) {
      steps.push({ key: m[1] })
      rest = rest.slice(m[0].length)
      continue
    }
    if (rest.startsWith("[*]")) {
      steps.push({ each: true })
      rest = rest.slice(3)
      continue
    }
    throw new Error(`unsupported json path: ${path}`)
  }
  return steps
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

/** Apply `leaf` to every string at `steps` under `value`; returns the same object when nothing changed. */
function mapAtPath(value: unknown, steps: PathStep[], leaf: (s: string) => string): unknown {
  const [step, ...rest] = steps
  if (!step) return typeof value === "string" ? leaf(value) : value
  if ("key" in step) {
    if (!isRecord(value) || !(step.key in value)) return value
    const next = mapAtPath(value[step.key], rest, leaf)
    return next === value[step.key] ? value : { ...value, [step.key]: next }
  }
  if ("each" in step) {
    if (!Array.isArray(value)) return value
    let changed = false
    const out = value.map((v) => {
      const n = mapAtPath(v, rest, leaf)
      if (n !== v) changed = true
      return n
    })
    return changed ? out : value
  }
  // Recursive descent: the key at any depth, then the rest of the path from there.
  const key = step.deep
  if (Array.isArray(value)) {
    let changed = false
    const out = value.map((v) => {
      const n = mapAtPath(v, steps, leaf)
      if (n !== v) changed = true
      return n
    })
    return changed ? out : value
  }
  if (!isRecord(value)) return value
  let changed = false
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) {
    let n = mapAtPath(v, steps, leaf)
    if (k === key) n = mapAtPath(n, rest, leaf)
    if (n !== v) changed = true
    out[k] = n
  }
  return changed ? out : value
}

function rewriteToolTokens(
  text: string,
  from: string,
  to: string,
  tools: ReadonlySet<string>,
): string {
  const re = new RegExp(
    `(?<![${IDENT_OR_DOT}])${escapeRe(from)}(__|:)([A-Za-z0-9_]+)(?![${IDENT}])`,
    "g",
  )
  return text.replace(re, (whole, sep: string, tool: string) =>
    tools.has(tool) ? `${to}${sep}${tool}` : whole,
  )
}

/**
 * The value after renaming `from` to `to` at a place of class `cls`. Returns
 * the value itself (same reference) when nothing changes, and always for the
 * classes that act through another mechanism or keep.
 */
export function rewrite(
  cls: RenameClass,
  value: unknown,
  from: string,
  to: string,
  ctx: RewriteContext = {},
): unknown {
  switch (cls.kind) {
    case "exact":
      return value === from ? to : value
    case "prefix":
      return typeof value === "string"
        ? rewritePrefix(value, from, to, cls.seps, cls.bare === true, cls.lead)
        : value
    case "words":
      return typeof value === "string"
        ? value
            .split(" ")
            .map((w) => rewritePrefix(w, from, to, cls.seps, cls.bare === true))
            .join(" ")
        : value
    case "array": {
      if (!Array.isArray(value)) return value
      let changed = false
      const out = value.map((v) => {
        if (typeof v !== "string") return v
        const n =
          cls.element === "exact"
            ? v === from
              ? to
              : v
            : rewritePrefix(v, from, to, cls.seps, cls.bare === true)
        if (n !== v) changed = true
        return n
      })
      return changed ? out : value
    }
    case "jsonpath":
      return rewriteJsonPaths(value, cls.paths, from, to, ctx.row)
    case "job-data": {
      let out = value
      for (const path of cls.paths) {
        out = mapAtPath(out, parsePath(path), (s) => (s === from ? to : s))
      }
      return out
    }
    case "tool-tokens":
      return typeof value === "string" && ctx.tools
        ? rewriteToolTokens(value, from, to, ctx.tools)
        : value
    default:
      return value
  }
}

/**
 * The class the reverse direction applies (with `from` and `to` swapped).
 * Every rule here is its own inverse: exact and prefix match whole tokens, so
 * `rewrite(inverse(c), rewrite(c, v, a, b), b, a)` gives `v` back for any `v`
 * that held no `b` in a rewritten position before the forward run.
 */
export function inverse(cls: RenameClass): RenameClass {
  return structuredClone(cls)
}

/**
 * True when the class's own rewrite would still change `value`: the place still
 * holds the id where the rename puts the new one. Post-run checks count a
 * classified place as holding the old id only by this, never by the regex, so
 * a backend value at an unlisted json path does not count.
 */
export function classMatches(
  cls: RenameClass,
  value: unknown,
  id: string,
  ctx: RewriteContext = {},
): boolean {
  const sentinel = `${id}\u0000renamed`
  const out = rewrite(cls, value, id, sentinel, ctx)
  return JSON.stringify(out) !== JSON.stringify(value)
}

// ── Database objects ───────────────────────────────────────────────────────

/**
 * The kernel files SELECT policy has one branch per registered fileParent,
 * naming its app as `files.app = '<id>'` (`modules/files/rls-builder.ts`). The
 * boot rebuilds it from the catalog, but an older release refuses to rebuild a
 * policy written from a newer catalog (`infra/boot-phase10.ts`), so the rename
 * rewrites those literals itself, in both directions: the policy then names
 * the id each release reads, whichever boot runs next.
 */
const FILES_POLICY_KEY = "policy:kernel.files.files_select"

function escapeSqlLiteral(s: string): string {
  return s.replace(/'/g, "''")
}

/** `files.app = '<id>'::text`, the deparsed form of the policy's app literal. */
function filesAppLiteralRe(id: string): RegExp {
  return new RegExp(
    `(?<!["${IDENT_OR_DOT}])files\\.app = '${escapeRe(escapeSqlLiteral(id))}'::text`,
    "g",
  )
}

/** A SQL string literal as `pg_get_expr` deparses it (`''` is a quote inside it). */
const SQL_STRING_LITERAL = /'(?:[^']|'')*'/g

export type FilesPolicyRewrite =
  | { ok: true; expr: string; literals: number }
  | { ok: false; reason: string }

/**
 * The files SELECT policy's USING expression (as `pg_get_expr` deparses it)
 * with every `files.app = '<from>'` literal set to `<to>`. Refused when the
 * expression already names `<to>` that way, or names `<from>` in any other
 * string literal (a scope, an entity type, a pattern) or in its schema forms:
 * the rename then aborts rather than edit
 * a policy it does not recognize. The app's schema qualifier `app_<from>.` is
 * allowed only because the transaction renames that schema itself (a dry run
 * reads the policy before the schema moves; after it, Postgres deparses the
 * new name).
 */
export function rewriteFilesPolicyApp(expr: string, from: string, to: string): FilesPolicyRewrite {
  if (filesAppLiteralRe(to).test(expr)) {
    return { ok: false, reason: `files_policy: already names files.app = '${to}'` }
  }
  let literals = 0
  const out = expr.replace(filesAppLiteralRe(from), () => {
    literals++
    return `files.app = '${escapeSqlLiteral(to)}'::text`
  })
  const schema = escapeRe(appSchemaOf(from))
  const rest = out.replace(new RegExp(`(?<!["${IDENT_OR_DOT}])("?)${schema}\\1\\.`, "g"), "")
  // The id is a value: it is read in the string literals. Outside them only
  // the schema forms count; an identifier spelled like the id (a table or
  // column named after a common word) is not a mention of it.
  const quoted = (rest.match(SQL_STRING_LITERAL) ?? []).join(" ")
  const outside = rest.replace(SQL_STRING_LITERAL, "''")
  const schemaForms = new RegExp(
    `(?<![A-Za-z0-9])${schema}(?![A-Za-z0-9-])|(?<![${IDENT_OR_DOT}])app-${escapeRe(from)}(?![${IDENT}])|(?<![${IDENT}])apps\\.${escapeRe(from)}\\.`,
  )
  if (new RegExp(formRegexSource(from)).test(quoted) || schemaForms.test(outside)) {
    return {
      ok: false,
      reason: `files_policy: names ${from} outside its files.app literals; not rewritten`,
    }
  }
  return { ok: true, expr: out, literals }
}

const OBJECT_KEY =
  /^object:(schema|index|constraint|sequence|trigger|policy|function|view|comment):(.+)$/

/**
 * The class of a database object naming `id`, from its key alone. Inside the
 * app's own schema: the schema (and its sequences) moves, indexes and
 * constraints named after it are recomputed, policies, trigger functions,
 * triggers and the schema's DDL-stamp comment are regenerated at registration.
 * Outside it, only the kernel files SELECT policy is classified: its app
 * literals are rewritten (`FILES_POLICY_KEY`). Anything else
 * naming the id (a policy, function, view or comment outside the app's schema)
 * is unclassified: null.
 */
export function kernelObjectClass(key: string, id: string): RenameClass | null {
  const m = OBJECT_KEY.exec(key)
  if (!m?.[1] || !m[2]) return null
  const kind = m[1]
  const target = m[2]
  if (`${kind}:${target}` === FILES_POLICY_KEY) return { kind: "files-policy-app" }
  const schema = appSchemaOf(id)
  if (kind === "schema") return target === schema ? { kind: "schema-rename" } : null
  if (kind === "comment")
    return target === schema ? { kind: "regenerated", by: "registration" } : null
  const dot = target.indexOf(".")
  if (dot < 0 || target.slice(0, dot) !== schema) return null
  const name = target.slice(dot + 1)
  switch (kind) {
    case "index":
    case "constraint":
      return name.startsWith(`idx_${schema}_`) || name.startsWith(`uniq_${schema}_`)
        ? { kind: "index-recompute" }
        : null
    case "sequence":
      return { kind: "schema-rename" }
    case "policy":
    case "function":
    case "trigger":
      return { kind: "regenerated", by: "registration" }
    default:
      return null
  }
}

// ── Kernel locations ───────────────────────────────────────────────────────

const EXACT: RenameClass = { kind: "exact" }
/** A scope: `X:...`, or the bare id (a prefix grant of the whole app). */
const SCOPE: RenameClass = { kind: "prefix", seps: [":"], bare: true }
const SCOPE_ARRAY: RenameClass = { kind: "array", element: "prefix", seps: [":"], bare: true }
const SCOPE_JSON_ARRAY: RenameClass = {
  kind: "jsonpath",
  paths: [{ path: "$[*]", rule: "prefix", seps: [":"], bare: true }],
}
/** A tool key: `X:<tool>` (kernel) or `X__<tool>` (agent SDK name). */
const TOOL: RenameClass = { kind: "prefix", seps: [":", "__"] }
const TOOL_ARRAY: RenameClass = { kind: "array", element: "prefix", seps: [":", "__"] }
/** Record types, events, attention kinds: `X:<rest>`. */
const COLON: RenameClass = { kind: "prefix", seps: [":"] }
const TOOL_FIELDS: RenameClass = {
  kind: "jsonpath",
  paths: [
    { path: "$..tool", rule: "prefix" },
    { path: "$..toolName", rule: "prefix" },
  ],
}
const keep = (why: KeepReason): RenameClass => ({ kind: "keep", why })

/**
 * Approvals not decided yet: their payload is what an approver will still act
 * on. `deferred` is a bundle step waiting on the step before it; it runs once
 * that one is approved, so it is as undecided as `pending`.
 */
const PENDING_APPROVALS: RowFilter = { column: "status", in: ["pending", "deferred"] }
/**
 * Scope-valued fields of gated tools' params (skills' `requiredScopes`, roles'
 * `scopes` / `grantScopes` / `revokeScopes`, a member's `grant` / `revoke`,
 * sub-agents' `scopeCeiling`, policies' `requiresScope`). Rewritten in undecided
 * approvals only: a decided approval's payload is what was decided (history).
 */
const PENDING_SCOPE_FIELDS: JsonPathEntry[] = [
  "$..requiredScopes[*]",
  "$..scopes[*]",
  "$..grantScopes[*]",
  "$..revokeScopes[*]",
  "$..grant[*]",
  "$..revoke[*]",
  "$..scopeCeiling[*]",
  "$..requiresScope",
].map(
  (path): JsonPathEntry => ({
    path,
    rule: "prefix",
    seps: [":"],
    bare: true,
    rows: PENDING_APPROVALS,
  }),
)
const APPROVAL_PAYLOAD: RenameClass = {
  kind: "jsonpath",
  paths: [
    { path: "$..tool", rule: "prefix" },
    { path: "$..toolName", rule: "prefix" },
    ...PENDING_SCOPE_FIELDS,
  ],
}

/**
 * Every kernel place an app id can live, by location key. Grounding: the
 * kernel's app-keyed families (registry rows, access, catalog, scope grants,
 * tool keys, approvals, document rules, files, routines, connections,
 * webhooks, entity-keyed rows, toggles, agents, scope-bearing columns, nested
 * json references) plus the places outside Postgres. A column that holds an id
 * and is not listed is unclassified and refuses a run; the scope-column guard
 * (`scopeColumnsUnclassified`) fails on any kernel column named like a scope
 * that is missing here.
 */
export const KERNEL_LOCATIONS: Readonly<Record<string, RenameClass>> = {
  // App registry, access, toggles and entity-keyed rows: the id itself.
  "kernel.apps.name": EXACT,
  "kernel.apps.every_member_scopes": SCOPE_ARRAY,
  "kernel.org_app_access.app": EXACT,
  "kernel.app_attention_items.app": EXACT,
  "kernel.attention_events.app": EXACT,
  "kernel.app_documents.app": EXACT,
  "kernel.app_document_usage.app": EXACT,
  "kernel.app_sequences.app_id": EXACT,
  "kernel.app_usage_daily.app": EXACT,
  "kernel.saved_views.app": EXACT,
  "kernel.thread_references.app": EXACT,
  "kernel.timeline_entries.app": EXACT,
  "kernel.files.app": EXACT,
  "kernel.disabled_app_skills.app_name": EXACT,
  "kernel.org_app_features.app_name": EXACT,
  "kernel.app_seeded_assets.app_name": EXACT,
  "kernel.routines.app_name": EXACT,
  "kernel.connected_accounts.app_name": EXACT,
  "kernel.connection_teardowns.app_name": EXACT,
  "kernel.webhook_inbox.app_name": EXACT,
  "kernel.sub_agent_definitions.app_name": EXACT,
  "kernel.api_adapters.app_name": EXACT,
  "kernel.api_adapter_versions.app_name": EXACT,
  "kernel.client_actions.target_app": EXACT,
  "kernel.file_upload_sessions.target_app": EXACT,
  "kernel.attention_subscriptions.source": EXACT,
  // Nested references.
  "kernel.organizations.settings": {
    kind: "jsonpath",
    paths: [{ path: "$.enabledApps[*]", rule: "exact" }],
  },
  "kernel.skills.auto_attach": { kind: "jsonpath", paths: [{ path: "$.apps[*]", rule: "exact" }] },
  "kernel.user_preferences.hidden_sidebar_apps": {
    kind: "jsonpath",
    paths: [{ path: "$[*]", rule: "exact" }],
  },
  "kernel.dashboards.spec": {
    kind: "jsonpath",
    paths: [
      { path: "$..tool", rule: "prefix" },
      { path: "$..app", rule: "exact" },
    ],
  },
  "kernel.dashboard_versions.spec": {
    kind: "jsonpath",
    paths: [
      { path: "$..tool", rule: "prefix" },
      { path: "$..app", rule: "exact" },
    ],
  },
  "kernel.approval_requests.tool_params": APPROVAL_PAYLOAD,
  "kernel.approval_requests.current_payload": APPROVAL_PAYLOAD,
  "kernel.routine_runs.steps": TOOL_FIELDS,
  // Scope-bearing columns (they gate visibility and authority).
  "kernel.role_scope_grants.scope": SCOPE,
  "kernel.user_scope_grants.scope": SCOPE,
  "kernel.scope_disclosure_policy.scope": SCOPE,
  "kernel.auto_approve_policies.requires_scope": SCOPE,
  "kernel.approval_requests.approve_scope": SCOPE,
  "kernel.approval_requests.proposing_turn_scopes": SCOPE_ARRAY,
  "kernel.messages.required_scopes": SCOPE_ARRAY,
  "kernel.agent_memory.required_scopes": SCOPE_ARRAY,
  "kernel.agent_thread_checkpoints.required_scopes": SCOPE_ARRAY,
  "kernel.skills.required_scopes": SCOPE_ARRAY,
  "kernel.secret_requests.required_scopes": SCOPE_ARRAY,
  "kernel.scope_requests.requested_scopes": SCOPE_ARRAY,
  "kernel.scope_requests.granted_scopes": SCOPE_ARRAY,
  "kernel.webhook_inbox.scopes": SCOPE_ARRAY,
  "kernel.routines.scopes": SCOPE_ARRAY,
  "kernel.routines.inferred_scopes": SCOPE_ARRAY,
  "kernel.sessions.scope_ceiling": SCOPE_ARRAY,
  "kernel.sub_agent_definitions.scope_ceiling": SCOPE_ARRAY,
  "kernel.mcp_connections.mint_scope_snapshot": SCOPE_ARRAY,
  "kernel.app_draft_versions.taint_scopes": SCOPE_ARRAY,
  "kernel.agents.scope_ceiling": SCOPE_JSON_ARRAY,
  "kernel.agents.ceiling_restriction": SCOPE_JSON_ARRAY,
  "kernel.node_jobs.source_required_scopes": SCOPE_JSON_ARRAY,
  "kernel.node_jobs.result_required_scopes": SCOPE_JSON_ARRAY,
  // OAuth scopes of outside providers and device-flow grants name no app.
  "kernel.oauth_providers.scopes": keep("backend-value"),
  // Liaison scopes a device login asks for, space-separated (`a:b:read c:d`).
  "kernel.device_flow_requests.scopes": { kind: "words", seps: [":"], bare: true },
  // Tool keys, record types, events, attention kinds.
  "kernel.approval_requests.tool_name": TOOL,
  "kernel.approved_handler_executions.tool_name": TOOL,
  "kernel.approval_policies.tool_name": TOOL,
  "kernel.auto_approve_policies.tool_name": TOOL,
  "kernel.agents.tool_allowlist": TOOL_ARRAY,
  "kernel.agents.tool_denylist": TOOL_ARRAY,
  "kernel.sub_agent_definitions.tool_allowlist": TOOL_ARRAY,
  "kernel.sub_agent_definitions.tool_denylist": TOOL_ARRAY,
  "kernel.mcp_connections.discovered_tools": TOOL_ARRAY,
  "kernel.mcp_connections.surfaced_skills": TOOL_ARRAY,
  "kernel.agent_skill_index.skill_name": TOOL,
  "kernel.document_template_rules.record_type": COLON,
  "kernel.document_templates.record_type": COLON,
  "kernel.routines.event": COLON,
  "kernel.attention_events.kind": COLON,
  "kernel.attention_subscriptions.kinds": { kind: "array", element: "prefix", seps: [":"] },
  "kernel.routines.prompt": { kind: "tool-tokens" },
  "kernel.node_permission_prompts.tool_name": TOOL,
  "kernel.threads.agent_discovered_tools": {
    kind: "jsonpath",
    paths: [{ path: "$[*]", rule: "prefix", seps: [":", "__"] }],
  },
  "kernel.routines.flow": TOOL_FIELDS,
  "kernel.routine_runs.flow_context": TOOL_FIELDS,
  // A skill forked from an app's skill: `app:<app>/<skill>`.
  "kernel.skills.forked_from": { kind: "prefix", seps: ["/"], lead: "app:" },
  "kernel.app_drafts.published_app_name": EXACT,
  "kernel.app_drafts.base_name": EXACT,
  // Catalog rows: deleted, the catalog installs the new id from the image.
  "kernel.apps_installed.*": { kind: "catalog-install" },
  "kernel.apps_active_version.*": { kind: "catalog-install" },
  // History: what happened under the old id stays as it happened.
  "kernel.app_activation_events.app": keep("history"),
  "kernel.app_rename_runs.*": keep("history"),
  "kernel.app_adoptions.app_name": keep("history"),
  "kernel.audit_log.*": keep("history"),
  "kernel.app_scope_grant_audit.*": keep("history"),
  "kernel.agent_runs.effective_scopes": keep("history"),
  "kernel.app_logs.*": keep("history"),
  // Exactly-once keys of effects already done (`tool:<turn>:<app>__<tool>:...`):
  // a rewritten key would let the effect run again.
  "kernel.effect_ledger.key": keep("history"),
  // Opaque: a storage key embeds the app but is only ever followed, never parsed.
  "kernel.files.storage_key": keep("opaque"),
  // Backend values: a connection is named after its backend, not its app.
  "kernel.connected_accounts.connection_name": keep("backend-value"),
  // An app's own settings values (backend names, accounts), not references to the app.
  "kernel.apps.config": keep("backend-value"),
  // Why an app did not load, for the admin (the registration gate's own
  // `rename_pending` message names the old id; the runner deletes those rows).
  "kernel.apps.problem_message": keep("free-text"),
  // System-written error, failure and summary text: it echoes app ids, tool
  // names and `app_<id>.<table>` database errors as they were when written.
  "kernel.app_activation_events.reason_message": keep("free-text"),
  "kernel.app_attention_items.error": keep("free-text"),
  "kernel.connected_accounts.status_message": keep("free-text"),
  "kernel.connection_teardowns.last_error": keep("free-text"),
  "kernel.control_plane_outbox.last_error": keep("free-text"),
  "kernel.files.analysis_error": keep("free-text"),
  "kernel.files.analysis_summary": keep("free-text"),
  "kernel.node_jobs.error": keep("free-text"),
  "kernel.node_sessions.error": keep("free-text"),
  "kernel.node_sessions.result_summary": keep("free-text"),
  "kernel.node_permission_prompts.summary": keep("free-text"),
  "kernel.org_deletions.error": keep("free-text"),
  "kernel.org_exports.error": keep("free-text"),
  "kernel.routine_runs.error": keep("free-text"),
  "kernel.routines.last_run_error": keep("free-text"),
  "kernel.scope_requests.reason": keep("free-text"),
  "kernel.scope_requests.summary": keep("free-text"),
  "kernel.scope_requests.decision_reason": keep("free-text"),
  "kernel.webhook_inbox.last_error": keep("free-text"),
  "kernel.connection_teardowns.connection_name": keep("backend-value"),
  "kernel.api_adapters.connection_name": keep("backend-value"),
  "kernel.api_adapter_versions.connection_name": keep("backend-value"),
  "kernel.agent_runs.*": keep("history"),
  "kernel.agent_turns.*": keep("history"),
  "kernel.agent_turn_events.*": keep("history"),
  "kernel.node_session_events.*": keep("history"),
  "kernel.node_session_commands.*": keep("history"),
  "kernel.dashboard_table_changes.*": keep("history"),
  "kernel.dashboard_table_sync_ledger.*": keep("history"),
  "kernel.timeline_entries.*": keep("history"),
  "kernel.import_runs.*": keep("history"),
  "kernel.import_ledger.*": keep("history"),
  "kernel.webhook_inbox.payload": keep("history"),
  "kernel.webhook_inbox.headers": keep("history"),
  "kernel.pending_events.payload": keep("history"),
  "kernel.control_plane_outbox.data": keep("history"),
  "kernel.approved_handler_executions.result": keep("history"),
  "kernel.approved_handler_executions.error": keep("history"),
  "kernel.notification_deliveries.payload": keep("history"),
  "kernel.messages.metadata": keep("history"),
  // An app's own documents and counters: its data, not references to it.
  "kernel.app_documents.data": keep("backend-value"),
  "kernel.app_documents.collection": keep("backend-value"),
  "kernel.app_document_usage.collection": keep("backend-value"),
  "kernel.app_sequences.key": keep("backend-value"),
  // Table backings and sync rules call tools.
  "kernel.dashboard_tables.backing": TOOL_FIELDS,
  "kernel.dashboard_tables.sync_rules": TOOL_FIELDS,
  // Free text: counted, never rewritten.
  "kernel.messages.content": keep("free-text"),
  "kernel.skills.body": keep("free-text"),
  "kernel.skills.description": keep("free-text"),
  "kernel.skills.domain": keep("free-text"),
  "kernel.agents.system_prompt": keep("free-text"),
  "kernel.agents.purpose": keep("free-text"),
  "kernel.sub_agent_definitions.system_prompt": keep("free-text"),
  "kernel.sub_agent_definitions.when_to_use": keep("free-text"),
  "kernel.thread_episodes.body": keep("free-text"),
  "kernel.thread_episodes.title": keep("free-text"),
  "kernel.agent_thread_checkpoints.summary": keep("free-text"),
  "kernel.agent_thread_checkpoints.core_brief": keep("free-text"),
  "kernel.routines.description": keep("free-text"),
  "kernel.approval_requests.summary": keep("free-text"),
  "kernel.approval_requests.reason": keep("free-text"),
  "kernel.attention_events.summary": keep("free-text"),
  "kernel.call_summaries.summary": keep("free-text"),
  "kernel.call_summaries.transcript": keep("free-text"),
  "kernel.call_summaries.followups": keep("free-text"),
  "kernel.call_chunks.text": keep("free-text"),
  "kernel.node_jobs.prompt": keep("free-text"),
  "kernel.node_sessions.prompt": keep("free-text"),
  "kernel.threads.title": keep("free-text"),
  "kernel.threads.description": keep("free-text"),
  "kernel.threads.topic": keep("free-text"),
  "kernel.agent_memory.content": keep("free-text"),
  "kernel.agent_memory.description": keep("free-text"),
  // Outside Postgres.
  "queue:app-*": { kind: "queue" },
  "job:*:retry-webhook": { kind: "job-data", paths: ["$.appName"] },
  // A fan-out tick carries its scheduler's template (the app, its runsFor
  // connections `<app>:<connection>`), rebuilt from the manifests at boot.
  "job:*:app-cron-fanout": {
    kind: "job-resync",
    match: [
      { path: "$.app", rule: "exact" },
      { path: "$.runsFor.connections[*]", rule: "prefix", seps: [":"] },
    ],
  },
  // A search rebuild's payload is only its free-text reason, which names the
  // ids when the rename's own search step asked for it.
  "job:*:search-reindex-full": keep("free-text"),
  "search:*": { kind: "search" },
  "redis:bull": { kind: "queue" },
  "redis:app-cron-fanout": { kind: "queue" },
  "redis:fanout": { kind: "redis-flush" },
  "redis:webhook": { kind: "redis-ttl" },
  // Idempotency guards and connection rate windows: they expire on their own,
  // and dropping a guard could let a side effect run twice. Never flushed.
  "redis:app_idem": { kind: "redis-ttl" },
  "redis:app_idem_idx": { kind: "redis-ttl" },
  "redis:applimit": { kind: "redis-ttl" },
  "redis:system": { kind: "redis-flush" },
  "redis:job": { kind: "redis-flush" },
  "redis:event": { kind: "redis-flush" },
  "redis:app": { kind: "redis-flush" },
  "redis:search": { kind: "redis-flush" },
  "redis:reindex": { kind: "redis-flush" },
  "redis:reconcile": { kind: "redis-flush" },
  "env:LIAISON_FRAMED_APPS": { kind: "env-list" },
  "store:instance/apps": keep("orphan"),
}

/**
 * The class of a location: the rename entry's override (a class name from
 * `NAMED_CLASSES`), then the kernel table (exact key, then the `.*` / `*`
 * wildcard forms), then the renamed app's own schema (backend values unless
 * overridden). Null = unclassified.
 */
export function locationClass(
  key: string,
  ids: { from: string; to: string },
  overrides: Readonly<Record<string, string>> = {},
): RenameClass | null {
  const named = overrides[key]
  if (named !== undefined) return NAMED_CLASSES[named] ?? null
  if (key.startsWith("object:"))
    return kernelObjectClass(key, ids.from) ?? kernelObjectClass(key, ids.to)
  const direct = KERNEL_LOCATIONS[key]
  if (direct) return direct
  for (const wild of wildcardsOf(key)) {
    const cls = KERNEL_LOCATIONS[wild]
    if (cls) return cls
  }
  // The renamed app's own columns name its backend (`carrier_backend`, `callback_url`).
  for (const id of [ids.from, ids.to]) {
    if (key.startsWith(`${appSchemaOf(id)}.`) && key.split(".").length === 3) {
      return keep("backend-value")
    }
  }
  return null
}

function wildcardsOf(key: string): string[] {
  const out: string[] = []
  const col = /^([^.:]+)\.([^.]+)\.[^.]+$/.exec(key)
  if (col) out.push(`${col[1]}.${col[2]}.*`)
  const job = /^job:[^:]+:(.+)$/.exec(key)
  if (job) out.push(`job:*:${job[1]}`)
  if (key.startsWith("queue:app-")) out.push("queue:app-*")
  if (key.startsWith("search:")) out.push("search:*")
  if (key.startsWith("store:instance/apps/")) out.push("store:instance/apps")
  return out
}

/** Classes a registry entry may name in its per-location overrides. */
export const NAMED_CLASSES: Readonly<Record<string, RenameClass>> = {
  exact: EXACT,
  scope: SCOPE,
  "scope-array": SCOPE_ARRAY,
  tool: TOOL,
  "tool-array": TOOL_ARRAY,
  "colon-prefix": COLON,
  "keep-history": keep("history"),
  "keep-opaque": keep("opaque"),
  "keep-backend-value": keep("backend-value"),
  "keep-free-text": keep("free-text"),
}
