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
export type PrefixSep = ":" | "__" | "."

export type KeepReason = "history" | "opaque" | "backend-value" | "free-text" | "orphan"

export type JsonPathRule = "exact" | "prefix"

export type RenameClass =
  /** The whole value is the id. */
  | { kind: "exact" }
  /** The value starts with the id and one of `seps`; `bare` also rewrites the id alone. */
  | { kind: "prefix"; seps: PrefixSep[]; bare?: boolean }
  /** A text array, element by element. */
  | { kind: "array"; element: "exact" }
  | { kind: "array"; element: "prefix"; seps: PrefixSep[]; bare?: boolean }
  /** A json value, only at the listed paths (`$`, `.key`, `[*]`, `..key`). */
  | {
      kind: "jsonpath"
      paths: { path: string; rule: JsonPathRule; seps?: PrefixSep[]; bare?: boolean }[]
    }
  /** Free text where only `X__<tool>` / `X:<tool>` of a known tool is rewritten. */
  | { kind: "tool-tokens" }
  /** The app's catalog rows: deleted, the catalog then installs the new id. */
  | { kind: "catalog-install" }
  /** BullMQ queue state of the app: moved after the transaction. */
  | { kind: "queue" }
  /** A kernel job's payload: the id at `paths` (exact) is rewritten in place. */
  | { kind: "job-data"; paths: string[] }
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
  /** An env app list: resolved through `currentAppId` at read, reported, never rewritten. */
  | { kind: "env-list" }
  | { kind: "keep"; why: KeepReason }

export type RenameClassKind = RenameClass["kind"]

/** Classes that change values in place (the others act through another mechanism or keep). */
const VALUE_KINDS: ReadonlySet<RenameClassKind> = new Set([
  "exact",
  "prefix",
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
}

function rewritePrefix(
  value: string,
  from: string,
  to: string,
  seps: readonly PrefixSep[],
  bare: boolean,
): string {
  if (bare && value === from) return to
  for (const sep of seps) {
    if (value.startsWith(from + sep)) return to + value.slice(from.length)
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
        ? rewritePrefix(value, from, to, cls.seps, cls.bare === true)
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
    case "jsonpath": {
      let out = value
      for (const p of cls.paths) {
        const seps = p.seps ?? [":", "__"]
        const leaf =
          p.rule === "exact"
            ? (s: string) => (s === from ? to : s)
            : (s: string) => rewritePrefix(s, from, to, seps, p.bare === true)
        out = mapAtPath(out, parsePath(p.path), leaf)
      }
      return out
    }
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

const OBJECT_KEY =
  /^object:(schema|index|constraint|sequence|trigger|policy|function|view|comment):(.+)$/

/**
 * The class of a database object naming `id`, from its key alone. Inside the
 * app's own schema: the schema (and its sequences) moves, indexes and
 * constraints named after it are recomputed, policies, trigger functions,
 * triggers and the schema's DDL-stamp comment are regenerated at registration.
 * Anything else naming the id (a policy, function, view or comment outside the
 * app's schema) is unclassified: null.
 */
export function kernelObjectClass(key: string, id: string): RenameClass | null {
  const m = OBJECT_KEY.exec(key)
  if (!m?.[1] || !m[2]) return null
  const kind = m[1]
  const target = m[2]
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
  "kernel.approval_requests.tool_params": TOOL_FIELDS,
  "kernel.approval_requests.current_payload": TOOL_FIELDS,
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
  "kernel.device_flow_requests.scopes": keep("backend-value"),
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
  // Opaque: a storage key embeds the app but is only ever followed, never parsed.
  "kernel.files.storage_key": keep("opaque"),
  // Backend values: a connection is named after its backend, not its app.
  "kernel.connected_accounts.connection_name": keep("backend-value"),
  "kernel.connection_teardowns.connection_name": keep("backend-value"),
  "kernel.api_adapters.connection_name": keep("backend-value"),
  "kernel.api_adapter_versions.connection_name": keep("backend-value"),
  // Free text: counted, never rewritten.
  "kernel.messages.content": keep("free-text"),
  "kernel.agent_memory.content": keep("free-text"),
  "kernel.agent_memory.description": keep("free-text"),
  // Outside Postgres.
  "queue:app-*": { kind: "queue" },
  "job:*:retry-webhook": { kind: "job-data", paths: ["$.appName"] },
  "search:*": { kind: "search" },
  "redis:bull": { kind: "queue" },
  "redis:app-cron-fanout": { kind: "queue" },
  "redis:fanout": { kind: "redis-flush" },
  "redis:webhook": { kind: "redis-ttl" },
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
