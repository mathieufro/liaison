// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A table's sync rules in its Settings: read by everyone as one sentence each, changed by the
// owner only. The form offers the columns that fit each field and says what is missing; every
// save is previewed by the server first, whose refusal reads with the column labels; an edit of
// a live rule asks how it continues, showing the rows that would move, before anything is saved.
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { ApiClient } from "~/lib/api-client"
import { ApiError } from "~/lib/api-error"
import { ApiContext } from "~/modules/shell/ApiContext"
import type { TableInfo, TableSyncPreview } from "./dashboards-client"
import { SyncRulesSettings } from "./SyncRulesSettings"

afterEach(cleanup)

const TOOL = "shopify:inventory_receive"

const RULE = {
  id: "receive",
  enabled: true,
  when: { column: "status", in: ["arrived"] },
  qty: { column: "delivered", minus: "defects" },
  target: { link: "product", tool: TOOL },
  authorId: "u-owner",
  enabledAt: "2026-12-01T08:00:00Z",
}

const TABLE: TableInfo = {
  id: "t1",
  name: "Arrivals",
  columns: [
    { key: "batch", label: "Batch", type: "text" },
    { key: "status", label: "Status", type: "choice", choices: ["ordered", "arrived"] },
    { key: "delivered", label: "Delivered", type: "number" },
    { key: "defects", label: "Defects", type: "number" },
    {
      key: "product",
      label: "Product",
      type: "link",
      linkTo: { app: "shopify", entityType: "product" },
    },
  ],
  agentWritesNeedApproval: false,
  orgAccess: "viewer",
  myRole: "owner",
  rowCount: 2,
  version: 5,
  updatedAt: "2026-12-01T08:00:00Z",
  droppedKeys: [],
  syncRules: [],
}

function mount(opts: {
  table?: TableInfo
  holds?: boolean
  preview?: (rules: unknown[]) => TableSyncPreview[] | Promise<TableSyncPreview[]>
}) {
  const table = opts.table ?? TABLE
  const onChanged = vi.fn()
  const get = vi.fn(async (path: string) => {
    if (path === "/dashboards/tables/t1") return { ...table, version: table.version + 1 }
    if (path === "/dashboards/tables/sync-targets") {
      return {
        targets: [
          {
            tool: TOOL,
            app: "shopify",
            description: "Receive stock",
            links: ["product"],
            checked: true,
            holdsScopes: opts.holds ?? true,
          },
        ],
      }
    }
    if (path.startsWith("/dashboards/tables/t1/rows?")) {
      return {
        rows: [
          {
            id: "r1",
            cells: { batch: "B-12" },
            version: 1,
            updatedAt: "2026-12-01T08:00:00Z",
            updatedBy: { type: "user", id: "u1", label: "Nico" },
          },
        ],
        nextCursor: null,
      }
    }
    throw new Error(`unexpected GET ${path}`)
  })
  const post = vi.fn(async (_path: string, body: { rules: unknown[] }) => ({
    rules: opts.preview ? await opts.preview(body.rules) : [],
  }))
  const put = vi.fn(async (_path: string, _body: unknown, _init?: unknown) => ({
    syncRules: [],
    version: table.version + 1,
  }))
  const api = { get, post, put } as unknown as ApiClient
  render(() => (
    <ApiContext.Provider value={api}>
      <SyncRulesSettings table={table} onChanged={onChanged} />
    </ApiContext.Provider>
  ))
  return { get, post, put, onChanged }
}

describe("sync rules, read", () => {
  it("say what each rule does in one sentence; only the owner changes them", () => {
    mount({ table: { ...TABLE, myRole: "editor", syncRules: [RULE] } })
    expect(screen.getByTestId("table-sync-rule-receive").textContent).toContain(
      "When “Status” is arrived, “Delivered” minus “Defects” goes to Shopify: inventory receive, for the item in “Product”.",
    )
    expect(screen.getByTestId("table-sync-rules-owner-only")).toBeTruthy()
    expect(screen.queryByTestId("table-sync-add")).toBeNull()
    expect(screen.queryByTestId("table-sync-rule-edit-receive")).toBeNull()
  })

  it("say a paused rule's reason and how to resume it", () => {
    mount({
      table: {
        ...TABLE,
        syncRules: [{ ...RULE, suspended: { reason: "the column Status changed", at: "x" } }],
      },
    })
    expect(screen.getByTestId("table-sync-rule-suspended-receive").textContent).toBe(
      "Paused: the column Status changed. Save the rule again to choose how it continues.",
    )
  })
})

describe("a new sync rule", () => {
  it("says in plain words what is missing before asking the server", async () => {
    const { post } = mount({})
    fireEvent.click(screen.getByTestId("table-sync-add"))
    // One target here: it is chosen for the owner.
    await waitFor(() =>
      expect((screen.getByTestId("table-sync-target") as HTMLSelectElement).value).toBe(TOOL),
    )
    fireEvent.click(screen.getByTestId("table-sync-save"))
    expect(screen.getByTestId("table-sync-error").textContent).toBe("Tick at least one value.")
    expect(post).not.toHaveBeenCalled()
  })

  it("is previewed, then saved with only the fields the owner writes", async () => {
    const { post, put, onChanged } = mount({
      preview: () => [{ ruleId: "rnew", change: "enable", rows: [] }],
    })
    fireEvent.click(screen.getByTestId("table-sync-add"))
    fireEvent.click(await screen.findByTestId("table-sync-value-arrived"))
    fireEvent.change(screen.getByTestId("table-sync-minus"), { target: { value: "defects" } })
    await waitFor(() =>
      expect((screen.getByTestId("table-sync-target") as HTMLSelectElement).value).toBe(TOOL),
    )
    fireEvent.click(screen.getByTestId("table-sync-save"))
    const sent = {
      enabled: true,
      when: { column: "status", in: ["arrived"] },
      qty: { column: "delivered", minus: "defects" },
      target: { link: "product", tool: TOOL },
    }
    await waitFor(() => expect(put).toHaveBeenCalled())
    expect(post.mock.calls[0]?.[0]).toBe("/dashboards/tables/t1/sync-rules/preview")
    expect(post.mock.calls[0]?.[1]).toEqual({ rules: [sent] })
    expect(put.mock.calls[0]).toEqual([
      "/dashboards/tables/t1/sync-rules",
      { ifVersion: 5, rules: [sent] },
      { suppressGlobalError: true },
    ])
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(screen.queryByTestId("table-sync-form")).toBeNull()
  })

  it("shows the server's refusal with the columns' labels", async () => {
    const { put } = mount({
      preview: () => {
        throw new ApiError(
          "rule 1: target.link: 'product' must link a shopify record",
          400,
          "invalid_request",
        )
      },
    })
    fireEvent.click(screen.getByTestId("table-sync-add"))
    fireEvent.click(await screen.findByTestId("table-sync-value-arrived"))
    await waitFor(() =>
      expect((screen.getByTestId("table-sync-target") as HTMLSelectElement).value).toBe(TOOL),
    )
    fireEvent.click(screen.getByTestId("table-sync-save"))
    expect((await screen.findByTestId("table-sync-error")).textContent).toBe(
      "Not saved: “Product” must link a shopify record",
    )
    expect(put).not.toHaveBeenCalled()
  })

  it("warns before saving when the owner lacks the target's access", async () => {
    mount({ holds: false })
    fireEvent.click(screen.getByTestId("table-sync-add"))
    expect((await screen.findByTestId("table-sync-no-scopes")).textContent).toContain(
      "You do not hold the access Shopify: inventory receive needs",
    )
  })
})

describe("editing a live rule", () => {
  it("asks how it continues, with the rows that would move, then saves that choice", async () => {
    const { put } = mount({
      table: { ...TABLE, syncRules: [RULE] },
      preview: () => [
        {
          ruleId: "receive",
          change: "edit",
          rows: [
            {
              rowId: "r1",
              applied: { qty: 117, defects: 3, link: "gid://p/1" },
              desired: { qty: 120, defects: 0, link: "gid://p/1" },
            },
          ],
        },
      ],
    })
    fireEvent.click(screen.getByTestId("table-sync-rule-edit-receive"))
    fireEvent.change(await screen.findByTestId("table-sync-minus"), { target: { value: "" } })
    fireEvent.click(screen.getByTestId("table-sync-save"))
    await screen.findByTestId("table-sync-mode")
    expect(put).not.toHaveBeenCalled()
    expect(screen.getByTestId("table-sync-preview-row-r1").textContent).toBe("B-12: 117 (−3) → 120")
    fireEvent.click(screen.getByTestId("table-sync-mode-difference"))
    fireEvent.click(screen.getByTestId("table-sync-mode-save"))
    await waitFor(() => expect(put).toHaveBeenCalled())
    expect(put.mock.calls[0]?.[1]).toEqual({
      ifVersion: 5,
      rules: [
        {
          id: "receive",
          enabled: true,
          when: { column: "status", in: ["arrived"] },
          qty: { column: "delivered" },
          target: { link: "product", tool: TOOL },
        },
      ],
      modes: { receive: "apply_difference" },
    })
  })

  it("turns a rule off without asking (nothing moves), and removes one after a confirm", async () => {
    const { put } = mount({
      table: { ...TABLE, syncRules: [RULE] },
      preview: (rules) =>
        rules.length ? [{ ruleId: "receive", change: "disable", rows: [] }] : [],
    })
    fireEvent.click(screen.getByTestId("table-sync-rule-toggle-receive"))
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
    expect(put.mock.calls[0]?.[1]).toMatchObject({ rules: [{ id: "receive", enabled: false }] })
    fireEvent.click(screen.getByTestId("table-sync-rule-remove-receive"))
    fireEvent.click(await screen.findByTestId("table-sync-remove-dialog-confirm"))
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2))
    expect(put.mock.calls[1]?.[1]).toEqual({ ifVersion: 5, rules: [] })
  })
})
