// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A table with a sync rule in the grid: each synced row carries a calm badge naming its state
// (the reason on hover or tap), a row waiting for someone with the target's access offers them
// Apply, a change that moved many rows at once waits in one banner for the owner (apply or
// skip, with what would move), a rule column's editor says a change adjusts stock, and a link
// to one row opens the page holding it with the row marked.
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ApiClient } from "~/lib/api-client"
import { ApiContext } from "~/modules/shell/ApiContext"
import type { TableInfo, TableRow, TableSyncCell } from "../dashboards-client"
import { EditableTableBlock } from "./EditableTableBlock"
import { resetTablePeople } from "./table-people"

const NOW = Date.parse("2026-11-12T12:00:00Z")
const TOOL = "shopify:inventory_receive"

const TABLE: TableInfo = {
  id: "t1",
  name: "Arrivals",
  columns: [
    { key: "batch", label: "Batch", type: "text" },
    { key: "status", label: "Status", type: "choice", choices: ["ordered", "arrived"] },
    { key: "delivered", label: "Delivered", type: "number" },
    { key: "note", label: "Note", type: "text" },
  ],
  agentWritesNeedApproval: false,
  orgAccess: "viewer",
  myRole: "editor",
  rowCount: 2,
  version: 3,
  updatedAt: "2026-11-12T08:00:00Z",
  droppedKeys: [],
  syncRules: [
    {
      id: "receive",
      enabled: true,
      when: { column: "status", in: ["arrived"] },
      qty: { column: "delivered" },
      target: { link: "product", tool: TOOL },
    },
  ],
}

const sync = (over: Partial<TableSyncCell>): TableSyncCell => ({
  ruleId: "receive",
  state: "applied",
  applied: 0,
  appliedDefects: 0,
  desired: 0,
  desiredDefects: 0,
  note: null,
  ...over,
})

const row = (id: string, batch: string, cell?: TableSyncCell): TableRow => ({
  id,
  cells: { batch, status: "arrived", delivered: 120, ...(cell ? { _sync: [cell] } : {}) },
  version: 1,
  updatedAt: "2026-11-12T11:56:00Z",
  updatedBy: { type: "user", id: "u1", label: "Nico" },
})

function mount(opts: {
  pages: Array<{ rows: TableRow[]; nextCursor: string | null }>
  table?: TableInfo
  holds?: boolean
  focusRowId?: string
  /** What GET /sync/held answers (every held row of the table); unset: the route fails. */
  held?: unknown
}) {
  const table = opts.table ?? TABLE
  const get = vi.fn(async (path: string) => {
    if (path === "/dashboards/tables/t1") return table
    if (path === "/dashboards/tables/sync-targets") {
      return {
        targets: [
          {
            tool: TOOL,
            app: "shopify",
            description: "Receive stock",
            links: ["product"],
            checked: true,
            holdsScopes: opts.holds ?? false,
          },
        ],
      }
    }
    if (path === "/dashboards/tables/t1/sync/held" && opts.held !== undefined) return opts.held
    if (path.startsWith("/dashboards/tables/t1/rows?")) {
      const cursor = new URLSearchParams(path.split("?")[1]).get("cursor")
      const i = cursor ? Number(cursor.slice(1)) : 0
      return opts.pages[i] ?? { rows: [], nextCursor: null }
    }
    throw new Error(`unexpected GET ${path}`)
  })
  const post = vi.fn(async (_path: string, _body?: unknown) => ({ queued: true, rows: 1 }))
  const getEnvelope = vi.fn(async () => ({ data: [] }))
  const api = { get, post, getEnvelope } as unknown as ApiClient
  render(() => (
    <ApiContext.Provider value={api}>
      <EditableTableBlock tableId="t1" now={NOW} focusRowId={opts.focusRowId} />
    </ApiContext.Provider>
  ))
  return { get, post }
}

beforeEach(() => resetTablePeople())
afterEach(cleanup)

describe("a synced row's badge", () => {
  it("names the applied quantity, and the reason on tap", async () => {
    mount({
      pages: [
        {
          rows: [row("r1", "B1", sync({ applied: 117, appliedDefects: 3 }))],
          nextCursor: null,
        },
      ],
    })
    const badge = await screen.findByTestId("table-block-sync-r1-receive")
    expect(badge.textContent).toBe("117 applied, 3 defective")
    expect(badge.getAttribute("data-state")).toBe("applied")
    expect(badge.getAttribute("title")).toBe("117 applied to Shopify by this row.")
    fireEvent.click(badge)
    expect(screen.getByTestId("table-block-sync-r1-receive-hint").textContent).toBe(
      "117 applied to Shopify by this row.",
    )
  })

  it("says what each waiting or failed state means, with the kernel's own cause", async () => {
    mount({
      pages: [
        {
          rows: [
            row("r1", "B1", sync({ state: "waiting_approval" })),
            row("r2", "B2", sync({ state: "unknown" })),
            row("r3", "B3", sync({ state: "blocked", note: "the quantity is empty" })),
          ],
          nextCursor: null,
        },
      ],
    })
    expect((await screen.findByTestId("table-block-sync-r1-receive")).textContent).toBe(
      "Waiting for approval",
    )
    const unknown = screen.getByTestId("table-block-sync-r2-receive")
    expect(unknown.textContent).toBe("To check")
    expect(unknown.getAttribute("title")).toContain("check its history for this row")
    expect(screen.getByTestId("table-block-sync-r3-receive").getAttribute("title")).toBe(
      "Nothing applied for this row. the quantity is empty",
    )
    // Calm: never the error colour.
    expect(unknown.className).not.toContain("text-error")
  })

  it("offers Apply to a reader holding the target's access, and sends it as them", async () => {
    const { post } = mount({
      holds: true,
      pages: [{ rows: [row("r1", "B1", sync({ state: "waiting_scope" }))], nextCursor: null }],
    })
    const apply = await screen.findByTestId("table-block-sync-r1-receive-apply")
    fireEvent.click(apply)
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/dashboards/tables/t1/sync/apply",
        { ruleId: "receive", rowId: "r1" },
        { suppressGlobalError: true },
      ),
    )
    expect((await screen.findByTestId("table-block-sync-r1-receive-said")).textContent).toBe(
      "Sent: it applies in a moment.",
    )
  })

  it("offers no Apply to a reader without that access", async () => {
    mount({
      holds: false,
      pages: [{ rows: [row("r1", "B1", sync({ state: "waiting_scope" }))], nextCursor: null }],
    })
    await screen.findByTestId("table-block-sync-r1-receive")
    await waitFor(() =>
      expect(screen.queryByTestId("table-block-sync-r1-receive-apply")).toBeNull(),
    )
  })
})

describe("a change that moved many rows at once", () => {
  const held = (id: string, batch: string) =>
    row(
      id,
      batch,
      sync({ state: "waiting_confirmation", changeSet: "cs1", applied: 0, desired: 120 }),
    )

  it("shows the owner what would move, and applies it on their word", async () => {
    const { post } = mount({
      table: { ...TABLE, myRole: "owner" },
      pages: [{ rows: [held("r1", "B1"), held("r2", "B2")], nextCursor: null }],
    })
    const banner = await screen.findByTestId("table-block-sync-bulk-cs1")
    expect(banner.textContent).toContain(
      "2 rows changed at once: stock moves only once you confirm.",
    )
    expect(screen.getByTestId("table-block-sync-bulk-row-r1").textContent).toBe("B1: 0 → 120")
    fireEvent.click(screen.getByTestId("table-block-sync-bulk-apply"))
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/dashboards/tables/t1/sync/confirm",
        { changeSet: "cs1", decision: "apply" },
        { suppressGlobalError: true },
      ),
    )
  })

  it("lets the owner skip it", async () => {
    const { post } = mount({
      table: { ...TABLE, myRole: "owner" },
      pages: [{ rows: [held("r1", "B1")], nextCursor: null }],
    })
    fireEvent.click(await screen.findByTestId("table-block-sync-bulk-skip"))
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/dashboards/tables/t1/sync/confirm",
        { changeSet: "cs1", decision: "skip" },
        { suppressGlobalError: true },
      ),
    )
  })

  it("tells anyone else it waits for the owner, with no buttons", async () => {
    mount({ pages: [{ rows: [held("r1", "B1")], nextCursor: null }] })
    const banner = await screen.findByTestId("table-block-sync-bulk-cs1")
    expect(banner.textContent).toContain("wait for the table owner's confirmation")
    expect(screen.queryByTestId("table-block-sync-bulk-apply")).toBeNull()
  })
})

describe("a held change past the grid's page (T5d)", () => {
  const heldRow = (i: number) => ({
    rowId: `r${i}`,
    ruleId: "receive",
    applied: 0,
    appliedDefects: 0,
    desired: 10 + i,
    desiredDefects: 0,
    cells: { batch: `B${i}` },
  })

  it("lists the whole change from the server, naming rows not on this page", async () => {
    mount({
      table: { ...TABLE, myRole: "owner" },
      pages: [
        {
          rows: [
            row(
              "r1",
              "B1",
              sync({ state: "waiting_confirmation", changeSet: "cs1", applied: 0, desired: 11 }),
            ),
          ],
          nextCursor: "p1",
        },
      ],
      held: {
        sets: [
          {
            changeSet: "cs1",
            count: 30,
            rows: Array.from({ length: 30 }, (_, i) => heldRow(i + 1)),
          },
        ],
      },
    })
    await waitFor(() =>
      expect(screen.getByTestId("table-block-sync-bulk-cs1").textContent).toContain(
        "30 rows changed at once",
      ),
    )
    // A row the grid's page does not hold is named from its own cells.
    expect(screen.getByTestId("table-block-sync-bulk-row-r7").textContent).toBe("B7: 0 → 17")
    expect(screen.getByTestId("table-block-sync-bulk-more-cs1").textContent).toBe("and 18 more")
  })

  it("shows a change whose rows are all on other pages", async () => {
    mount({
      table: { ...TABLE, myRole: "owner" },
      pages: [{ rows: [row("r1", "B1", sync({ applied: 5 }))], nextCursor: "p1" }],
      held: { sets: [{ changeSet: "cs2", count: 1, rows: [heldRow(40)] }] },
    })
    expect((await screen.findByTestId("table-block-sync-bulk-row-r40")).textContent).toBe(
      "B40: 0 → 50",
    )
  })
})

describe("a receipt to check (unknown)", () => {
  it("tells the owner where to check, and records their answer after a confirm", async () => {
    const { post } = mount({
      table: { ...TABLE, myRole: "owner" },
      pages: [{ rows: [row("r1", "B1", sync({ state: "unknown" }))], nextCursor: null }],
    })
    expect((await screen.findByTestId("table-block-sync-r1-receive-check")).textContent).toContain(
      "Check Shopify's history for this row",
    )
    expect(
      screen.getByTestId("table-block-sync-r1-receive-check-ref").getAttribute("href"),
    ).toContain("/tables/t1?row=r1")
    fireEvent.click(screen.getByTestId("table-block-sync-r1-receive-was-not-applied"))
    expect(screen.getByTestId("table-block-sync-r1-receive-resolve-confirm").textContent).toContain(
      "did not take it",
    )
    expect(post).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("table-block-sync-r1-receive-resolve-yes"))
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/dashboards/tables/t1/sync/resolve",
        { ruleId: "receive", rowId: "r1", outcome: "not_applied" },
        { suppressGlobalError: true },
      ),
    )
    expect((await screen.findByTestId("table-block-sync-r1-receive-said")).textContent).toBe(
      "Recorded.",
    )
  })

  it("lets the owner take back the answer before confirming", async () => {
    const { post } = mount({
      table: { ...TABLE, myRole: "owner" },
      pages: [{ rows: [row("r1", "B1", sync({ state: "unknown" }))], nextCursor: null }],
    })
    fireEvent.click(await screen.findByTestId("table-block-sync-r1-receive-was-applied"))
    fireEvent.click(screen.getByTestId("table-block-sync-r1-receive-resolve-cancel"))
    expect(screen.queryByTestId("table-block-sync-r1-receive-resolve-confirm")).toBeNull()
    expect(post).not.toHaveBeenCalled()
  })

  it("gives anyone else the explanation only", async () => {
    mount({
      pages: [{ rows: [row("r1", "B1", sync({ state: "unknown" }))], nextCursor: null }],
    })
    expect((await screen.findByTestId("table-block-sync-r1-receive-check-owner")).textContent).toBe(
      "The table's owner checks it and records the answer.",
    )
    expect(screen.queryByTestId("table-block-sync-r1-receive-was-applied")).toBeNull()
  })
})

describe("a rule column's editor", () => {
  it("says a change adjusts stock; another column's does not", async () => {
    mount({ pages: [{ rows: [row("r1", "B1", sync({ applied: 120 }))], nextCursor: null }] })
    fireEvent.click(await screen.findByTestId("table-block-edit-r1-delivered"))
    expect((await screen.findByTestId("table-block-sync-hint-r1-delivered")).textContent).toBe(
      "Changing this adjusts stock in Shopify.",
    )
    fireEvent.keyDown(screen.getByTestId("table-block-editor-r1-delivered"), { key: "Escape" })
    fireEvent.click(await screen.findByTestId("table-block-edit-r1-note"))
    await screen.findByTestId("table-block-editor-r1-note")
    expect(screen.queryByTestId("table-block-sync-hint-r1-note")).toBeNull()
  })
})

describe("a link to one row", () => {
  it("opens the page holding it, the row marked", async () => {
    const { get } = mount({
      focusRowId: "r9",
      pages: [
        { rows: [row("r1", "B1")], nextCursor: "p1" },
        { rows: [row("r9", "B9")], nextCursor: null },
      ],
    })
    const marked = await screen.findByTestId("table-block-row-r9")
    expect(marked.getAttribute("data-focused")).toBe("true")
    expect(screen.queryByTestId("table-block-row-r1")).toBeNull()
    expect(screen.getByTestId("table-block-page").textContent).toBe("Page 2")
    expect(get.mock.calls.some(([p]) => String(p).includes("cursor=p1"))).toBe(true)
  })

  it("says quietly when the row is not in the table any more", async () => {
    mount({ focusRowId: "gone", pages: [{ rows: [row("r1", "B1")], nextCursor: null }] })
    expect((await screen.findByTestId("table-block-focus-missing")).textContent).toBe(
      "The linked row is not in this table any more.",
    )
    expect(screen.getByTestId("table-block-row-r1").getAttribute("data-focused")).toBeNull()
  })
})
