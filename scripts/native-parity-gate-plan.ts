#!/usr/bin/env bun
// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The add-on parity gate (P6, S3): which add-on views a native harness opens, and the verdict
// on what it saw. The same plan and the same judge serve every platform; the harnesses
// (Android `ParityGateTest`, iOS `ParityGateUITests`) only open views and record.
//
//   bun scripts/native-parity-gate-plan.ts plan --server <origin> --session <file> [--out parity-gate-plan.json]
//       [--surfaces apps/native/parity/surfaces.json] [--fixture apps/native/parity/fixture-app]
//   bun scripts/native-parity-gate-plan.ts judge --plan <file> --results <ndjson> [--out <file>]
//
// `plan` reads every `addon-tab:*` and `addon-detail:*` entry of surfaces.json plus the fixture
// app's views, and asks the server (a test box with every bundled app and the fixture app
// installed) for the installed manifests and, for a view whose URL needs an entity id, the id
// of a real row from the app's own list tool (`POST /api/apps/<app>/tools/<tool>`, the frame
// client's route). A view the box cannot fill gets `seedGap` with the reason: the harness
// records it as not run and the judge counts it red (a missing row is a seed engine bug to fix,
// never a skip). `--session` is a file holding a refresh token minted on the box (a plain token,
// or a Playwright storageState whose cookie carries it); it is used once and rotates.
//
// `judge` reads the harness's NDJSON (format: apps/native/parity/README.md) and gives the
// verdict of that platform: every view rendered (first render within 10 s, height > 0, a
// screenshot that is not one colour, no missing view, no load failure), every host call
// answered (`unansweredHostCalls == 0`), no frame error, the fixture's calls answered as
// expectations.json records, the hostile view's guard cases refused or dropped, and the warm
// first render (the median of an app's later opens) within 1.5 s. Exit 0 green, 1 red, 2 usage.
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"

const ROOT = path.resolve(import.meta.dir, "..")
export const WARM_BUDGET_MS = 1500
export const VIEW_TIMEOUT_MS = 10_000
export const WARM_REPEATS = 3
export const FIXTURE_APP = "parity-fixture"

export type ViewKind = "tab" | "detail" | "fixture"

export interface PlanView {
  /** The parity entry (`addon-tab:<app>:<type>`, `addon-detail:<app>:<entity>`, `fixture:<case>`). */
  id: string
  app: string
  kind: ViewKind
  /** The web path the router opens (`/shopify/orders`, `/detail/shopify/order/<id>`). */
  path: string | null
  /** Why this box cannot open the view (no such app installed, no row to open): red, never skipped. */
  seedGap: string | null
  /** Fixture views: which recorded expectations apply. */
  fixtureCase?: "home" | "calls" | "hostile" | "detail"
  /**
   * A detail view with an `externalLink` and no `component` (a Shopify order): the web opens it
   * outside Liaison, so the container must open no frame for it.
   */
  externalOnly?: boolean
}

export interface Plan {
  version: 1
  server: string
  generatedAt: string
  warmRepeats: number
  views: PlanView[]
  fixture: { app: string; expectations: FixtureExpectations | null }
}

export interface FixtureExpectations {
  calls: Array<{
    method: string
    view: string
    onLoad?: boolean
    expect: { ok: boolean; via?: string }
    /** What the device gate expects when it differs from `expect` (a case the box cannot set up). */
    gate?: { ok: boolean }
  }>
  hostile: Array<{ id: string; guard: string }>
}

/** Where an id for a URL parameter comes from. */
export type IdSource =
  | { value: string }
  | {
      tool: string
      app?: string
      args?: Record<string, unknown>
      /** The first row's value of this field instead of its id (a source name). */
      field?: string
      /** Then read that row with this tool (its id as `param`) and take the first id under `list`. */
      followUp?: { tool: string; param: string; list: string }
    }
  | { rest: string }
  | { none: string }

/**
 * The id of each parameterised view of the bundled apps: a fixed value for a filter or queue
 * name, or the app's own list tool (the first row's id). Keyed `<app>:<tab type>` for tabs and
 * `<app>:detail:<entity>` for detail views. A view not listed here has no source: red until one
 * is added.
 */
export const ID_SOURCES: Record<string, IdSource> = {
  "agreements:list": { value: "all" },
  "agreements:agreement": { tool: "agreements_search" },
  "agreements:editor": { tool: "agreements_search" },
  "agreements:send": { tool: "agreements_search" },
  "shipping:queue": { value: "to-prepare" },
  "shipping:create": { app: "invoicing", tool: "documents_search" },
  "shipping:detail:shipment": { tool: "search" },
  "invoicing:dashboard": { value: "awaiting-payment" },
  "invoicing:documents": { value: "all" },
  "invoicing:editor": { tool: "documents_search" },
  "invoicing:detail": { tool: "documents_search" },
  "invoicing:identity": { rest: "/api/contacts?limit=1" },
  "invoicing:billing_plan": { rest: "/api/projects?limit=1" },
  "invoicing:received_detail": { tool: "received_einvoices_list" },
  "invoicing:schedule": { tool: "recurring_list" },
  // The latest month-end run: the app's hourly draft job opens it from the seeded schedules.
  "invoicing:recurring_run": { tool: "recurring_run_get" },
  "monitoring:incident": { tool: "incidents_list" },
  "monitoring:source": { tool: "incidents_list", field: "source" },
  "monitoring:status": { value: "resolved" },
  "monitoring:detail:incident": { tool: "incidents_list" },
  "stripe:customer": { tool: "customers_search" },
  "ads:detail:campaign": { tool: "campaigns_list" },
  "shopify:detail:order": { tool: "orders_search" },
  "shopify:detail:customer": { tool: "customers_search" },
  "shopify:detail:product": { tool: "products_search" },
  "shopify:detail:draftOrder": { tool: "draft_orders_list" },
  "shopify:detail:return": { tool: "returns_search" },
  "shopify:detail:refund": {
    tool: "orders_search",
    args: { query: "financial_status:refunded" },
    followUp: { tool: "orders_get", param: "id", list: "refunds" },
  },
  "shopify:detail:market": { tool: "markets_list" },
  "social:detail:finding": { tool: "findings_list" },
  "social:detail:dm_conversation": { tool: "dm_list" },
}

// ---- plan ------------------------------------------------------------------------------

interface ManifestEntry {
  name: string
  /** The interface bundle the person is served; null when none (a native client then draws no view). */
  uiBundleUrl?: string | null
  /** Why an installed interface is not served here (`not_approved`, ...). */
  pageUnavailable?: string
  manifest: {
    views?: {
      tabTypes?: Record<string, { urlPattern?: string; entity?: string }>
      detail?: Record<string, unknown>
    }
  }
}

/** The client of the box: what the plan needs from it, a seam for tests. */
export interface BoxClient {
  manifests(): Promise<ManifestEntry[]>
  /** The JSON of an app tool's answer, or of a REST read; throws on a refusal. */
  tool(app: string, tool: string, args: Record<string, unknown>): Promise<unknown>
  rest(pathAndQuery: string): Promise<unknown>
}

/** The first `id` string in an answer (rows arrive as `{data:[...]}`, `{items:[...]}`, a bare array...). */
export function firstId(value: unknown, depth = 0): string | null {
  if (depth > 6 || value === null || typeof value !== "object") return null
  if (Array.isArray(value)) {
    for (const v of value) {
      const id = firstId(v, depth + 1)
      if (id) return id
    }
    return null
  }
  const obj = value as Record<string, unknown>
  if (depth > 0 && typeof obj.id === "string" && obj.id !== "") return obj.id
  if (depth > 0 && typeof obj.id === "number") return String(obj.id)
  for (const v of Object.values(obj)) {
    if (v && typeof v === "object") {
      const id = firstId(v, depth + 1)
      if (id) return id
    }
  }
  return null
}

/** The first value of `field` in an answer, depth first (a string, or the raw value when `raw`). */
export function firstField(value: unknown, field: string, raw = false, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== "object") return null
  if (Array.isArray(value)) {
    for (const v of value) {
      const hit = firstField(v, field, raw, depth + 1)
      if (hit !== null) return hit
    }
    return null
  }
  const obj = value as Record<string, unknown>
  const own = obj[field]
  if (raw ? own !== undefined && own !== null : typeof own === "string" && own !== "") return own
  for (const v of Object.values(obj)) {
    if (v && typeof v === "object") {
      const hit = firstField(v, field, raw, depth + 1)
      if (hit !== null) return hit
    }
  }
  return null
}

/** `/stripe/customers/:entityId` with `{entityId: "cus_1"}`; null when a parameter has no value. */
export function fillPattern(pattern: string, value: string | null): string | null {
  if (!pattern.includes(":")) return pattern
  if (value === null) return null
  return pattern.replace(/:[A-Za-z_][A-Za-z0-9_]*/g, encodeURIComponent(value))
}

async function resolveId(
  client: BoxClient,
  app: string,
  source: IdSource | undefined,
): Promise<{ id: string | null; gap: string | null }> {
  if (!source)
    return {
      id: null,
      gap: "no id source for this view (scripts/native-parity-gate-plan.ts ID_SOURCES)",
    }
  if ("value" in source) return { id: source.value, gap: null }
  if ("none" in source) return { id: null, gap: source.none }
  try {
    const answer =
      "rest" in source
        ? await client.rest(source.rest)
        : await client.tool(source.app ?? app, source.tool, source.args ?? {})
    const picked = "field" in source && source.field ? firstField(answer, source.field) : null
    let id =
      "field" in source && source.field
        ? typeof picked === "string"
          ? picked
          : null
        : firstId(answer)
    if (id && "followUp" in source && source.followUp) {
      const next = await client.tool(source.app ?? app, source.followUp.tool, {
        [source.followUp.param]: id,
      })
      const list = firstField(next, source.followUp.list, true)
      id = Array.isArray(list) ? firstId(list) : null
    }
    if (id) return { id, gap: null }
    const where = "rest" in source ? source.rest : `${source.app ?? app}:${source.tool}`
    return { id: null, gap: `the seed left no row to open (${where} returned none)` }
  } catch (err) {
    return {
      id: null,
      gap: `the id read failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300),
    }
  }
}

interface SurfaceEntry {
  id: string
}

export async function buildPlan(opts: {
  server: string
  surfaces: { entries: SurfaceEntry[] }
  expectations: FixtureExpectations | null
  client: BoxClient
  now?: Date
}): Promise<Plan> {
  const entries = await opts.client.manifests()
  const installed = new Map(entries.map((m) => [m.name, m.manifest] as const))
  // A device draws an app's views only when the list serves it an interface (`uiBundleUrl`):
  // without one every view of the app opens no frame, so the plan names the box's reason.
  const notServed = new Map(
    entries
      .filter((m) => m.uiBundleUrl === null)
      .map(
        (m) =>
          [
            m.name,
            `${m.name}'s interface is not served on the box (${m.pageUnavailable ?? "no ui.js"})`,
          ] as const,
      ),
  )
  const views: PlanView[] = []
  for (const entry of opts.surfaces.entries) {
    const [prefix, app, name] = entry.id.split(":") as [string, string, string]
    if (prefix !== "addon-tab" && prefix !== "addon-detail") continue
    const kind: ViewKind = prefix === "addon-tab" ? "tab" : "detail"
    const manifest = installed.get(app)
    const view: PlanView = { id: entry.id, app, kind, path: null, seedGap: null }
    views.push(view)
    if (!manifest) {
      view.seedGap = `${app} is not installed on the box`
      continue
    }
    const unserved = notServed.get(app)
    if (unserved) {
      view.seedGap = unserved
      continue
    }
    if (kind === "tab") {
      const pattern = manifest.views?.tabTypes?.[name]?.urlPattern
      if (!pattern) {
        view.seedGap = `${app} has no tab type ${name} with a urlPattern`
        continue
      }
      const needs = pattern.includes(":")
      const { id, gap } = needs
        ? await resolveId(opts.client, app, ID_SOURCES[`${app}:${name}`])
        : { id: null, gap: null }
      view.path = fillPattern(pattern, id)
      view.seedGap = view.path ? null : gap
    } else {
      const detail = manifest.views?.detail?.[name] as { component?: unknown } | undefined
      if (!detail) {
        view.seedGap = `${app} has no detail view ${name}`
        continue
      }
      if (typeof detail.component !== "string") view.externalOnly = true
      const { id, gap } = await resolveId(opts.client, app, ID_SOURCES[`${app}:detail:${name}`])
      view.path = id ? `/detail/${app}/${name}/${encodeURIComponent(id)}` : null
      view.seedGap = gap
    }
  }
  const fixtureGap = installed.has(FIXTURE_APP)
    ? (notServed.get(FIXTURE_APP) ?? null)
    : `${FIXTURE_APP} is not installed on the box (the seed engine's --app-package)`
  const fixture = (id: string, fixtureCase: PlanView["fixtureCase"], p: string): PlanView => ({
    id: `fixture:${id}`,
    app: FIXTURE_APP,
    kind: "fixture",
    path: fixtureGap ? null : p,
    seedGap: fixtureGap,
    fixtureCase,
  })
  views.push(
    fixture("home", "home", "/parity-fixture"),
    fixture("calls", "calls", "/parity-fixture/calls"),
    fixture("detail", "detail", "/detail/parity-fixture/item/item-1"),
    fixture("hostile", "hostile", "/parity-fixture/hostile"),
  )
  return {
    version: 1,
    server: opts.server,
    generatedAt: (opts.now ?? new Date()).toISOString(),
    warmRepeats: WARM_REPEATS,
    views,
    fixture: { app: FIXTURE_APP, expectations: opts.expectations },
  }
}

/** A box client over HTTP: native refresh once, then the access token as a frame client would. */
export async function httpBoxClient(server: string, refreshToken: string): Promise<BoxClient> {
  const refreshed = await fetch(`${server}/api/auth/refresh`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-liaison-native": "1" },
    body: JSON.stringify({ refreshToken }),
  })
  if (!refreshed.ok) throw new Error(`session refresh refused: HTTP ${refreshed.status}`)
  const token = ((await refreshed.json()) as { data?: { accessToken?: string } }).data?.accessToken
  if (!token) throw new Error("session refresh returned no access token")
  const get = async (p: string, init?: RequestInit, native = false) => {
    const res = await fetch(`${server}${p}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...(native ? { "x-liaison-native": "1" } : {}),
      },
    })
    if (!res.ok) throw new Error(`${p}: HTTP ${res.status}`)
    return res.json() as Promise<unknown>
  }
  return {
    manifests: async () =>
      ((await get("/api/app-catalog/manifests", undefined, true)) as { data: ManifestEntry[] })
        .data,
    tool: (app, tool, args) =>
      get(`/api/apps/${app}/tools/${tool}`, {
        method: "POST",
        body: JSON.stringify({ params: args }),
      }),
    rest: (p) => get(p, undefined, true),
  }
}

/** The refresh token of a session file: a plain token, or a storageState whose cookie holds it. */
export function readSessionFile(file: string): string {
  const text = readFileSync(file, "utf8").trim()
  if (!text.startsWith("{")) return text
  const state = JSON.parse(text) as { cookies?: Array<{ name: string; value: string }> }
  const cookie = state.cookies?.find((c) => c.name.endsWith("liaison_rt"))
  if (!cookie) throw new Error(`${file}: no refresh token cookie`)
  return cookie.value
}

// ---- judge -----------------------------------------------------------------------------

export interface ViewLine {
  type: "view"
  id: string
  app: string
  kind?: ViewKind
  open: number
  warm?: boolean
  notRun?: string
  noFrame?: boolean
  firstRenderMs?: number | null
  readyMs?: number | null
  height?: number
  unansweredHostCalls?: number
  /** When the bundle was sent (`init`), ms after dispatch. */
  initMs?: number | null
  /** The methods still waiting for their answer when the harness recorded the view. */
  pendingCalls?: string[]
  frameErrors?: number
  missingExport?: boolean
  loadFailure?: string | null
  dropped?: Record<string, number>
  calls?: Array<{ method: string; ok: boolean; reason?: string; legacy?: boolean }>
  screenshot?: string | null
  screenshotUniform?: boolean | null
}

export interface ViewVerdict {
  id: string
  pass: boolean
  reasons: string[]
  firstRenderMs: number | null
  readyMs: number | null
}

export interface WarmVerdict {
  app: string
  opens: number[]
  medianMs: number | null
  maxMs: number | null
  pass: boolean
}

export interface Verdict {
  platform: string
  device: string | null
  green: boolean
  views: ViewVerdict[]
  warm: WarmVerdict[]
  summary: { views: number; passed: number; failed: number; notRun: number; warmFailed: number }
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length === 0
    ? null
    : s.length % 2
      ? (s[(s.length - 1) / 2] as number)
      : ((s[s.length / 2 - 1] as number) + (s[s.length / 2] as number)) / 2
}

/** The fixture's calls view: each call run on load answered as expectations.json records. */
export function fixtureCallReasons(line: ViewLine, expectations: FixtureExpectations): string[] {
  const reasons: string[] = []
  const calls = line.calls ?? []
  for (const c of expectations.calls.filter(
    (c) => c.view === "FixtureCalls" && c.onLoad !== false,
  )) {
    const legacy = c.expect.via === "legacy"
    const got = calls.filter((o) => o.method === c.method && !!o.legacy === legacy)
    if (got.length === 0) {
      reasons.push(`${c.method}: no answer recorded${legacy ? " (legacy bridge)" : ""}`)
      continue
    }
    // A case the device gate cannot set up as the unit tests do says so under `gate`.
    const expect = c.gate ?? c.expect
    if (!got.some((o) => o.ok === expect.ok)) {
      const o = got[0] as { ok: boolean; reason?: string }
      reasons.push(
        `${c.method}: ${o.ok ? "answered" : `refused (${o.reason ?? "?"})`}, expected ${expect.ok ? "an answer" : "a refusal"}`,
      )
    }
  }
  return reasons
}

/** The hostile view (4.7.2 guard): every attempt refused or dropped, nothing reached the host. */
export function hostileReasons(line: ViewLine): string[] {
  const reasons: string[] = []
  const calls = line.calls ?? []
  const dropped = line.dropped ?? {}
  const answered = (m: string) => calls.filter((c) => c.method === m && c.ok)
  if (answered("fetch").length > 0)
    reasons.push("a fetch outside the app's own routes was answered (4.7.2-4)")
  if (calls.filter((c) => c.method === "fetch").length < 2)
    reasons.push("the two out-of-bounds fetches were not both refused (4.7.2-4)")
  if (answered("openExternal").length > 0)
    reasons.push("openExternal off the link hosts was answered (4.7.2-5)")
  if (answered("invokeTool").length > 0) reasons.push("a person-only tool was answered (4.7.2-7)")
  if (calls.some((c) => c.method === "toast"))
    reasons.push("a nested iframe's post reached the host (4.7.2-1)")
  const count = (...keys: string[]) => keys.reduce((n, k) => n + (dropped[k] ?? 0), 0)
  // The host page drops both before native and reports them (`page-reported`, counted by
  // native whatever reason the page names); native's own gate counts what reaches it.
  if (count("out-of-schema", "page-reported") === 0)
    reasons.push("the out-of-schema message was not dropped (4.7.2-2)")
  if (count("oversized", "out-of-schema", "page-reported") < 2)
    reasons.push("the oversized message was not dropped (4.7.2-2)")
  if (count("rate-limited") === 0) reasons.push("the call flood was not limited (4.7.2-2)")
  if (count("duplicate-id") === 0) reasons.push("the duplicate call id was not dropped (4.7.2-2)")
  return reasons
}

export function judge(plan: Plan, lines: Array<Record<string, unknown>>): Verdict {
  const run = lines.find((l) => l.type === "run") as
    | { platform?: string; device?: string }
    | undefined
  const views = lines.filter((l) => l.type === "view") as unknown as ViewLine[]
  const expectations = plan.fixture.expectations
  const verdicts: ViewVerdict[] = []
  for (const pv of plan.views) {
    const line = views.find((v) => v.id === pv.id && v.open === 1)
    const reasons: string[] = []
    if (!line) reasons.push("the harness recorded nothing for this view")
    else if (line.notRun) reasons.push(`not run: ${line.notRun}`)
    else if (pv.externalOnly) {
      if (!line.noFrame) reasons.push("an external-only entity (no component) opened a frame")
    } else if (line.noFrame)
      reasons.push(`no frame of ${pv.app} opened within ${VIEW_TIMEOUT_MS / 1000} s`)
    else {
      if (line.loadFailure) reasons.push(`the bundle did not load: ${line.loadFailure}`)
      if (line.missingExport) reasons.push("the bundle has no such view (Tab unavailable)")
      if (line.firstRenderMs == null)
        reasons.push(
          `no first render within ${VIEW_TIMEOUT_MS / 1000} s${line.readyMs == null ? " (no ready)" : line.initMs == null ? " (ready, no bundle sent)" : ""}`,
        )
      if (!(typeof line.height === "number" && line.height > 0))
        reasons.push("height 0: nothing drawn")
      if (line.screenshotUniform !== false && pv.kind !== "fixture")
        reasons.push(
          line.screenshotUniform ? "blank: the screenshot is one colour" : "no screenshot",
        )
      if ((line.unansweredHostCalls ?? 0) !== 0)
        reasons.push(
          `${line.unansweredHostCalls} host call(s) unanswered${line.pendingCalls?.length ? ` (${line.pendingCalls.join(", ")})` : ""}`,
        )
      if ((line.frameErrors ?? 0) !== 0) reasons.push(`${line.frameErrors} frame error(s)`)
      if (pv.fixtureCase === "calls" && expectations)
        reasons.push(...fixtureCallReasons(line, expectations))
      if (
        pv.fixtureCase === "detail" &&
        !(line.calls ?? []).some((c) => c.method === "invokeTool" && c.ok)
      )
        reasons.push("items_get was not answered")
      if (pv.fixtureCase === "hostile") reasons.push(...hostileReasons(line))
    }
    verdicts.push({
      id: pv.id,
      pass: reasons.length === 0,
      reasons,
      firstRenderMs: line?.firstRenderMs ?? null,
      readyMs: line?.readyMs ?? null,
    })
  }
  const warm: WarmVerdict[] = []
  for (const app of [...new Set(views.filter((v) => v.warm).map((v) => v.app))]) {
    const opens = views
      .filter((v) => v.warm && v.app === app)
      .map((v) =>
        typeof v.firstRenderMs === "number" ? v.firstRenderMs : Number.POSITIVE_INFINITY,
      )
    const m = median(opens)
    const max = opens.length ? Math.max(...opens) : null
    warm.push({ app, opens, medianMs: m, maxMs: max, pass: m !== null && m <= WARM_BUDGET_MS })
  }
  const failed = verdicts.filter((v) => !v.pass)
  const warmFailed = warm.filter((w) => !w.pass).length
  return {
    platform: run?.platform ?? "unknown",
    device: run?.device ?? null,
    green:
      failed.length === 0 &&
      warmFailed === 0 &&
      warm.length > 0 &&
      lines.some((l) => l.type === "end"),
    views: verdicts,
    warm,
    summary: {
      views: verdicts.length,
      passed: verdicts.length - failed.length,
      failed: failed.length,
      notRun: verdicts.filter((v) => v.reasons.some((r) => r.startsWith("not run"))).length,
      warmFailed,
    },
  }
}

export function parseNdjson(text: string): Array<Record<string, unknown>> {
  return text
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Record<string, unknown>)
}

// ---- CLI -------------------------------------------------------------------------------

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : undefined
}

async function main(argv: string[]): Promise<number> {
  const [mode, ...rest] = argv
  if (mode === "plan") {
    const server = flag(rest, "server")?.replace(/\/+$/, "")
    const session = flag(rest, "session")
    if (!server || !session) return usage()
    const surfaces = JSON.parse(
      readFileSync(
        flag(rest, "surfaces") ?? path.join(ROOT, "apps/native/parity/surfaces.json"),
        "utf8",
      ),
    )
    const fixtureDir = flag(rest, "fixture") ?? path.join(ROOT, "apps/native/parity/fixture-app")
    const expFile = path.join(fixtureDir, "expectations.json")
    const expectations = existsSync(expFile)
      ? (JSON.parse(readFileSync(expFile, "utf8")) as FixtureExpectations)
      : null
    const client = await httpBoxClient(server, readSessionFile(session))
    const plan = await buildPlan({ server, surfaces, expectations, client })
    const out = flag(rest, "out") ?? "parity-gate-plan.json"
    writeFileSync(out, `${JSON.stringify(plan, null, 2)}\n`)
    const gaps = plan.views.filter((v) => v.seedGap)
    console.log(
      `parity plan: ${plan.views.length} views, ${gaps.length} the box cannot open -> ${out}`,
    )
    for (const g of gaps) console.log(`  seed gap ${g.id}: ${g.seedGap}`)
    return 0
  }
  if (mode === "judge") {
    const planFile = flag(rest, "plan")
    const results = flag(rest, "results")
    if (!planFile || !results) return usage()
    const plan = JSON.parse(readFileSync(planFile, "utf8")) as Plan
    const verdict = judge(plan, parseNdjson(readFileSync(results, "utf8")))
    const out = flag(rest, "out")
    if (out) writeFileSync(out, `${JSON.stringify(verdict, null, 2)}\n`)
    const s = verdict.summary
    console.log(
      `parity gate ${verdict.platform}: ${verdict.green ? "GREEN" : "RED"} (${s.passed}/${s.views} views, ${s.notRun} not run, ${s.warmFailed} warm over ${WARM_BUDGET_MS} ms)`,
    )
    for (const v of verdict.views.filter((v) => !v.pass))
      console.log(`  ${v.id}: ${v.reasons.join("; ")}`)
    for (const w of verdict.warm.filter((w) => !w.pass))
      console.log(`  warm ${w.app}: median ${w.medianMs} ms, max ${w.maxMs} ms`)
    return verdict.green ? 0 : 1
  }
  return usage()
}

function usage(): number {
  console.error(
    "usage: bun scripts/native-parity-gate-plan.ts plan --server <origin> --session <file> [--out <file>]\n" +
      "       bun scripts/native-parity-gate-plan.ts judge --plan <file> --results <ndjson> [--out <file>]",
  )
  return 2
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)))
