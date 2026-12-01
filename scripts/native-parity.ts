#!/usr/bin/env bun
// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `bun run native:parity:check` [--strict]
//
// THE NATIVE PARITY MANIFEST GUARD. `apps/native/parity/surfaces.json` maps
// every surface the web shell offers to its iOS and Android implementation, or
// to a reasoned exclusion. This guard enumerates the web registries and fails
// on any entry the manifest does not list, so a new screen, settings page,
// add-on view or host call cannot ship on the web alone without being seen.
//
// The registries are built in code (`registerApp` calls with lazy Solid
// imports), so they are read by a TypeScript AST parse, never by importing the
// web code:
//   - kernel and agent tab types and settings sections: `registerApp({...})`
//     in apps/web/src/framework/bootstrap.ts and modules/agent/agent-app.ts
//   - pre-auth routes: `<Route path>` in apps/web/src/App.tsx
//   - in-tree apps (apps/api/src/apps/*) and bundled add-on apps
//     (bundled-apps/*): `views.tabTypes`, `views.detail`, `settings.sections`
//     of each app.manifest.json; for an add-on also its slot panels and tabs
//     (`slots.<slot>.<list>[].id`, `slots.<host>.<slot>.<list>[].id`), its
//     contributions (`contributions.<slot>.component`), as `addon-slot:*`, and
//     its custom settings blocks (`addon-settings-custom:<app>:<component>`)
//   - host calls: `FRAME_METHODS`, the `FrameToHost` / `HostToFrame` unions
//     (apps/web/src/app-frame/protocol.ts), the `answerFrameCall` switch
//     (apps/web/src/framework/isolated-app.tsx) and the legacy JSON bridge
//     (packages/app-ui/src/ctx-iframe.ts)
//   - native API routes: apps/native/contract/routes.json, when it exists
//
// Checks: every discovered entry is listed; no listed entry is stale (except
// hand-listed `cross-cutting` items no registry holds); entries are well
// formed; no host call maps to camera, location, contacts, biometrics or push
// (App Review 4.7.2). `--strict` also fails on any entry not implemented on
// both platforms unless it carries `excluded: {reason, decision}`.
//
// `--write` appends unlisted entries (planned, phase "triage") and refreshes
// the `source` of listed ones; it never removes or re-phases an entry.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import ts from "typescript"

export const MANIFEST_PATH = "apps/native/parity/surfaces.json"

const TAB_REGISTRY_FILES = [
  "apps/web/src/framework/bootstrap.ts",
  "apps/web/src/modules/agent/agent-app.ts",
]
const ROUTES_FILE = "apps/web/src/App.tsx"
const PROTOCOL_FILE = "apps/web/src/app-frame/protocol.ts"
const HOST_SWITCH_FILE = "apps/web/src/framework/isolated-app.tsx"
const LEGACY_BRIDGE_FILE = "packages/app-ui/src/ctx-iframe.ts"
const IN_TREE_APPS_DIR = "apps/api/src/apps"
const BUNDLED_APPS_DIR = "bundled-apps"
const CONTRACT_ROUTES_FILE = "apps/native/contract/routes.json"

export const KINDS = [
  "route",
  "tab-type",
  "settings-section",
  "app-tab-type",
  "app-detail-view",
  "app-settings-section",
  "addon-tab-type",
  "addon-detail-view",
  "addon-settings-section",
  "addon-slot",
  "addon-settings-custom",
  "host-call",
  "api-route",
  // Hand-listed: UI no registry holds (dialogs, cards, gates). Never stale.
  "cross-cutting",
] as const
export type Kind = (typeof KINDS)[number]

export const PHASES = ["P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8", "triage"] as const
export const STATUSES = ["planned", "stubbed", "implemented"] as const

/** Native capabilities a host call may never reach (App Review 4.7.2). */
export const BANNED_HOST_CALL_CAPABILITIES = [
  "camera",
  "location",
  "contacts",
  "biometrics",
  "push",
] as const

export interface Exclusion {
  reason: string
  decision: string
}

export interface PlatformStatus {
  status: string
  symbol?: string
  testId?: string
  /** Native capabilities the implementation uses (checked for host calls). */
  capabilities?: string[]
  /** A platform-only exclusion (for example the iOS catalogue, D2). */
  excluded?: Exclusion
}

export interface ParityEntry {
  id: string
  kind: string
  source: string
  phase: string
  ios: PlatformStatus
  android: PlatformStatus
  excluded?: Exclusion
  charter?: { mustShow: string[]; mustNever: string[]; findings: string[] }
  note?: string
}

export interface ParityManifest {
  version: 1
  entries: ParityEntry[]
}

export interface Discovered {
  id: string
  kind: Kind
  source: string
}

// ---------------------------------------------------------------------------
// Discovery

function readRequired(root: string, rel: string): string {
  const path = join(root, rel)
  if (!existsSync(path)) {
    throw new Error(
      `native-parity: registry file ${rel} is missing; update scripts/native-parity.ts`,
    )
  }
  return readFileSync(path, "utf8")
}

function parseTs(root: string, rel: string): ts.SourceFile {
  const kind = rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  return ts.createSourceFile(rel, readRequired(root, rel), ts.ScriptTarget.Latest, true, kind)
}

function at(sf: ts.SourceFile, node: ts.Node): string {
  return `${sf.fileName}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`
}

function walk(node: ts.Node, visit: (n: ts.Node) => void): void {
  visit(node)
  node.forEachChild((child) => walk(child, visit))
}

function propName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name))
    return name.text
  return null
}

function prop(obj: ts.ObjectLiteralExpression, key: string): ts.Expression | null {
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && propName(p.name) === key) return p.initializer
  }
  return null
}

function stringValue(expr: ts.Expression | null): string | null {
  if (expr && (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)))
    return expr.text
  return null
}

function nonEmpty(found: Discovered[], what: string): Discovered[] {
  if (found.length === 0) {
    throw new Error(
      `native-parity: found no ${what}; the registry moved or changed shape, update scripts/native-parity.ts`,
    )
  }
  return found
}

/**
 * The object elements of a settings array, including those behind a
 * conditional spread (`...(hidden() ? [] : [{ id: "plan" }])`): a section the
 * web hides on some client is still a surface to list.
 */
function sectionElements(arr: ts.ArrayLiteralExpression): ts.ObjectLiteralExpression[] {
  const out: ts.ObjectLiteralExpression[] = []
  const collect = (expr: ts.Expression): void => {
    let e = expr
    while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) e = e.expression
    if (ts.isObjectLiteralExpression(e)) out.push(e)
    else if (ts.isArrayLiteralExpression(e)) for (const el of e.elements) collect(el)
    else if (ts.isSpreadElement(e)) collect(e.expression)
    else if (ts.isConditionalExpression(e)) {
      collect(e.whenTrue)
      collect(e.whenFalse)
    }
  }
  collect(arr)
  return out
}

/** Tab types and settings sections of every `registerApp({...})` call. */
function discoverRegisterApp(root: string, rel: string): Discovered[] {
  const sf = parseTs(root, rel)
  const out: Discovered[] = []
  walk(sf, (n) => {
    if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) return
    if (n.expression.text !== "registerApp") return
    const def = n.arguments[0]
    if (!def || !ts.isObjectLiteralExpression(def)) return
    const app = stringValue(prop(def, "name"))
    if (!app) return
    const tabs = prop(def, "tabTypes")
    if (tabs && ts.isObjectLiteralExpression(tabs)) {
      for (const p of tabs.properties) {
        const name = p.name && propName(p.name as ts.PropertyName)
        if (name) out.push({ id: `tab:${app}:${name}`, kind: "tab-type", source: at(sf, p) })
      }
    }
    const settings = prop(def, "settings")
    if (settings && ts.isArrayLiteralExpression(settings)) {
      for (const el of sectionElements(settings)) {
        const id = stringValue(prop(el, "id"))
        if (id)
          out.push({ id: `settings:${app}:${id}`, kind: "settings-section", source: at(sf, el) })
      }
    }
  })
  return nonEmpty(out, `registerApp tab types in ${rel}`)
}

/** `<Route path="...">` elements. */
function discoverRoutes(root: string): Discovered[] {
  const sf = parseTs(root, ROUTES_FILE)
  const out: Discovered[] = []
  walk(sf, (n) => {
    if (!ts.isJsxSelfClosingElement(n) && !ts.isJsxOpeningElement(n)) return
    if (n.tagName.getText(sf) !== "Route") return
    for (const attr of n.attributes.properties) {
      if (!ts.isJsxAttribute(attr) || attr.name.getText(sf) !== "path") continue
      const init = attr.initializer
      // path={X}, an array or a template would be a route this reader cannot
      // list: fail rather than skip it (fail-safe, like nonEmpty).
      if (!init || !ts.isStringLiteral(init)) {
        throw new Error(
          `native-parity: ${at(sf, n)}: <Route path> is not a string literal; the parity reader lists literal paths only`,
        )
      }
      out.push({ id: `route:${init.text}`, kind: "route", source: at(sf, n) })
    }
  })
  return nonEmpty(out, `<Route path> in ${ROUTES_FILE}`)
}

function unionKinds(sf: ts.SourceFile, typeName: string): { kind: string; node: ts.Node }[] {
  const out: { kind: string; node: ts.Node }[] = []
  walk(sf, (n) => {
    if (!ts.isTypeAliasDeclaration(n) || n.name.text !== typeName) return
    const members = ts.isUnionTypeNode(n.type) ? n.type.types : [n.type]
    for (const m of members) {
      if (!ts.isTypeLiteralNode(m)) continue
      for (const p of m.members) {
        if (!ts.isPropertySignature(p) || propName(p.name) !== "kind" || !p.type) continue
        if (ts.isLiteralTypeNode(p.type) && ts.isStringLiteral(p.type.literal)) {
          out.push({ kind: p.type.literal.text, node: m })
        }
      }
    }
  })
  return out
}

/** Every message an app frame and its host exchange. */
function discoverHostCalls(root: string): Discovered[] {
  const out: Discovered[] = []
  const protocol = parseTs(root, PROTOCOL_FILE)
  const methods: Discovered[] = []
  walk(protocol, (n) => {
    if (!ts.isVariableDeclaration(n) || !ts.isIdentifier(n.name) || n.name.text !== "FRAME_METHODS")
      return
    let init = n.initializer
    while (init && (ts.isAsExpression(init) || ts.isSatisfiesExpression(init)))
      init = init.expression
    if (!init || !ts.isArrayLiteralExpression(init)) return
    for (const el of init.elements) {
      const m = stringValue(el as ts.Expression)
      if (m) methods.push({ id: `host:call:${m}`, kind: "host-call", source: at(protocol, el) })
    }
  })
  out.push(...nonEmpty(methods, `FRAME_METHODS in ${PROTOCOL_FILE}`))

  // Frame -> page control messages (`call` is the RPC envelope listed above),
  // then page -> frame messages.
  for (const [typeName, idPart, skip] of [
    ["FrameToHost", "frame", "call"],
    ["HostToFrame", "page", null],
  ] as const) {
    const kinds = unionKinds(protocol, typeName).filter((k) => k.kind !== skip)
    out.push(
      ...nonEmpty(
        kinds.map((k) => ({
          id: `host:${idPart}:${k.kind}`,
          kind: "host-call" as const,
          source: at(protocol, k.node),
        })),
        `${typeName} kinds in ${PROTOCOL_FILE}`,
      ),
    )
  }

  // The host's answer switch: a case FRAME_METHODS lacks is still a host call.
  const host = parseTs(root, HOST_SWITCH_FILE)
  const cases: Discovered[] = []
  walk(host, (n) => {
    if (!ts.isFunctionDeclaration(n) || n.name?.text !== "answerFrameCall") return
    walk(n, (c) => {
      if (!ts.isCaseClause(c)) return
      const m = stringValue(c.expression)
      if (m) cases.push({ id: `host:call:${m}`, kind: "host-call", source: at(host, c) })
    })
  })
  out.push(...nonEmpty(cases, `answerFrameCall cases in ${HOST_SWITCH_FILE}`))

  // The legacy `@liaison/app-ui` JSON bridge: `send("<type>", payload)`.
  const legacy = parseTs(root, LEGACY_BRIDGE_FILE)
  const sends: Discovered[] = []
  walk(legacy, (n) => {
    if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression) || n.expression.text !== "send")
      return
    const t = stringValue(n.arguments[0] ?? null)
    if (t) sends.push({ id: `host:legacy:${t}`, kind: "host-call", source: at(legacy, n) })
  })
  out.push(...nonEmpty(sends, `send("<type>") calls in ${LEGACY_BRIDGE_FILE}`))
  return out
}

function parseJson(root: string, rel: string): ts.JsonSourceFile {
  return ts.parseJsonText(rel, readRequired(root, rel))
}

function jsonObject(sf: ts.JsonSourceFile): ts.ObjectLiteralExpression | null {
  const expr = sf.statements[0]?.expression
  return expr && ts.isObjectLiteralExpression(expr) ? expr : null
}

/** Tab types, detail views and settings sections of each app manifest under `dir`. */
function discoverManifests(root: string, dir: string, addon: boolean): Discovered[] {
  const out: Discovered[] = []
  const abs = join(root, dir)
  if (!existsSync(abs))
    throw new Error(`native-parity: ${dir} is missing; update scripts/native-parity.ts`)
  const prefix = addon ? "addon" : "app"
  for (const name of readdirSync(abs).sort()) {
    const rel = `${dir}/${name}/app.manifest.json`
    if (!existsSync(join(root, rel))) continue
    const sf = parseJson(root, rel)
    const obj = jsonObject(sf)
    if (!obj) throw new Error(`native-parity: ${rel} is not a JSON object`)
    const app = stringValue(prop(obj, "name")) ?? name
    const views = prop(obj, "views")
    if (views && ts.isObjectLiteralExpression(views)) {
      for (const [key, idPart, kind] of [
        ["tabTypes", "tab", `${prefix}-tab-type`],
        ["detail", "detail", `${prefix}-detail-view`],
      ] as const) {
        const group = prop(views, key)
        if (!group || !ts.isObjectLiteralExpression(group)) continue
        for (const p of group.properties) {
          const k = p.name && propName(p.name as ts.PropertyName)
          if (k) out.push({ id: `${prefix}-${idPart}:${app}:${k}`, kind, source: at(sf, p) })
        }
      }
    }
    const settings = prop(obj, "settings")
    const sections =
      settings && ts.isObjectLiteralExpression(settings) ? prop(settings, "sections") : null
    if (sections && ts.isArrayLiteralExpression(sections)) {
      for (const el of sections.elements) {
        if (!ts.isObjectLiteralExpression(el)) continue
        const id = stringValue(prop(el, "id"))
        if (id) {
          out.push({
            id: `${prefix}-settings:${app}:${id}`,
            kind: `${prefix}-settings-section`,
            source: at(sf, el),
          })
        }
      }
    }
  }
  return nonEmpty(out, `app manifest views under ${dir}`)
}

/** The arrays of an object literal's properties (a slot's `panels`, `tabs`...). */
function listProps(obj: ts.ObjectLiteralExpression): ts.ArrayLiteralExpression[] {
  const out: ts.ArrayLiteralExpression[] = []
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && ts.isArrayLiteralExpression(p.initializer)) {
      out.push(p.initializer)
    }
  }
  return out
}

/**
 * An add-on's slot panels and tabs, its contributions and its custom settings blocks
 * (D29): every frame an add-on draws inside another screen or a settings section.
 */
function discoverAddonEmbeds(root: string, dir: string): Discovered[] {
  const out: Discovered[] = []
  const abs = join(root, dir)
  for (const name of readdirSync(abs).sort()) {
    const rel = `${dir}/${name}/app.manifest.json`
    if (!existsSync(join(root, rel))) continue
    const sf = parseJson(root, rel)
    const obj = jsonObject(sf)
    if (!obj) continue
    const app = stringValue(prop(obj, "name")) ?? name
    const items = (slot: string, value: ts.ObjectLiteralExpression) => {
      for (const list of listProps(value)) {
        for (const el of list.elements) {
          if (!ts.isObjectLiteralExpression(el)) continue
          const id = stringValue(prop(el, "id"))
          if (id)
            out.push({
              id: `addon-slot:${app}:${slot}:${id}`,
              kind: "addon-slot",
              source: at(sf, el),
            })
        }
      }
    }
    const slots = prop(obj, "slots")
    if (slots && ts.isObjectLiteralExpression(slots)) {
      for (const p of slots.properties) {
        const key = p.name && propName(p.name as ts.PropertyName)
        if (!key || !ts.isPropertyAssignment(p) || !ts.isObjectLiteralExpression(p.initializer)) {
          continue
        }
        items(key, p.initializer)
        // `slots.<host>.<slot>.<list>`: a slot inside another app's screen.
        for (const inner of p.initializer.properties) {
          const sub = inner.name && propName(inner.name as ts.PropertyName)
          if (
            sub &&
            ts.isPropertyAssignment(inner) &&
            ts.isObjectLiteralExpression(inner.initializer)
          ) {
            items(`${key}.${sub}`, inner.initializer)
          }
        }
      }
    }
    const contributions = prop(obj, "contributions")
    if (contributions && ts.isObjectLiteralExpression(contributions)) {
      for (const p of contributions.properties) {
        const slot = p.name && propName(p.name as ts.PropertyName)
        if (!slot || !ts.isPropertyAssignment(p) || !ts.isObjectLiteralExpression(p.initializer)) {
          continue
        }
        const component = stringValue(prop(p.initializer, "component"))
        if (component) {
          out.push({
            id: `addon-slot:${app}:${slot}:${component}`,
            kind: "addon-slot",
            source: at(sf, p),
          })
        }
      }
    }
    const settings = prop(obj, "settings")
    const sections =
      settings && ts.isObjectLiteralExpression(settings) ? prop(settings, "sections") : null
    if (sections && ts.isArrayLiteralExpression(sections)) {
      for (const section of sections.elements) {
        if (!ts.isObjectLiteralExpression(section)) continue
        const blocks = prop(section, "blocks")
        if (!blocks || !ts.isArrayLiteralExpression(blocks)) continue
        for (const b of blocks.elements) {
          if (!ts.isObjectLiteralExpression(b) || stringValue(prop(b, "block")) !== "custom")
            continue
          const component = stringValue(prop(b, "component"))
          if (component) {
            out.push({
              id: `addon-settings-custom:${app}:${component}`,
              kind: "addon-settings-custom",
              source: at(sf, b),
            })
          }
        }
      }
    }
  }
  return nonEmpty(out, `add-on slots and custom settings blocks under ${dir}`)
}

/** The native API routes (T0.3's list), tolerated absent until it lands. */
function discoverContractRoutes(root: string): Discovered[] {
  if (!existsSync(join(root, CONTRACT_ROUTES_FILE))) return []
  const sf = parseJson(root, CONTRACT_ROUTES_FILE)
  const top = sf.statements[0]?.expression
  let list: ts.Expression | null = null
  if (top && ts.isArrayLiteralExpression(top)) list = top
  else if (top && ts.isObjectLiteralExpression(top)) list = prop(top, "routes")
  if (!list || !ts.isArrayLiteralExpression(list)) {
    throw new Error(
      `native-parity: ${CONTRACT_ROUTES_FILE} is neither an array nor {routes: [...]}`,
    )
  }
  const out: Discovered[] = []
  for (const el of list.elements) {
    if (!ts.isObjectLiteralExpression(el)) continue
    const method = stringValue(prop(el, "method"))
    const path = stringValue(prop(el, "path"))
    if (!method || !path) {
      throw new Error(`native-parity: ${at(sf, el)} needs string "method" and "path"`)
    }
    out.push({ id: `api:${method.toUpperCase()} ${path}`, kind: "api-route", source: at(sf, el) })
  }
  return out
}

/** Every registry entry of the web code under `root`, first source wins on a repeat id. */
export function discover(root: string): Discovered[] {
  const all = [
    ...TAB_REGISTRY_FILES.flatMap((f) => discoverRegisterApp(root, f)),
    ...discoverRoutes(root),
    ...discoverManifests(root, IN_TREE_APPS_DIR, false),
    ...discoverManifests(root, BUNDLED_APPS_DIR, true),
    ...discoverHostCalls(root),
    ...discoverAddonEmbeds(root, BUNDLED_APPS_DIR),
    ...discoverContractRoutes(root),
  ]
  const byId = new Map<string, Discovered>()
  for (const d of all) if (!byId.has(d.id)) byId.set(d.id, d)
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id))
}

// ---------------------------------------------------------------------------
// The check

export function loadManifest(path: string): ParityManifest {
  if (!existsSync(path)) return { version: 1, entries: [] }
  const parsed = JSON.parse(readFileSync(path, "utf8")) as ParityManifest
  if (parsed.version !== 1 || !Array.isArray(parsed.entries)) {
    throw new Error(`native-parity: ${path} must be {version: 1, entries: [...]}`)
  }
  return parsed
}

export interface CheckResult {
  errors: string[]
  unlisted: number
  stale: number
  byKind: Record<string, number>
  byPhase: Record<string, number>
  stubbed: number
  excluded: number
}

function validExclusion(x: Exclusion | undefined): boolean {
  return (
    !!x &&
    typeof x.reason === "string" &&
    x.reason.trim() !== "" &&
    typeof x.decision === "string" &&
    x.decision.trim() !== ""
  )
}

function count(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1
}

export function checkParity(
  discovered: Discovered[],
  manifest: ParityManifest,
  options: { strict: boolean },
): CheckResult {
  const errors: string[] = []
  const result: CheckResult = {
    errors,
    unlisted: 0,
    stale: 0,
    byKind: {},
    byPhase: {},
    stubbed: 0,
    excluded: 0,
  }
  const listed = new Map<string, ParityEntry>()
  for (const e of manifest.entries) {
    if (listed.has(e.id)) errors.push(`${e.id}: duplicate id in the manifest`)
    listed.set(e.id, e)
  }
  const found = new Set(discovered.map((d) => d.id))

  for (const d of discovered) {
    if (!listed.has(d.id)) {
      result.unlisted++
      errors.push(`${d.id}: unlisted ${d.kind} (${d.source}); add it to ${MANIFEST_PATH}`)
    }
  }

  for (const e of manifest.entries) {
    count(result.byKind, e.kind)
    count(result.byPhase, e.phase)
    if (!(KINDS as readonly string[]).includes(e.kind))
      errors.push(`${e.id}: unknown kind "${e.kind}"`)
    if (e.kind !== "cross-cutting" && !found.has(e.id)) {
      result.stale++
      errors.push(`${e.id}: stale, no registry declares it any more; remove it or fix its id`)
    }
    if (!(PHASES as readonly string[]).includes(e.phase)) {
      errors.push(`${e.id}: phase "${e.phase}" is not one of ${PHASES.join(", ")}`)
    }
    if (typeof e.source !== "string" || !/^.+:\d+$/.test(e.source)) {
      errors.push(`${e.id}: source must be "file:line"`)
    }
    if (e.excluded !== undefined && !validExclusion(e.excluded)) {
      errors.push(`${e.id}: excluded needs a non-empty reason and decision`)
    }
    if (validExclusion(e.excluded)) result.excluded++
    for (const platform of ["ios", "android"] as const) {
      const p = e[platform]
      if (!p || !(STATUSES as readonly string[]).includes(p.status)) {
        errors.push(`${e.id}: ${platform}.status must be one of ${STATUSES.join(", ")}`)
        continue
      }
      if (p.status === "implemented" && (!p.symbol || !p.testId)) {
        errors.push(`${e.id}: ${platform} is implemented but names no symbol and testId`)
      }
      if (p.status === "stubbed") result.stubbed++
      if (p.excluded !== undefined && !validExclusion(p.excluded)) {
        errors.push(`${e.id}: ${platform}.excluded needs a non-empty reason and decision`)
      }
      if (e.kind === "host-call") {
        // An implemented host call states what it reaches (an empty list is a
        // statement too), so the 4.7.2 rule below cannot pass by omission.
        if (p.status === "implemented" && !Array.isArray(p.capabilities)) {
          errors.push(
            `${e.id}: ${platform} is an implemented host call but declares no capabilities (use [] for none)`,
          )
        }
        for (const cap of p.capabilities ?? []) {
          if ((BANNED_HOST_CALL_CAPABILITIES as readonly string[]).includes(cap)) {
            errors.push(
              `${e.id}: ${platform} maps a host call to "${cap}"; host calls never reach camera, location, contacts, biometrics or push (4.7.2)`,
            )
          }
        }
      }
      if (
        options.strict &&
        p.status !== "implemented" &&
        !validExclusion(e.excluded) &&
        !validExclusion(p.excluded)
      ) {
        errors.push(`${e.id}: ${platform} is ${p.status}, not implemented (--strict)`)
      }
    }
  }
  return result
}

/** Appends unlisted entries as planned/triage and refreshes listed sources. */
export function writeManifest(discovered: Discovered[], manifest: ParityManifest): ParityManifest {
  const byId = new Map(discovered.map((d) => [d.id, d]))
  const entries = manifest.entries.map((e) => {
    const d = byId.get(e.id)
    return d ? { ...e, source: d.source } : e
  })
  const have = new Set(entries.map((e) => e.id))
  for (const d of discovered) {
    if (have.has(d.id)) continue
    entries.push({
      id: d.id,
      kind: d.kind,
      source: d.source,
      phase: "triage",
      ios: { status: "planned" },
      android: { status: "planned" },
    })
  }
  entries.sort((a, b) => a.id.localeCompare(b.id))
  return { version: 1, entries }
}

function fmt(map: Record<string, number>): string {
  return Object.entries(map)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k} ${v}`)
    .join(", ")
}

export function runCli(argv: string[]): { code: number; output: string } {
  const rootIdx = argv.indexOf("--root")
  const root = resolve(rootIdx >= 0 ? argv[rootIdx + 1] : new URL("..", import.meta.url).pathname)
  const strict = argv.includes("--strict")
  const manifestPath = join(root, MANIFEST_PATH)
  const lines: string[] = []
  try {
    const discovered = discover(root)
    let manifest = loadManifest(manifestPath)
    if (argv.includes("--write")) {
      manifest = writeManifest(discovered, manifest)
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
      lines.push(`native-parity: wrote ${manifest.entries.length} entries to ${MANIFEST_PATH}`)
    }
    const r = checkParity(discovered, manifest, { strict })
    lines.push(...r.errors)
    lines.push(
      `native-parity${strict ? " --strict" : ""}: ${manifest.entries.length} entries (${discovered.length} discovered), ${r.unlisted} unlisted, ${r.stale} stale, ${r.stubbed} stubbed, ${r.excluded} excluded, ${r.byPhase.triage ?? 0} triage`,
    )
    lines.push(`  by kind: ${fmt(r.byKind)}`)
    lines.push(`  by phase: ${fmt(r.byPhase)}`)
    lines.push(
      r.errors.length === 0 ? "native-parity: OK" : `native-parity: FAILED (${r.errors.length})`,
    )
    return { code: r.errors.length === 0 ? 0 : 1, output: lines.join("\n") }
  } catch (err) {
    lines.push(err instanceof Error ? err.message : String(err))
    return { code: 1, output: lines.join("\n") }
  }
}

if (import.meta.main) {
  const { code, output } = runCli(process.argv.slice(2))
  console.log(output)
  process.exit(code)
}
