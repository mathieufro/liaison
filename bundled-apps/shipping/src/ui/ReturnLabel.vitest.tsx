// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The Returns tab's "Download label". It rendered with no handler, so a click did nothing. Pinned:
// it asks print_pack for the return parcel's upright label and hands the file to the host (the
// framed screen has no network of its own); a missing label says why on the row.
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library"
import { createResource } from "solid-js"
import { afterEach, describe, expect, it, vi } from "vitest"

const calls = vi.hoisted(() => ({
  tools: [] as Array<{ name: string; args: unknown }>,
  opened: [] as string[],
  label: "f-return-label" as string | null,
}))

vi.mock("@liaison/host", () => ({
  currentPath: () => "/shipping/returns",
  fetchBlob: () => Promise.reject(new Error("framed: no fetch")),
  openFile: () => Promise.resolve(false),
  app: {
    createResource: (fetcher: () => Promise<unknown>) => createResource(fetcher),
    opensFiles: () => true,
    openFile: (fileId: string) => {
      calls.opened.push(fileId)
      return Promise.resolve(true)
    },
    invokeTool: (name: string, args: unknown) => {
      calls.tools.push({ name, args })
      if (name === "returns_list") {
        return Promise.resolve({
          rows: [
            {
              id: "ret-1",
              customer: "Returning customer",
              reason: "Repair",
              proforma_ref: null,
              proforma_number: null,
              order_status: "CONFIRMED",
              tracking_status: null,
              label_ready: true,
              created_by: "user",
              requested_at: null,
              order_name: null,
              order_created_at: null,
              category: null,
              items: 1,
              products: null,
              weight: 1,
              package_count: 1,
              parcels: [],
            },
          ],
        })
      }
      if (name === "print_pack") {
        return Promise.resolve(
          calls.label
            ? { label: { file_id: calls.label, filename: "label.pdf" } }
            : { label: null, label_error: "Boxtal has not served the label yet." },
        )
      }
      return Promise.reject(new Error(`no ${name}`))
    },
  },
}))

const flush = () => new Promise((r) => setTimeout(r, 0))

async function mount() {
  const { Returns } = await import("./Returns")
  render(() => <Returns />)
  for (let i = 0; i < 4; i++) await flush()
}

afterEach(() => {
  cleanup()
  calls.tools.length = 0
  calls.opened.length = 0
  calls.label = "f-return-label"
})

describe("returns: Download label", () => {
  it("opens the return parcel's label through the host", async () => {
    await mount()
    fireEvent.click(screen.getByTestId("boxtal-return-label-ret-1"))
    for (let i = 0; i < 4; i++) await flush()
    expect(calls.tools.find((c) => c.name === "print_pack")?.args).toEqual({
      shipment_id: "ret-1",
    })
    expect(calls.opened).toEqual(["f-return-label"])
  })

  it("says why on the row when the label is not there yet", async () => {
    calls.label = null
    await mount()
    fireEvent.click(screen.getByTestId("boxtal-return-label-ret-1"))
    for (let i = 0; i < 4; i++) await flush()
    expect(calls.opened).toEqual([])
    expect(screen.getByTestId("boxtal-return-label-error-ret-1").textContent).toContain(
      "not served the label yet",
    )
  })
})
