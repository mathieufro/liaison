// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The shipment detail view (`views.detail.shipment`). The host's detail tab and the native app
// mount it with the shipment's id only, never a row: it threw "reading 'id'" on load and showed
// nothing. Pinned: it reads the row by id through `search`, renders it, and says so when the
// shipment is not there or the read failed.
import { cleanup, render, screen } from "@solidjs/testing-library"
import { afterEach, describe, expect, it, vi } from "vitest"

const calls = vi.hoisted(() => ({
  tools: [] as Array<{ name: string; args: unknown }>,
  rows: [] as unknown[],
  fail: null as string | null,
}))

vi.mock("@liaison/host", () => ({
  currentPath: () => "/detail/boxtal/shipment/x",
  fetchBlob: () => Promise.reject(new Error("framed: no fetch")),
  openFile: () => Promise.resolve(false),
  app: {
    trackOpenRecord: () => {},
    opensFiles: () => true,
    openFile: () => Promise.resolve(true),
    invokeTool: (name: string, args: unknown) => {
      calls.tools.push({ name, args })
      if (name === "search") {
        if (calls.fail) return Promise.reject(new Error(calls.fail))
        return Promise.resolve({ results: calls.rows, nextCursor: null, total: calls.rows.length })
      }
      if (name === "get_documents") return Promise.resolve({ documents: [] })
      return Promise.reject(new Error(`no ${name}`))
    },
  },
}))

const flush = () => new Promise((r) => setTimeout(r, 0))

const row = {
  id: "2611081522DHLE5ANCFR",
  title: "Client Bordeaux",
  attributes: {
    order_status: "CONFIRMED",
    tracking_status: "IN_TRANSIT",
    carrier: "DHLE",
    declared_value: 120,
    currency: "EUR",
    document_ref: null,
    tracking_number: "TRK-1",
  },
}

async function mountById(id: string) {
  const { ShipmentDetailPanel } = await import("./Shipments")
  render(() => <ShipmentDetailPanel id={id} />)
  for (let i = 0; i < 4; i++) await flush()
}

afterEach(() => {
  cleanup()
  calls.tools.length = 0
  calls.rows = []
  calls.fail = null
})

describe("shipment detail view: mounted with an id only", () => {
  it("reads the shipment by id through search and renders it", async () => {
    calls.rows = [row]
    await mountById(row.id)
    expect(calls.tools.find((c) => c.name === "search")?.args).toEqual({ id: row.id })
    expect(screen.getByTestId("boxtal-shipment-detail").textContent).toContain("Client Bordeaux")
    expect(screen.getByTestId("boxtal-detail-tracking-number").textContent).toBe("TRK-1")
  })

  it("says the shipment is not found when no row has the id", async () => {
    await mountById("missing")
    expect(screen.getByTestId("boxtal-shipment-detail-not-found").textContent).toContain("missing")
    expect(screen.queryByTestId("boxtal-shipment-detail")).toBeNull()
  })

  it("says why when the read fails", async () => {
    calls.fail = "boxtal is not connected"
    await mountById(row.id)
    expect(screen.getByTestId("boxtal-shipment-detail-error").textContent).toContain(
      "boxtal is not connected",
    )
  })

  it("uses the row it is handed without reading it again", async () => {
    const { ShipmentDetailPanel } = await import("./Shipments")
    render(() => <ShipmentDetailPanel shipment={row as never} />)
    for (let i = 0; i < 4; i++) await flush()
    expect(calls.tools.some((c) => c.name === "search")).toBe(false)
    expect(screen.getByTestId("boxtal-shipment-detail").textContent).toContain("Client Bordeaux")
  })

  it("a Boxtal row keeps the Boxtal body and never reads get_shipment (A46)", async () => {
    calls.rows = [row]
    await mountById(row.id)
    expect(screen.getByTestId("boxtal-shipment-detail")).toBeTruthy()
    expect(screen.queryByTestId("boxtal-dhl-detail")).toBeNull()
    expect(calls.tools.some((c) => c.name === "get_shipment")).toBe(false)
  })
})
