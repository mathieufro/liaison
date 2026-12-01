// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The dashboard and table routes the native apps call (native-contract.ts),
// asked as a native app asks them: under test every answer of a registered route
// is checked against its declared contract (lib/native-contract.ts), so a field
// the handler adds, drops or retypes fails here.
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from "bun:test"
import { app } from "~/app"
import * as minimal from "~/seed/tiers/minimal"
import { nativeRequest } from "~/tests/helpers/native-request"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

setDefaultTimeout(120_000)

let admin: minimal.Session
const PROBE = process.env.DASHBOARDS_CONTRACT_PROBE === "1"

async function ask(method: string, path: string, json?: unknown) {
  const res = await nativeRequest(app, `/api/dashboards${path}`, {
    method,
    token: admin.bearer,
    ...(json !== undefined ? { json } : {}),
  })
  const type = res.headers.get("content-type") ?? ""
  const text = type.includes("json") ? await res.text() : ""
  if (!type.includes("json")) await res.arrayBuffer()
  if (PROBE) console.log(`PROBE ${method} ${path} ${res.status} ${text || `<${type}>`}`)
  const body = text === "" ? null : (JSON.parse(text) as { data?: any; error?: unknown })
  return { status: res.status, type, body }
}

async function ok(method: string, path: string, json?: unknown, status = 200): Promise<any> {
  const a = await ask(method, path, json)
  if (PROBE) return a.body?.data
  expect({ route: `${method} ${path}`, status: a.status, error: a.body?.error }).toEqual({
    route: `${method} ${path}`,
    status,
    error: undefined,
  })
  return a.body?.data
}

beforeAll(async () => {
  await acquireTestLock()
  admin = await minimal.adminSession((await createTestOrg()).id)
})
afterAll(releaseTestLock)

describe("dashboard and table routes answer their native contract", () => {
  it("a table: create, rows, history, undo, sharing, link search", async () => {
    const t = await ok(
      "POST",
      "/tables",
      {
        name: "Orders",
        description: "Shop orders",
        columns: [
          { key: "ref", label: "Ref", type: "text", required: true },
          { key: "total", label: "Total", type: "amount", currency: "EUR" },
          { key: "qty", label: "Qty", type: "number" },
          { key: "day", label: "Day", type: "date" },
          { key: "status", label: "Status", type: "choice", choices: ["open", "paid"] },
          { key: "tags", label: "Tags", type: "choices", choices: ["a", "b"] },
          { key: "done", label: "Done", type: "checkbox" },
          { key: "who", label: "Who", type: "person" },
        ],
      },
      201,
    )
    await ok("GET", "/tables")
    await ok("GET", `/tables/${t.id}`)
    const wrote = await ok("POST", `/tables/${t.id}/rows`, {
      ops: [
        {
          op: "add",
          cells: {
            ref: "A-1",
            total: 12.5,
            qty: 2,
            day: "2026-11-02",
            status: "open",
            tags: ["a"],
            done: true,
            who: admin.userId,
          },
        },
        { op: "add", cells: { ref: "A-2", total: 3, status: "paid" } },
      ],
    })
    const row = wrote.rows[0]
    await ok("POST", `/tables/${t.id}/rows`, {
      ops: [{ op: "update", id: row.id, ifVersion: row.version, cells: { qty: 3 } }],
    })
    await ok("GET", `/tables/${t.id}/rows`)
    await ok("GET", `/tables/${t.id}/rows?limit=1&sort=ref&dir=desc&q=A`)
    const changes = await ok("GET", `/tables/${t.id}/changes`)
    await ok("GET", `/tables/${t.id}/changes?rowId=${row.id}&limit=5`)
    await ok("POST", `/tables/${t.id}/changes/${changes.changes[0].id}/undo`)
    const now = await ok("GET", `/tables/${t.id}`)
    await ok("PATCH", `/tables/${t.id}`, {
      ifVersion: now.version,
      description: null,
      columns: { rename: [{ key: "qty", label: "Quantity" }] },
    })
    await ok("GET", `/tables/${t.id}/sharing`)
    await ok("PUT", `/tables/${t.id}/sharing`, { orgAccess: "viewer" })
    await ok("GET", "/tables/link-search?q=")
    await ok("GET", `/tables/link-search?table=${t.id}&q=A`)

    const spec = {
      v: 1,
      description: "Sales at a glance",
      timeRange: { preset: "mtd" },
      compare: "none",
      filters: [{ id: "st", label: "Status", type: "select", options: ["open", "paid"] }],
      blocks: [
        {
          id: "count",
          type: "metric",
          title: "Orders",
          source: { kind: "table", table: t.id },
          map: { agg: "count" },
        },
        {
          id: "bystatus",
          type: "bar",
          title: "By status",
          source: { kind: "table", table: t.id },
          map: { x: "status", y: "total", agg: "sum" },
        },
        {
          id: "list",
          type: "table",
          title: "Orders",
          source: { kind: "table", table: t.id },
          map: {
            columns: [
              { field: "ref", label: "Ref" },
              { field: "total", label: "Total" },
            ],
          },
        },
        { id: "note", type: "text", title: "Note", text: "Updated **daily**" },
      ],
    }
    const d = await ok("POST", "", { title: "Sales", visibility: "personal", spec }, 201)
    await ok("GET", "")
    await ok("GET", `/${d.id}`)
    for (const block of ["count", "bystatus", "list", "note"]) {
      await ok("GET", `/${d.id}/blocks/${block}/data`)
    }
    await ok("GET", `/${d.id}/blocks/bystatus/data?range=last30d&compare=previousPeriod&f.st=open`)
    await ok("GET", `/${d.id}/blocks/bystatus/rows?category=open`)
    await ok("GET", `/${d.id}/blocks/list/rows?row=0`)
    await ok("GET", `/${d.id}/filters/st/options`)
    const csv = await ask("GET", `/${d.id}/blocks/bystatus/data.csv`)
    expect(csv.status).toBe(200)
    const rowsCsv = await ask("GET", `/${d.id}/blocks/bystatus/rows.csv?category=open`)
    expect(rowsCsv.status).toBe(200)

    const pdf = await ask("GET", `/${d.id}/export.pdf`)
    expect(pdf.status).toBe(200)
    await ok("GET", `/${d.id}/viewer-state`)
    await ok("PUT", `/${d.id}/viewer-state`, {
      timeRange: { preset: "custom", from: "2026-01-01", to: "2026-01-31" },
      compare: "lastYear",
      filters: { st: ["open"] },
    })
    await ok("GET", `/${d.id}/viewer-state`)
    await ok("GET", `/${d.id}`)
    await ok("DELETE", `/${d.id}/viewer-state`)

    const cur = await ok("GET", `/${d.id}`)
    await ok("PATCH", `/${d.id}`, { title: "Sales", ifVersion: cur.version })
    await ok("GET", `/${d.id}/versions`)
    await ok("GET", `/${d.id}/versions/1`)
    await ok("GET", `/${d.id}/sharing`)
    await ok("PUT", `/${d.id}/sharing`, {
      orgAccess: "viewer",
      users: [{ userId: admin.userId, role: "editor" }],
    })
    const copy = await ok("POST", `/${d.id}/duplicate`, { title: "Sales copy" }, 201)
    await ok("DELETE", `/${copy.id}`)
    await ok("DELETE", `/tables/${t.id}`)
  })

  it("a table backed by a project: its status colours and deadline column", async () => {
    const res = await nativeRequest(app, "/api/projects", {
      method: "POST",
      token: admin.bearer,
      json: {
        name: "Returns",
        statuses: [
          { label: "Todo", color: "#3b82f6" },
          { label: "Done", color: "#22c55e", terminal: true },
        ],
      },
    })
    const project = (await res.json()) as { data?: { id: string }; error?: unknown }
    expect({ status: res.status, error: project.error }).toEqual({ status: 200, error: undefined })
    const t = await ok(
      "POST",
      "/tables",
      {
        name: "Returns board",
        columns: [],
        backing: {
          app: "projects",
          entity: "task",
          parentId: project.data?.id,
          fields: ["title", "status", "due"],
        },
      },
      201,
    )
    const byKey = Object.fromEntries((t.columns as Array<{ key: string }>).map((c) => [c.key, c]))
    expect(byKey.status).toMatchObject({ choiceColors: { Todo: "#3b82f6", Done: "#22c55e" } })
    expect(byKey.due).toMatchObject({ deadline: true })
    await ok("GET", "/tables")
    await ok("GET", `/tables/${t.id}`)
  })
})
