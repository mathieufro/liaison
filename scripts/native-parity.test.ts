// SPDX-License-Identifier: FSL-1.1-ALv2
import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import {
  BANNED_HOST_CALL_CAPABILITIES,
  checkParity,
  discover,
  loadManifest,
  type ParityEntry,
  type ParityManifest,
  runCli,
} from "./native-parity"

const REPO_ROOT = resolve(import.meta.dir, "..")

// A minimal tree holding every registry the guard reads, in the shapes the
// web code uses: `registerApp({ tabTypes, settings })`, `<Route path>`, the
// frame protocol's method list and message unions, the host switch, the
// legacy JSON bridge and the app manifests.
const FIXTURE: Record<string, string> = {
  "apps/web/src/framework/bootstrap.ts": `
registerApp({
  name: "kernel",
  tabTypes: {
    home: { component: lazy(() => import("~/modules/shell/Home")), urlPattern: "/" },
    chats: { component: lazy(() => import("~/modules/shell/Chats")), urlPattern: "/chats" },
  },
  settings: [
    { id: "profile", href: "/settings", group: "user" },
    { id: "nodes", href: "/settings/nodes", hidden: true },
    ...(purchaseHidden() ? [] : [{ id: "plan", href: "/settings/plan" }]),
  ],
})
`,
  "apps/web/src/modules/agent/agent-app.ts": `
registerApp({ name: "agents", tabTypes: { agent: { component: AgentPage } } })
`,
  "apps/web/src/App.tsx": `
const App = () => (
  <Router>
    <Route path="/login" component={Login} />
    <Route path="/portal/:slug/*" component={PortalRoute} />
  </Router>
)
`,
  "apps/web/src/app-frame/protocol.ts": `
export const FRAME_METHODS = ["fetch", "toast"] as const
export type HostToFrame = { kind: "init"; app: string } | { kind: "result"; id: number }
export type FrameToHost =
  | { kind: "ready" }
  | { kind: "call"; id: number; method: string; args: unknown[] }
  | { kind: "height"; height: number }
`,
  "apps/web/src/framework/isolated-app.tsx": `
export async function answerFrameCall(method: string) {
  switch (method) {
    case "fetch": return 1
    case "toast": return 2
  }
}
`,
  "packages/app-ui/src/ctx-iframe.ts": `
export function createIframeBridge() {
  function send(type: string, payload: unknown) {}
  return { closeTab() { send("closeTab", {}) } }
}
`,
  "apps/api/src/apps/mail/app.manifest.json": JSON.stringify(
    {
      name: "mail",
      views: { tabTypes: { inbox: { urlPattern: "/mail" } } },
      settings: { sections: [{ id: "accounts" }] },
    },
    null,
    2,
  ),
  "bundled-apps/shop/app.manifest.json": JSON.stringify(
    {
      name: "shop",
      views: { tabTypes: { home: {} }, detail: { order: {} } },
      settings: {
        sections: [
          { id: "connection", blocks: [{ block: "custom", component: "ShopDiagnostics" }] },
        ],
      },
      slots: {
        contact_detail: { panels: [{ id: "shop-orders", component: "ContactOrders" }] },
        invoicing: { document_detail: { tabs: [{ id: "shipment", component: "ShipmentTab" }] } },
      },
      contributions: { "ticket:detail:panel": { label: "Orders", component: "TicketOrders" } },
    },
    null,
    2,
  ),
}

const EXPECTED_IDS = [
  "addon-detail:shop:order",
  "addon-settings-custom:shop:ShopDiagnostics",
  "addon-settings:shop:connection",
  "addon-slot:shop:contact_detail:shop-orders",
  "addon-slot:shop:invoicing.document_detail:shipment",
  "addon-slot:shop:ticket:detail:panel:TicketOrders",
  "addon-tab:shop:home",
  "app-settings:mail:accounts",
  "app-tab:mail:inbox",
  "host:call:fetch",
  "host:call:toast",
  "host:frame:height",
  "host:frame:ready",
  "host:legacy:closeTab",
  "host:page:init",
  "host:page:result",
  "route:/login",
  "route:/portal/:slug/*",
  "settings:kernel:nodes",
  "settings:kernel:plan",
  "settings:kernel:profile",
  "tab:agents:agent",
  "tab:kernel:chats",
  "tab:kernel:home",
]

const roots: string[] = []
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true })
})

function fixtureRoot(overrides: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "native-parity-"))
  roots.push(root)
  for (const [path, body] of Object.entries({ ...FIXTURE, ...overrides })) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), body)
  }
  return root
}

function planned(id: string, kind: string, source: string): ParityEntry {
  return {
    id,
    kind,
    source,
    phase: "P2",
    ios: { status: "planned" },
    android: { status: "planned" },
  }
}

/** A manifest listing exactly what `root` registers, every entry planned. */
function seededManifest(root: string): ParityManifest {
  return {
    version: 1,
    entries: discover(root).map((d) => planned(d.id, d.kind, d.source)),
  }
}

describe("native parity: discovery by AST", () => {
  it("finds every registry entry of the fixture, with its file:line", () => {
    const found = discover(fixtureRoot())
    expect(found.map((d) => d.id).sort()).toEqual(EXPECTED_IDS)
    const home = found.find((d) => d.id === "tab:kernel:home")
    expect(home?.kind).toBe("tab-type")
    expect(home?.source).toBe("apps/web/src/framework/bootstrap.ts:5")
    const order = found.find((d) => d.id === "addon-detail:shop:order")
    expect(order?.kind).toBe("addon-detail-view")
    expect(order?.source).toMatch(/^bundled-apps\/shop\/app\.manifest\.json:\d+$/)
  })

  it("reads the native contract route list when one exists", () => {
    const root = fixtureRoot({
      "apps/native/contract/routes.json": JSON.stringify({
        routes: [{ method: "post", path: "/api/auth/login" }],
      }),
    })
    const login = discover(root).find((d) => d.id === "api:POST /api/auth/login")
    expect(login?.kind).toBe("api-route")
  })

  it("fails loud when a registry file is gone (the guard must never go blind)", () => {
    const root = fixtureRoot()
    rmSync(join(root, "apps/web/src/App.tsx"))
    expect(() => discover(root)).toThrow(/App\.tsx/)
  })

  it("fails loud when a registry parses to nothing (code moved, guard blind)", () => {
    const root = fixtureRoot({ "apps/web/src/app-frame/protocol.ts": "export {}\n" })
    expect(() => discover(root)).toThrow(/FRAME_METHODS/)
  })
})

describe("native parity: the check", () => {
  it("passes when every entry is listed", () => {
    const root = fixtureRoot()
    const result = checkParity(discover(root), seededManifest(root), { strict: false })
    expect(result.errors).toEqual([])
  })

  it("fails naming an extra tab type registered in bootstrap (mutation)", () => {
    const root = fixtureRoot()
    const manifest = seededManifest(root)
    const mutated = fixtureRoot({
      "apps/web/src/framework/bootstrap.ts": FIXTURE["apps/web/src/framework/bootstrap.ts"].replace(
        "chats: {",
        'fakeparity: { component: lazy(() => import("~/x")) },\n    chats: {',
      ),
    })
    const result = checkParity(discover(mutated), manifest, { strict: false })
    expect(result.errors.join("\n")).toContain("tab:kernel:fakeparity")
    expect(result.unlisted).toBe(1)
  })

  it("fails when an entry is deleted from the manifest", () => {
    const root = fixtureRoot()
    const manifest = seededManifest(root)
    manifest.entries = manifest.entries.filter((e) => e.id !== "app-tab:mail:inbox")
    const result = checkParity(discover(root), manifest, { strict: false })
    expect(result.errors.join("\n")).toContain("app-tab:mail:inbox")
  })

  it("fails on a manifest entry no registry has any more (stale)", () => {
    const root = fixtureRoot()
    const manifest = seededManifest(root)
    manifest.entries.push(planned("tab:kernel:gone", "tab-type", "x.ts:1"))
    const result = checkParity(discover(root), manifest, { strict: false })
    expect(result.errors.join("\n")).toContain("tab:kernel:gone")
  })

  it("keeps hand-listed cross-cutting items, which no registry holds", () => {
    const root = fixtureRoot()
    const manifest = seededManifest(root)
    manifest.entries.push(planned("ui:share-dialog", "cross-cutting", "x.tsx:1"))
    expect(checkParity(discover(root), manifest, { strict: false }).errors).toEqual([])
  })

  it("--strict fails on a planned entry", () => {
    const root = fixtureRoot()
    const result = checkParity(discover(root), seededManifest(root), { strict: true })
    expect(result.errors.join("\n")).toContain("tab:kernel:home")
    expect(result.errors.length).toBeGreaterThan(0)
  })

  it("--strict passes implemented and reasoned exclusions", () => {
    const root = fixtureRoot()
    const manifest = seededManifest(root)
    for (const e of manifest.entries) {
      // An implemented host call states what it reaches; [] is "nothing".
      const capabilities = e.kind === "host-call" ? { capabilities: [] } : {}
      e.ios = { status: "implemented", symbol: "S", testId: "t", ...capabilities }
      e.android = { status: "implemented", symbol: "S", testId: "t", ...capabilities }
    }
    const portal = manifest.entries.find((e) => e.id === "route:/portal/:slug/*")
    if (!portal) throw new Error("fixture lost the portal route")
    portal.ios = { status: "planned" }
    portal.android = { status: "planned" }
    portal.excluded = { reason: "public portal stays on the web", decision: "G4" }
    expect(checkParity(discover(root), manifest, { strict: true }).errors).toEqual([])
    portal.excluded = { reason: "", decision: "" }
    expect(checkParity(discover(root), manifest, { strict: true }).errors.join("\n")).toContain(
      "route:/portal/:slug/*",
    )
  })

  it.each([...BANNED_HOST_CALL_CAPABILITIES])(
    "fails on a host call mapped to %s (4.7.2)",
    (cap) => {
      const root = fixtureRoot()
      const manifest = seededManifest(root)
      const fetch = manifest.entries.find((e) => e.id === "host:call:fetch")
      if (!fetch) throw new Error("fixture lost host:call:fetch")
      fetch.android = { status: "planned", capabilities: [cap] }
      const errors = checkParity(discover(root), manifest, { strict: false }).errors.join("\n")
      expect(errors).toContain("host:call:fetch")
      expect(errors).toContain(cap)
    },
  )

  it("fails an implemented host call that declares no capabilities, accepts []", () => {
    const root = fixtureRoot()
    const manifest = seededManifest(root)
    const fetch = manifest.entries.find((e) => e.id === "host:call:fetch")
    if (!fetch) throw new Error("fixture lost host:call:fetch")
    fetch.ios = { status: "implemented", symbol: "HostFetch", testId: "host-fetch" }
    const errors = checkParity(discover(root), manifest, { strict: false }).errors.join("\n")
    expect(errors).toContain(
      "host:call:fetch: ios is an implemented host call but declares no capabilities",
    )
    fetch.ios.capabilities = []
    expect(
      checkParity(discover(root), manifest, { strict: false }).errors.join("\n"),
    ).not.toContain("declares no capabilities")
  })

  it("fails on a <Route path> that is not a string literal", () => {
    const root = fixtureRoot({
      "apps/web/src/App.tsx": `
const App = () => (
  <Router>
    <Route path="/login" component={Login} />
    <Route path={PORTAL_PATH} component={PortalRoute} />
  </Router>
)
`,
    })
    expect(() => discover(root)).toThrow(/not a string literal/)
  })

  it("rejects a malformed entry (bad phase, implemented without a symbol, duplicate id)", () => {
    const root = fixtureRoot()
    const manifest = seededManifest(root)
    manifest.entries[0].phase = "P9"
    manifest.entries[1].ios = { status: "implemented" }
    manifest.entries.push({ ...manifest.entries[2] })
    const errors = checkParity(discover(root), manifest, { strict: false }).errors.join("\n")
    expect(errors).toContain("phase")
    expect(errors).toContain("symbol")
    expect(errors).toContain("duplicate")
  })
})

describe("native parity: the CLI", () => {
  it("exits 1 naming the unlisted entry, 0 once listed", () => {
    const root = fixtureRoot()
    const manifestPath = join(root, "apps/native/parity/surfaces.json")
    const manifest = seededManifest(root)
    manifest.entries = manifest.entries.filter((e) => e.id !== "tab:kernel:chats")
    mkdirSync(dirname(manifestPath), { recursive: true })
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
    const bad = runCli(["--root", root])
    expect(bad.code).toBe(1)
    expect(bad.output).toContain("tab:kernel:chats")
    expect(bad.output).toContain("1 unlisted")

    const added = runCli(["--root", root, "--write"])
    expect(added.code).toBe(0)
    const written = JSON.parse(readFileSync(manifestPath, "utf8")) as ParityManifest
    const chats = written.entries.find((e) => e.id === "tab:kernel:chats")
    expect(chats?.phase).toBe("triage")
    expect(chats?.ios.status).toBe("planned")
    expect(runCli(["--root", root]).code).toBe(0)
    expect(runCli(["--root", root, "--strict"]).code).toBe(1)
  })
})

describe("native parity: this repository", () => {
  it("lists every registry entry of the real web code (non-strict passes)", () => {
    const manifest = loadManifest(join(REPO_ROOT, "apps/native/parity/surfaces.json"))
    const result = checkParity(discover(REPO_ROOT), manifest, { strict: false })
    expect(result.errors).toEqual([])
  })

  it("discovers each registry the spec names", () => {
    const ids = new Set(discover(REPO_ROOT).map((d) => d.id))
    for (const id of [
      "tab:kernel:home",
      "tab:kernel:thread",
      "tab:agents:agent",
      "settings:kernel:profile",
      "route:/login",
      "app-tab:mail:inbox",
      "addon-tab:invoicing:home",
      "addon-detail:shopify:order",
      "host:call:fetch",
      "host:call:openApprovals",
      "host:frame:ready",
      "host:page:init",
      "host:legacy:closeTab",
    ]) {
      expect(ids.has(id)).toBe(true)
    }
  })
})
