// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import {
  classMatches,
  formRegex,
  inverse,
  KERNEL_LOCATIONS,
  kernelObjectClass,
  locationClass,
  matchForms,
  type RenameClass,
  resyncMatches,
  rewrite,
  rewriteFilesPolicyApp,
  rowFilterColumns,
  withoutRowFilters,
} from "~/modules/apps/app-rename-classes"

const A = "rename-alpha"
const B = "rename-beta"
const TOOLS = new Set(["ping", "quote_batch"])

/** Forward with (A -> B), then back with the inverse class (B -> A). */
function roundTrip(cls: RenameClass, value: unknown): { forward: unknown; back: unknown } {
  const forward = rewrite(cls, value, A, B, { tools: TOOLS })
  const back = rewrite(inverse(cls), forward, B, A, { tools: TOOLS })
  return { forward, back }
}

const CASES: { name: string; cls: RenameClass; value: unknown; forward: unknown }[] = [
  {
    name: "words: a space-separated scope list",
    cls: { kind: "words", seps: [":"], bare: true },
    value: `kernel:threads:read ${A}:items:read ${A} ${A}x:y`,
    forward: `kernel:threads:read ${B}:items:read ${B} ${A}x:y`,
  },
  {
    name: "prefix with a fixed lead",
    cls: { kind: "prefix", seps: ["/"], lead: "app:" },
    value: `app:${A}/daily-digest`,
    forward: `app:${B}/daily-digest`,
  },
  {
    name: "prefix with a lead leaves another lead",
    cls: { kind: "prefix", seps: ["/"], lead: "app:" },
    value: `skill:${A}/daily-digest`,
    forward: `skill:${A}/daily-digest`,
  },
  { name: "exact", cls: { kind: "exact" }, value: A, forward: B },
  {
    name: "exact leaves another id",
    cls: { kind: "exact" },
    value: "rename-gamma",
    forward: "rename-gamma",
  },
  {
    name: "prefix scope",
    cls: { kind: "prefix", seps: [":"] },
    value: `${A}:items:read`,
    forward: `${B}:items:read`,
  },
  {
    name: "prefix sdk tool",
    cls: { kind: "prefix", seps: [":", "__"] },
    value: `${A}__ping`,
    forward: `${B}__ping`,
  },
  {
    name: "prefix catalog key",
    cls: { kind: "prefix", seps: ["."] },
    value: `${A}.title`,
    forward: `${B}.title`,
  },
  { name: "prefix bare", cls: { kind: "prefix", seps: [":"], bare: true }, value: A, forward: B },
  { name: "prefix not bare", cls: { kind: "prefix", seps: [":"] }, value: A, forward: A },
  {
    name: "prefix only the leading token (connection grant)",
    cls: { kind: "prefix", seps: [":"] },
    value: `${A}:${A}`,
    forward: `${B}:${A}`,
  },
  {
    name: "array exact",
    cls: { kind: "array", element: "exact" },
    value: ["other", A],
    forward: ["other", B],
  },
  {
    name: "array prefix",
    cls: { kind: "array", element: "prefix", seps: [":"] },
    value: [`${A}:*`, "mail:read"],
    forward: [`${B}:*`, "mail:read"],
  },
  {
    name: "jsonpath at listed paths only",
    cls: {
      kind: "jsonpath",
      paths: [
        { path: "$.enabledApps[*]", rule: "exact" },
        { path: "$..tool", rule: "prefix" },
      ],
    },
    value: {
      enabledApps: ["mail", A],
      blocks: [{ kind: "tool", tool: `${A}:search` }, { nested: { tool: `${A}__ping` } }],
      backend: A,
    },
    forward: {
      enabledApps: ["mail", B],
      blocks: [{ kind: "tool", tool: `${B}:search` }, { nested: { tool: `${B}__ping` } }],
      backend: A,
    },
  },
  {
    name: "tool-tokens rewrites known tools only",
    cls: { kind: "tool-tokens" },
    value: `Call ${A}__ping then ${A}:quote_batch; ${A}__unknown and ${A} stay.`,
    forward: `Call ${B}__ping then ${B}:quote_batch; ${A}__unknown and ${A} stay.`,
  },
  {
    name: "job-data at its paths",
    cls: { kind: "job-data", paths: ["$.appName"] },
    value: { appName: A, endpointName: A },
    forward: { appName: B, endpointName: A },
  },
]

const ACTING_ELSEWHERE: RenameClass[] = [
  { kind: "catalog-install" },
  { kind: "queue" },
  { kind: "search" },
  { kind: "redis-flush" },
  { kind: "redis-ttl" },
  { kind: "schema-rename" },
  { kind: "index-recompute" },
  { kind: "regenerated", by: "registration" },
  { kind: "files-policy-app" },
  { kind: "env-list" },
  { kind: "keep", why: "history" },
  { kind: "keep", why: "opaque" },
  { kind: "keep", why: "backend-value" },
  { kind: "keep", why: "free-text" },
  { kind: "keep", why: "orphan" },
  { kind: "job-resync", match: [{ path: "$.app", rule: "exact" }] },
]

describe("rewrite and inverse", () => {
  for (const c of CASES) {
    it(`${c.name}: forward, then back to the original`, () => {
      const { forward, back } = roundTrip(c.cls, c.value)
      expect(forward).toEqual(c.forward)
      expect(back).toEqual(c.value)
    })
  }

  it("classes that act elsewhere or keep never change a value", () => {
    for (const cls of ACTING_ELSEWHERE) {
      expect(rewrite(cls, A, A, B)).toBe(A)
      expect(rewrite(cls, [A], A, B)).toEqual([A])
    }
  })

  it("reverse never touches the word where it is not an id position", () => {
    // A prompt that says "rename-beta costs" with no tool token stays as written.
    const prompt = `Check ${B} costs and the ${B} carrier.`
    expect(rewrite({ kind: "tool-tokens" }, prompt, B, A, { tools: TOOLS })).toBe(prompt)
    // A sibling string at an unlisted path stays.
    const cls: RenameClass = { kind: "jsonpath", paths: [{ path: "$.apps[*]", rule: "exact" }] }
    expect(rewrite(cls, { apps: ["mail"], note: B }, B, A)).toEqual({ apps: ["mail"], note: B })
  })

  it("prefix never rewrites inside a value or a longer id", () => {
    const cls: RenameClass = { kind: "prefix", seps: [":", "__"], bare: true }
    for (const v of [`x-${A}:read`, `${A}x:read`, `${A}-x`, `${A}_order_id`]) {
      expect(rewrite(cls, v, A, B)).toBe(v)
    }
  })

  it("classMatches is true before and false after the class's own rewrite", () => {
    for (const c of CASES) {
      const after = rewrite(c.cls, c.value, A, B, { tools: TOOLS })
      expect(classMatches(c.cls, after, A, { tools: TOOLS })).toBe(false)
      if (after !== c.value) expect(classMatches(c.cls, c.value, A, { tools: TOOLS })).toBe(true)
    }
    for (const cls of ACTING_ELSEWHERE) expect(classMatches(cls, A, A)).toBe(false)
  })

  it("a json column with clean listed paths but the id at an unlisted path does not match", () => {
    const cls = KERNEL_LOCATIONS["kernel.organizations.settings"]
    if (!cls) throw new Error("organizations.settings is classified")
    expect(classMatches(cls, { enabledApps: [B], carrier: A }, A)).toBe(false)
    expect(classMatches(cls, { enabledApps: [A] }, A)).toBe(true)
  })
})

describe("the discovery forms", () => {
  const re = formRegex(A)

  it("lists every form", () => {
    expect(matchForms(A)).toEqual([
      A,
      `${A}:`,
      `${A}__`,
      `${A}.`,
      `apps.${A}.`,
      "app_rename_alpha",
      `app-${A}`,
      `/${A}/`,
    ])
  })

  for (const hit of [
    `${A}:items:read`,
    `${A}__ping`,
    "app_rename_alpha",
    "idx_app_rename_alpha_items_org",
    `apps.${A}.title`,
    `/webhooks/org/${A}/push`,
    `"${A}"`,
    `bull:app-${A}:wait`,
    `${A}.com/path`,
  ]) {
    it(`matches ${hit}`, () => expect(re.test(hit)).toBe(true))
  }

  for (const miss of [
    `${A}_order_id`,
    "rename_alpha_order_id",
    `x.${A}.com`,
    `https://api.${A}.com`,
    `${A}-x`,
    `${A}x`,
    `x${A}`,
    `x-${A}`,
    "app_rename_alphax",
  ]) {
    it(`does not match ${miss}`, () => expect(re.test(miss)).toBe(false))
  }
})

describe("database objects", () => {
  it("classifies the app's own schema objects", () => {
    expect(kernelObjectClass("object:schema:app_rename_alpha", A)).toEqual({
      kind: "schema-rename",
    })
    expect(
      kernelObjectClass("object:index:app_rename_alpha.idx_app_rename_alpha_items_org", A),
    ).toEqual({
      kind: "index-recompute",
    })
    expect(
      kernelObjectClass("object:constraint:app_rename_alpha.uniq_app_rename_alpha_items_org", A),
    ).toEqual({ kind: "index-recompute" })
    expect(kernelObjectClass("object:sequence:app_rename_alpha.items_seq", A)).toEqual({
      kind: "schema-rename",
    })
    for (const key of [
      "object:policy:app_rename_alpha.items.p",
      "object:function:app_rename_alpha.touch_items",
      "object:trigger:app_rename_alpha.items.t",
      "object:comment:app_rename_alpha",
    ]) {
      expect(kernelObjectClass(key, A)).toEqual({ kind: "regenerated", by: "registration" })
    }
  })

  it("leaves anything naming the id outside its schema unclassified", () => {
    expect(kernelObjectClass("object:policy:kernel.t.p", A)).toBeNull()
    expect(kernelObjectClass("object:view:kernel.v", A)).toBeNull()
    expect(kernelObjectClass("object:function:kernel.f", A)).toBeNull()
    expect(kernelObjectClass("object:index:app_rename_alpha.items_odd_idx", A)).toBeNull()
  })
})

describe("locationClass", () => {
  const ids = { from: A, to: B }

  it("finds kernel columns, wildcard tables, jobs, queues and Redis families", () => {
    expect(locationClass("kernel.role_scope_grants.scope", ids)?.kind).toBe("prefix")
    expect(locationClass("kernel.apps_installed.granted_connections", ids)).toEqual({
      kind: "catalog-install",
    })
    expect(locationClass("job:kernel-cron:retry-webhook", ids)?.kind).toBe("job-data")
    expect(locationClass(`queue:app-${A}:delayed`, ids)).toEqual({ kind: "queue" })
    expect(locationClass(`queue:app-${A}`, ids)).toEqual({ kind: "queue" })
    expect(locationClass("redis:fanout", ids)).toEqual({ kind: "redis-flush" })
    expect(locationClass("redis:zz", ids)).toBeNull()
    // Idempotency guards and rate windows expire on their own: never flushed.
    for (const f of ["app_idem", "app_idem_idx", "applimit"]) {
      expect(locationClass(`redis:${f}`, ids)).toEqual({ kind: "redis-ttl" })
    }
    expect(locationClass("kernel.device_flow_requests.scopes", ids)?.kind).toBe("words")
    expect(locationClass("kernel.skills.forked_from", ids)).toEqual({
      kind: "prefix",
      seps: ["/"],
      lead: "app:",
    })
    expect(locationClass("kernel.tmp_x.extra_scopes", ids)).toBeNull()
  })

  it("keeps the renamed app's own columns as backend values unless overridden", () => {
    expect(locationClass("app_rename_alpha.items.carrier", ids)).toEqual({
      kind: "keep",
      why: "backend-value",
    })
    expect(locationClass("app_rename_beta.items.carrier", ids)?.kind).toBe("keep")
    expect(
      locationClass("app_rename_beta.items.app_ref", ids, {
        "app_rename_beta.items.app_ref": "exact",
      }),
    ).toEqual({ kind: "exact" })
    expect(locationClass("app_other.items.carrier", ids)).toBeNull()
  })

  it("keeps the search rebuild the rename itself requested: its payload is a free-text reason", () => {
    // The search step records `{ reason: "app rename <old> -> <new>" }` before
    // verify runs: verify must not count that request as a place still naming the id.
    expect(locationClass("job:kernel-bulk:search-reindex-full", ids)).toEqual({
      kind: "keep",
      why: "free-text",
    })
  })
})

describe("fan-out ticks (job-resync)", () => {
  const ids = { from: A, to: B }
  const cls = locationClass("job:kernel-cron:app-cron-fanout", ids)

  it("classifies a pending fan-out tick of any queue as drop-and-resync", () => {
    expect(cls?.kind).toBe("job-resync")
    expect(locationClass("job:kernel:app-cron-fanout", ids)?.kind).toBe("job-resync")
  })

  it("matches a tick of the app, or one whose runsFor names a connection of the app", () => {
    if (cls?.kind !== "job-resync") throw new Error("job-resync")
    const own = { app: A, job: "sync", runsFor: { connections: [`${A}:${A}`, `${A}:other`] } }
    const other = { app: "invoicing", job: "link", runsFor: { connections: [`${A}:${A}`] } }
    expect(resyncMatches(cls, own, A)).toBe(true)
    expect(resyncMatches(cls, other, A)).toBe(true)
    // Both directions: the same class finds the new id after a forward run.
    expect(resyncMatches(cls, { ...other, runsFor: { connections: [`${B}:${A}`] } }, B)).toBe(true)
    // Another app's connection named like the app, or a free mention: not the app's.
    expect(resyncMatches(cls, { app: "mail", runsFor: { connections: [`mail:${A}`] } }, A)).toBe(
      false,
    )
    expect(resyncMatches(cls, { app: "mail", job: "x", note: A }, A)).toBe(false)
  })

  it("never rewrites a value: the job is dropped and re-created, not edited", () => {
    if (!cls) throw new Error("classified")
    const data = { app: A, runsFor: { connections: [`${A}:x`] } }
    expect(rewrite(cls, data, A, B)).toBe(data)
  })
})

describe("the kernel files SELECT policy", () => {
  it("is rewritten at its app literals, not left to the boot's rebuild", () => {
    expect(kernelObjectClass("object:policy:kernel.files.files_select", A)).toEqual({
      kind: "files-policy-app",
    })
    expect(locationClass("object:policy:kernel.files.files_select", { from: A, to: B })).toEqual({
      kind: "files-policy-app",
    })
  })

  it("leaves another kernel policy or object naming the id unclassified", () => {
    expect(kernelObjectClass("object:policy:kernel.files.files_insert", A)).toBeNull()
    expect(kernelObjectClass("object:policy:kernel.other.files_select", A)).toBeNull()
    expect(kernelObjectClass("object:comment:kernel.files.files_select", A)).toBeNull()
  })
})

/** One parent branch as `pg_get_expr` deparses the built policy. */
function branch(schema: string, table: string, app: string, extra = ""): string {
  return (
    `(EXISTS ( SELECT 1 FROM ${schema}.${table} p WHERE ((p.id = CASE WHEN ` +
    `(files.entity_id ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'::text) ` +
    `THEN (files.entity_id)::uuid ELSE NULL::uuid END) AND (files.app = '${app}'::text) AND ` +
    `(files.entity_type = '${table}'::text) AND (files.org_id = p.org_id)${extra})))`
  )
}
const UPLOADER =
  "((files.app = 'kernel'::text) AND (files.entity_type = 'data_subject_export'::text) AND " +
  "(files.org_id = (NULLIF(( SELECT rls_ctx.org_id() AS org_id), ''::text))::uuid))"
const policy = (...branches: string[]) => `(${[...branches, UPLOADER].join(" OR ")})`

describe("rewriteFilesPolicyApp", () => {
  // After the schema moved (the real run): the branch already names the new schema.
  const moved = policy(
    branch("kernel", "threads", "kernel"),
    branch("app_rename_beta", "items", A),
    branch("app_rename_beta", "orders", A),
    branch("app_rename_alphabet", "items", `${A}bet`),
  )

  it("sets exactly the files.app literals of the id, every other branch as it was", () => {
    const out = rewriteFilesPolicyApp(moved, A, B)
    expect(out).toEqual({
      ok: true,
      literals: 2,
      expr: policy(
        branch("kernel", "threads", "kernel"),
        branch("app_rename_beta", "items", B),
        branch("app_rename_beta", "orders", B),
        branch("app_rename_alphabet", "items", `${A}bet`),
      ),
    })
  })

  it("is its own inverse: the reverse gives the policy back", () => {
    const out = rewriteFilesPolicyApp(moved, A, B)
    if (!out.ok) throw new Error(out.reason)
    // The reverse runs after the schema moved back.
    const back = rewriteFilesPolicyApp(
      out.expr.replaceAll("app_rename_beta.", "app_rename_alpha."),
      B,
      A,
    )
    expect(back).toEqual({
      ok: true,
      literals: 2,
      expr: moved.replaceAll("app_rename_beta.", "app_rename_alpha."),
    })
  })

  it("accepts the id's own schema qualifier only (a dry run reads the policy before the schema moves)", () => {
    const before = policy(branch("app_rename_alpha", "items", A))
    expect(rewriteFilesPolicyApp(before, A, B)).toEqual({
      ok: true,
      literals: 1,
      expr: policy(branch("app_rename_alpha", "items", B)),
    })
    expect(rewriteFilesPolicyApp(policy(branch("kernel", "threads", "kernel")), A, B)).toEqual({
      ok: true,
      literals: 0,
      expr: policy(branch("kernel", "threads", "kernel")),
    })
  })

  it("refuses a policy naming the id anywhere but its files.app literals", () => {
    const scoped = policy(
      branch("app_rename_beta", "items", A, ` AND kernel.has_scope('${A}:items:read'::text)`),
    )
    const typed = policy(branch("app_rename_beta", "items", "mail").replace("'items'", `'${A}'`))
    const table = policy(branch("kernel", `${A.replace(/-/g, "_")}_log`, "kernel"))
    const cast = moved.replace(`(files.app = '${A}'::text)`, `((files.app)::text = '${A}'::text)`)
    for (const expr of [scoped, typed, cast]) {
      const out = rewriteFilesPolicyApp(expr, A, B)
      expect(out.ok).toBe(false)
      if (!out.ok) expect(out.reason).toContain("outside its files.app literals")
    }
    // A table merely sharing a prefix with the id's schema form is not the id.
    expect(rewriteFilesPolicyApp(table, A, B).ok).toBe(true)
    // The schema of an app whose id extends this one's after a dash reads as the
    // id's schema form (`app_<id>_...`, the index-name form): refused, not guessed.
    const extended = policy(branch("app_rename_alpha_two", "items", `${A}-two`))
    expect(rewriteFilesPolicyApp(extended, A, B).ok).toBe(false)
  })

  it("reads the id only inside string literals and the schema forms, so an identifier spelled like it is no mention", () => {
    // The reverse's id may be a common word: a table or column spelled like it
    // is an identifier, not the app's id.
    const quotedTable = moved.replace("FROM kernel.threads p", `FROM "${A}" p`)
    expect(quotedTable).not.toBe(moved)
    const out = rewriteFilesPolicyApp(quotedTable, A, B)
    expect(out.ok).toBe(true)
    if (out.ok) expect(out.literals).toBe(2)
    // Any string literal naming the id, even inside other text, still refuses.
    const pattern = policy(
      branch("kernel", "threads", "kernel", ` AND (files.name ~~ '%${A}%'::text)`),
    )
    expect(rewriteFilesPolicyApp(pattern, A, B).ok).toBe(false)
  })

  it("refuses a policy that already names the target id's literal", () => {
    const both = policy(branch("app_rename_beta", "items", A), branch("app_x", "items", B))
    const out = rewriteFilesPolicyApp(both, A, B)
    expect(out).toEqual({ ok: false, reason: `files_policy: already names files.app = '${B}'` })
  })
})

describe("approval payload scopes (undecided only)", () => {
  const ids = { from: A, to: B }
  const pending = { row: { status: "pending" } }
  // A bundle step waiting on the step before it: undecided, runs once that one is approved.
  const deferred = { row: { status: "deferred" } }
  const decided = { row: { status: "approved" } }
  const params = {
    skillId: "s1",
    requiredScopes: [`${A}:items:read`, "kernel:threads:read", A],
    nested: { scopeCeiling: [`${A}:items:write`] },
    grantScopes: [`${A}:approve`],
    revokeScopes: [`${A}:items:write`],
    grant: [`${A}:items:read`],
    revoke: [`${A}:x:read`],
    scopes: [`${A}:items:read`],
    requiresScope: `${A}:items:write`,
    note: `${A}:items:read stays in free text`,
  }
  const moved = {
    skillId: "s1",
    requiredScopes: [`${B}:items:read`, "kernel:threads:read", B],
    nested: { scopeCeiling: [`${B}:items:write`] },
    grantScopes: [`${B}:approve`],
    revokeScopes: [`${B}:items:write`],
    grant: [`${B}:items:read`],
    revoke: [`${B}:x:read`],
    scopes: [`${B}:items:read`],
    requiresScope: `${B}:items:write`,
    note: `${A}:items:read stays in free text`,
  }

  for (const col of ["tool_params", "current_payload"]) {
    const cls = locationClass(`kernel.approval_requests.${col}`, ids)
    if (!cls) throw new Error(`${col} is classified`)

    it(`${col}: a pending approval's scope fields move, and move back`, () => {
      const forward = rewrite(cls, params, A, B, pending)
      expect(forward).toEqual(moved)
      expect(rewrite(inverse(cls), forward, B, A, pending)).toEqual(params)
      expect(classMatches(cls, params, A, pending)).toBe(true)
      expect(classMatches(cls, forward, A, pending)).toBe(false)
    })

    it(`${col}: a deferred approval's scope fields move, and move back; a leftover is a match`, () => {
      const forward = rewrite(cls, params, A, B, deferred)
      expect(forward).toEqual(moved)
      expect(rewrite(inverse(cls), forward, B, A, deferred)).toEqual(params)
      expect(classMatches(cls, params, A, deferred)).toBe(true)
      expect(classMatches(cls, forward, A, deferred)).toBe(false)
    })

    it(`${col}: a decided approval keeps its scopes (history); its tool keys still move`, () => {
      expect(rewrite(cls, params, A, B, decided)).toBe(params)
      expect(classMatches(cls, params, A, decided)).toBe(false)
      // With no row read, a row-limited path never applies.
      expect(rewrite(cls, params, A, B)).toBe(params)
      const withTool = { tool: `${A}:ping`, requiredScopes: [`${A}:items:read`] }
      expect(rewrite(cls, withTool, A, B, decided)).toEqual({
        tool: `${B}:ping`,
        requiredScopes: [`${A}:items:read`],
      })
      // Lifting the row filter is what tells a settled row's scopes from an unclassified residue.
      expect(classMatches(withoutRowFilters(cls), params, A)).toBe(true)
      expect(rowFilterColumns(cls)).toEqual(["status"])
    })
  }
})
