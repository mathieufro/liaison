// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Typing in the Documents search box keeps the box focused. Each committed query refetches the
// list; reading that resource through its accessor re-suspended the tab's <Suspense>, which
// pulled the whole view (the search box with it) out of the document while the read was in
// flight, so the caret was lost after every character. The list reads `.latest` instead: the
// previous rows stay on screen until the new ones arrive.
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { Suspense } from "solid-js"
import { afterEach, describe, expect, it, vi } from "vitest"

const ROW = {
  id: "i-1",
  type: "invoice",
  number: "F-2026-0001",
  status: "issued",
  payment_status: "unpaid",
  counterparty_name: "Client Example",
  currency: "EUR",
  grand_total_minor: "600000",
  issued_at: "2026-11-02 00:00:00+00",
  channel: "manual",
}

const pending: Array<(rows: unknown[]) => void> = []
let firstLoad = true

vi.mock("@liaison/host", () => ({
  hostLocale: () => "en",
  currentPath: () => "/invoicing/documents/all",
  navigate: () => {},
  onEntityChange: () => () => {},
  fetchBlob: async () => new Blob(),
  openFile: async () => false,
  app: {
    invokeTool: async () => {
      if (firstLoad) {
        firstLoad = false
        return [ROW]
      }
      // Later reads stay in flight until the test releases them.
      return new Promise<unknown[]>((resolve) => pending.push(resolve))
    },
  },
}))

const { InvoicingDocumentsList } = await import("./DocumentsList")

afterEach(() => {
  cleanup()
  pending.length = 0
  firstLoad = true
})

describe("the Documents search box", () => {
  it("keeps focus and the rows on screen while a typed query is fetched", async () => {
    render(() => (
      <Suspense fallback={<div data-testid="tab-suspended" />}>
        <InvoicingDocumentsList entityId="all" />
      </Suspense>
    ))
    await waitFor(() => expect(screen.getAllByTestId("invoicing-documents-row")).toHaveLength(1))
    const box = screen.getByTestId("invoicing-dashboard-search") as HTMLInputElement
    box.focus()
    fireEvent.input(box, { target: { value: "Cli" } })
    // The toolbar commits the query after its debounce; the refetch then stays in flight.
    await waitFor(() => expect(pending.length).toBeGreaterThan(0), { timeout: 2000 })
    expect(screen.queryByTestId("tab-suspended")).toBeNull()
    expect(box.isConnected).toBe(true)
    expect(document.activeElement).toBe(box)
    expect(screen.getAllByTestId("invoicing-documents-row")).toHaveLength(1)
    pending.shift()?.([ROW])
    await waitFor(() => expect(screen.getAllByTestId("invoicing-documents-row")).toHaveLength(1))
    expect(document.activeElement).toBe(box)
  })
})
