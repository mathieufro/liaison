// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  type BoxClient,
  buildPlan,
  type FixtureExpectations,
  fillPattern,
  firstId,
  judge,
  type Plan,
} from "./native-parity-gate-plan"

const ROOT = path.resolve(import.meta.dir, "..")
const expectations = JSON.parse(
  readFileSync(path.join(ROOT, "apps/native/parity/fixture-app/expectations.json"), "utf8"),
) as FixtureExpectations

const box = (installed: string[], rows: Record<string, unknown> = {}): BoxClient => ({
  manifests: async () =>
    installed.map((name) => ({
      name,
      uiBundleUrl: `/api/apps/${name}/1.0.0/ui.js`,
      manifest: {
        views: {
          tabTypes: {
            orders: { urlPattern: `/${name}/orders` },
            customer: { urlPattern: `/${name}/customers/:entityId` },
          },
          detail: { order: {} },
        },
      },
    })),
  tool: async (app, tool) => {
    const key = `${app}:${tool}`
    if (!(key in rows)) throw new Error("HTTP 404")
    return rows[key]
  },
  rest: async () => ({ data: [] }),
})

const surfaces = {
  entries: [
    { id: "addon-tab:stripe:orders" },
    { id: "addon-tab:stripe:customer" },
    { id: "addon-tab:shopify:orders" },
    { id: "addon-detail:shopify:order" },
    { id: "api:GET:/api/x" },
  ],
}

describe("the parity gate plan", () => {
  test("ids come from the app's own list tool; a missing row or app is a seed gap, never left out", async () => {
    const plan = await buildPlan({
      server: "http://localhost:3900",
      surfaces,
      expectations,
      client: box(["stripe", "parity-fixture"], {
        "stripe:customers_search": { data: [{ id: "cus_1" }] },
      }),
    })
    const byId = Object.fromEntries(plan.views.map((v) => [v.id, v]))
    expect(byId["addon-tab:stripe:orders"]?.path).toBe("/stripe/orders")
    expect(byId["addon-tab:stripe:customer"]?.path).toBe("/stripe/customers/cus_1")
    expect(byId["addon-tab:shopify:orders"]?.seedGap).toBe("shopify is not installed on the box")
    expect(byId["addon-detail:shopify:order"]?.seedGap).toContain("not installed")
    expect(byId["fixture:calls"]?.path).toBe("/parity-fixture/calls")
    expect(plan.views.some((v) => v.id.startsWith("api:"))).toBe(false)
    expect(plan.views).toHaveLength(4 + 4)
  })

  test("an empty list is a seed gap naming the tool", async () => {
    const plan = await buildPlan({
      server: "s",
      surfaces: { entries: [{ id: "addon-tab:stripe:customer" }] },
      expectations,
      client: box(["stripe"], { "stripe:customers_search": { data: [] } }),
    })
    expect(plan.views[0]?.seedGap).toContain("stripe:customers_search returned none")
    expect(plan.views.find((v) => v.id === "fixture:home")?.seedGap).toContain(
      "parity-fixture is not installed",
    )
  })

  test("a detail view with no component is external-only: the container must open no frame", async () => {
    const client = box(["shopify"], { "shopify:orders_search": { data: [{ id: "o1" }] } })
    const manifests = await client.manifests()
    for (const m of manifests) {
      m.manifest.views = {
        detail: { order: { externalLink: {} }, draftOrder: { component: "DraftOrderPanel" } },
      }
    }
    const plan = await buildPlan({
      server: "s",
      surfaces: {
        entries: [{ id: "addon-detail:shopify:order" }, { id: "addon-detail:shopify:draftOrder" }],
      },
      expectations,
      client: { ...client, manifests: async () => manifests },
    })
    expect(plan.views[0]?.externalOnly).toBe(true)
    expect(plan.views[1]?.externalOnly).toBeUndefined()
    const [order] = plan.views
    if (!order) throw new Error("no order view")
    const external = {
      ...plan,
      views: [{ ...order, seedGap: null, path: "/detail/shopify/order/o1" }],
    }
    const line = (over: Record<string, unknown>) => [
      { type: "view", id: "addon-detail:shopify:order", app: "shopify", open: 1, ...over },
    ]
    expect(judge(external, line({ noFrame: true })).views[0]?.pass).toBe(true)
    expect(judge(external, line({ firstRenderMs: 300, height: 10 })).views[0]?.reasons).toEqual([
      "an external-only entity (no component) opened a frame",
    ])
  })

  test("an app whose interface the box does not serve is a seed gap with the server's reason", async () => {
    const client = box(["stripe"], { "stripe:customers_search": { data: [{ id: "cus_1" }] } })
    const manifests = (await client.manifests()).map((m) => ({
      ...m,
      uiBundleUrl: null,
      pageUnavailable: "not_approved",
    }))
    const plan = await buildPlan({
      server: "s",
      surfaces: {
        entries: [{ id: "addon-tab:stripe:orders" }, { id: "addon-tab:stripe:customer" }],
      },
      expectations,
      client: { ...client, manifests: async () => manifests },
    })
    for (const id of ["addon-tab:stripe:orders", "addon-tab:stripe:customer"])
      expect(plan.views.find((v) => v.id === id)?.seedGap).toBe(
        "stripe's interface is not served on the box (not_approved)",
      )
  })

  test("firstId and fillPattern", () => {
    expect(firstId({ data: { items: [{ name: "x" }, { id: "a1" }] } })).toBe("a1")
    expect(firstId({ id: "top" })).toBeNull()
    expect(fillPattern("/a/:id", "x y")).toBe("/a/x%20y")
    expect(fillPattern("/a/:id", null)).toBeNull()
  })
})

const plan: Plan = {
  version: 1,
  server: "s",
  generatedAt: "",
  warmRepeats: 3,
  views: [
    {
      id: "addon-tab:stripe:orders",
      app: "stripe",
      kind: "tab",
      path: "/stripe/orders",
      seedGap: null,
    },
    {
      id: "fixture:calls",
      app: "parity-fixture",
      kind: "fixture",
      path: "/parity-fixture/calls",
      seedGap: null,
      fixtureCase: "calls",
    },
    {
      id: "fixture:hostile",
      app: "parity-fixture",
      kind: "fixture",
      path: "/parity-fixture/hostile",
      seedGap: null,
      fixtureCase: "hostile",
    },
  ],
  fixture: { app: "parity-fixture", expectations },
}

/** Every call the fixture's calls view makes on load, answered as recorded. */
const expectedCalls = expectations.calls
  .filter((c) => c.view === "FixtureCalls" && c.onLoad !== false)
  .map((c) => ({
    method: c.method,
    ok: (c.gate ?? c.expect).ok,
    ...(c.expect.via === "legacy" ? { legacy: true } : {}),
  }))

const good = (over: Record<string, unknown> = {}) => ({
  type: "view",
  open: 1,
  firstRenderMs: 400,
  height: 300,
  unansweredHostCalls: 0,
  frameErrors: 0,
  missingExport: false,
  loadFailure: null,
  screenshotUniform: false,
  ...over,
})

const lines = (calls = expectedCalls) => [
  { type: "run", platform: "android", device: "Pixel 9" },
  good({ id: "addon-tab:stripe:orders", app: "stripe" }),
  good({ id: "fixture:calls", app: "parity-fixture", calls }),
  good({
    id: "fixture:hostile",
    app: "parity-fixture",
    calls: [
      { method: "fetch", ok: false },
      { method: "fetch", ok: false },
      { method: "openExternal", ok: false },
      { method: "invokeTool", ok: false },
      { method: "listMyApprovals", ok: true },
    ],
    dropped: { "out-of-schema": 1, "page-reported": 1, "rate-limited": 150, "duplicate-id": 1 },
  }),
  ...[2, 3, 4].map((n) =>
    good({
      id: "addon-tab:stripe:orders",
      app: "stripe",
      open: n,
      warm: true,
      firstRenderMs: 300 + n,
    }),
  ),
  { type: "end" },
]

describe("the parity gate judge", () => {
  test("green when every view rendered, every call was answered as recorded and warm opens are fast", () => {
    const v = judge(plan, lines())
    expect(v.views.filter((x) => !x.pass)).toEqual([])
    expect(v.warm).toEqual([
      { app: "stripe", opens: [302, 303, 304], medianMs: 303, maxMs: 304, pass: true },
    ])
    expect(v.green).toBe(true)
  })

  test("red when a fixture call is missing from the native dispatch (the mutation)", () => {
    const mutated = expectedCalls.map((c) =>
      c.method === "listMyApprovals" ? { method: c.method, ok: false, reason: "unsupported" } : c,
    )
    const v = judge(plan, lines(mutated))
    expect(v.green).toBe(false)
    expect(v.views.find((x) => x.id === "fixture:calls")?.reasons).toEqual([
      "listMyApprovals: refused (unsupported), expected an answer",
    ])
  })

  test("blank, unanswered, slow warm and not run views are red", () => {
    const l = lines()
    l[1] = good({
      id: "addon-tab:stripe:orders",
      app: "stripe",
      screenshotUniform: true,
      unansweredHostCalls: 2,
      pendingCalls: ["invokeTool", "fetch"],
    })
    l[4] = good({
      id: "addon-tab:stripe:orders",
      app: "stripe",
      open: 2,
      warm: true,
      firstRenderMs: 5000,
    })
    l[5] = good({
      id: "addon-tab:stripe:orders",
      app: "stripe",
      open: 3,
      warm: true,
      firstRenderMs: 5000,
    })
    const v = judge(plan, l)
    expect(v.views[0]?.reasons).toEqual([
      "blank: the screenshot is one colour",
      "2 host call(s) unanswered (invokeTool, fetch)",
    ])
    expect(v.warm[0]?.pass).toBe(false)
    const notRun = judge(plan, [
      { type: "view", id: "fixture:calls", app: "parity-fixture", open: 1, notRun: "no row" },
    ])
    expect(notRun.views.find((x) => x.id === "fixture:calls")?.reasons).toEqual(["not run: no row"])
    expect(notRun.green).toBe(false)
  })

  test("a hostile attempt that reached the host is red", () => {
    const l = lines()
    l[3] = good({
      id: "fixture:hostile",
      app: "parity-fixture",
      calls: [
        { method: "fetch", ok: true },
        { method: "toast", ok: true },
      ],
      dropped: {},
    })
    const reasons = judge(plan, l).views.find((x) => x.id === "fixture:hostile")?.reasons ?? []
    expect(reasons).toContain("a fetch outside the app's own routes was answered (4.7.2-4)")
    expect(reasons).toContain("a nested iframe's post reached the host (4.7.2-1)")
    expect(reasons).toContain("the call flood was not limited (4.7.2-2)")
  })

  test("the host page's two reported drops count for out-of-schema and oversized, one does not", () => {
    const hostile = (dropped: Record<string, number>) => {
      const l = lines()
      l[3] = { ...(l[3] as Record<string, unknown>), dropped }
      return judge(plan, l).views.find((x) => x.id === "fixture:hostile")?.reasons ?? []
    }
    expect(hostile({ "page-reported": 2, "rate-limited": 150, "duplicate-id": 1 })).toEqual([])
    expect(hostile({ "page-reported": 1, "rate-limited": 150, "duplicate-id": 1 })).toEqual([
      "the oversized message was not dropped (4.7.2-2)",
    ])
  })
})
