// SPDX-License-Identifier: FSL-1.1-ALv2
//
// T5d: a dashboard's read-only table block on a table with sync rules shows each row's sync
// badge, as the grid does: read-only for a viewer without the target's access, with Apply for
// one who holds it.
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { ApiClient } from "~/lib/api-client"
import { ApiContext } from "~/modules/shell/ApiContext"
import type { TableData } from "../dashboards-client"
import { TableBlock } from "./TableBlock"

const TOOL = "shopify:inventory_receive"

const DATA: TableData = {
  kind: "table",
  columns: [{ field: "batch", label: "Batch" }],
  rows: [{ batch: "B1" }, { batch: "B2" }],
  sync: {
    tableId: "t1",
    isOwner: false,
    tools: { receive: TOOL },
    rows: [
      [
        {
          ruleId: "receive",
          state: "waiting_scope",
          applied: 0,
          appliedDefects: 0,
          desired: 12,
          desiredDefects: 0,
          note: null,
        },
      ],
      null,
    ],
    rowIds: ["r1", "r2"],
  },
}

function mount(holds: boolean, data: TableData = DATA) {
  const get = vi.fn(async (path: string) => {
    if (path === "/dashboards/tables/sync-targets") {
      return {
        targets: [
          {
            tool: TOOL,
            app: "shopify",
            description: "Receive stock",
            links: ["product"],
            checked: true,
            holdsScopes: holds,
          },
        ],
      }
    }
    throw new Error(`unexpected GET ${path}`)
  })
  const post = vi.fn(async () => ({ queued: true }))
  const api = { get, post } as unknown as ApiClient
  render(() => (
    <ApiContext.Provider value={api}>
      <TableBlock data={data} />
    </ApiContext.Provider>
  ))
  return { get, post }
}

afterEach(cleanup)

describe("a read-only table block on a synced table", () => {
  it("shows each row's badge, with no Apply for a viewer without the access", async () => {
    mount(false)
    const badge = await screen.findByTestId("block-table-sync-0-receive")
    expect(badge.textContent).toBe("Waiting for access")
    expect(badge.getAttribute("data-state")).toBe("waiting_scope")
    await waitFor(() => expect(screen.queryByTestId("block-table-sync-0-receive-apply")).toBeNull())
    // A row no rule follows shows nothing.
    expect(screen.queryByTestId("block-table-sync-1-receive")).toBeNull()
  })

  it("offers Apply to a viewer holding the target's access, sent as them", async () => {
    const { post } = mount(true)
    fireEvent.click(await screen.findByTestId("block-table-sync-0-receive-apply"))
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/dashboards/tables/t1/sync/apply",
        { ruleId: "receive", rowId: "r1" },
        { suppressGlobalError: true },
      ),
    )
  })

  it("a table without sync rules reads no access and shows no sync column", async () => {
    const { get } = mount(true, { ...DATA, sync: undefined })
    await screen.findByTestId("block-table")
    expect(screen.queryByTestId("block-table-sync-0-receive")).toBeNull()
    expect(get).not.toHaveBeenCalled()
  })
})
