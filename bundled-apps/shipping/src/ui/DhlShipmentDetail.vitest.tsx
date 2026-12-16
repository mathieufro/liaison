// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The DHL shipment detail: a DHL row
// opens the DHL pane, never the Boxtal body; one get_shipment read per open (the tracking call
// rides in it); no Boxtal-only state; "No DHL scan yet" before the first scan; the paused and
// connection-missing reasons; void copy honest (no refund); no 1970 or NaN; the action row is
// the first child of the pane. Dock coverage of the actions is Playwright's. Synthetic data.
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const calls = vi.hoisted(() => ({
  tools: [] as Array<{ name: string; args: unknown }>,
  view: {} as Record<string, unknown>,
  status: "IN_TRANSIT" as string | null,
  documents: { files: [] as Array<{ kind: string; file_id: string }> },
  cancelAnswer: { status: "pending_approval" } as Record<string, unknown>,
  claimAnswer: { status: "pending_approval" } as Record<string, unknown>,
  locale: "en",
}))

vi.mock("@liaison/host", () => ({
  currentPath: () => "/shipping/shipments",
  hostLocale: () => calls.locale,
  fetchBlob: () => Promise.reject(new Error("framed: no fetch")),
  openFile: () => Promise.resolve(false),
  app: {
    trackOpenRecord: () => {},
    opensFiles: () => true,
    openFile: () => Promise.resolve(true),
    invokeTool: (name: string, args: unknown) => {
      calls.tools.push({ name, args })
      if (name === "get_shipment") {
        return Promise.resolve({
          id: "row-1",
          order_status: "CONFIRMED",
          tracking_status: calls.status,
          carrier: calls.view,
        })
      }
      if (name === "search") {
        return Promise.resolve({ results: [{ ...DHL_HIT }], nextCursor: null, total: 1 })
      }
      if (name === "get_documents") return Promise.resolve({ documents: [], ...calls.documents })
      if (name === "cancel_shipment") return Promise.resolve({ ...calls.cancelAnswer })
      if (name === "claim_open") return Promise.resolve({ ...calls.claimAnswer })
      return Promise.reject(new Error(`no ${name}`))
    },
  },
}))

const DHL_HIT = {
  id: "row-1",
  title: "Acme Corp",
  attributes: {
    recipient: "Acme Corp",
    order_status: "CONFIRMED",
    tracking_status: "IN_TRANSIT",
    tracking_number: "1103733901",
    carrier: "DHL Express",
    declared_value: 500,
    currency: "EUR",
    documents: [],
    carrier_backend: "dhl_express",
  },
}

const flush = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0))
}

const AWB = "1103733901"

const BASE_VIEW = {
  seller: "dhl_express",
  service: "Express Worldwide",
  awb: AWB,
  tracking_url: `https://www.dhl.com/global-en/home/tracking/tracking-express.html?tracking-id=${AWB}`,
  pieces: [
    { id: "JD014600003828296413", dims: { length: 30, width: 20, height: 10 }, weight: 1.2 },
  ],
  documents: [{ kind: "label", file_id: "file-l1" }],
  customs: { electronic: true },
  terms: { incoterm: "DDP", insured_value: { value: 500, currency: "EUR" } },
  pickup: { state: "booked", date: "2026-12-16", dcn: "PRG201220123456" },
  warnings: ["Remote area surcharge"],
  last_checked_at: "2026-12-16T08:00:00.000Z",
  next_check_at: "2026-12-16T10:00:00.000Z",
  label_void: false,
  label_missing_reason: null,
  waybill_missing: false,
  connection_missing: false,
  tracking_paused_until: null,
  events: [
    { status: "IN_TRANSIT", at: "2026-12-16T06:30:00+01:00", label: "Arrived at DHL facility" },
    { status: "SHIPPED", at: "2026-12-15T10:00:00+01:00", label: "Shipment picked up" },
  ],
}

const DHL_ROW = {
  id: "row-1",
  title: "Acme Corp",
  attributes: {
    order_status: "CONFIRMED",
    tracking_status: "IN_TRANSIT",
    carrier: "DHL Express",
    declared_value: 500,
    currency: "EUR",
    document_ref: "doc-1",
    document_number: "F-2026-0042",
    tracking_number: AWB,
    carrier_backend: "dhl_express",
  },
}

async function mount() {
  const { ShipmentDetailPanel } = await import("./Shipments")
  render(() => <ShipmentDetailPanel shipment={DHL_ROW} />)
  await flush()
}

const pane = () => screen.getByTestId("boxtal-dhl-detail")
const reads = () => calls.tools.filter((c) => c.name === "get_shipment")

beforeEach(() => {
  calls.view = { ...BASE_VIEW }
  calls.status = "IN_TRANSIT"
  calls.documents = { files: [] }
  calls.cancelAnswer = { status: "pending_approval" }
  calls.claimAnswer = { status: "pending_approval" }
  calls.locale = "en"
})
afterEach(() => {
  cleanup()
  calls.tools.length = 0
})

describe("DhlShipmentDetail", () => {
  it("a DHL row opens the DHL pane, not the Boxtal body", async () => {
    await mount()
    expect(pane()).toBeTruthy()
    expect(screen.queryByTestId("boxtal-shipment-detail")).toBeNull()
    expect(screen.getByTestId("boxtal-dhl-mark").textContent).toBe("DHL Express")
    expect(screen.getByTestId("boxtal-dhl-seller").textContent).toBe("direct")
    expect(screen.getByTestId("boxtal-dhl-service").textContent).toBe("Express Worldwide")
    expect(screen.getByTestId("boxtal-dhl-awb").textContent).toBe(AWB)
  })

  it("DHL's all-caps product name reads title-cased, the raw name on the tooltip", async () => {
    calls.view = { ...BASE_VIEW, service: "EXPRESS WORLDWIDE EU" }
    await mount()
    const service = screen.getByTestId("boxtal-dhl-service")
    expect(service.textContent).toBe("Express Worldwide EU")
    expect(service.getAttribute("title")).toBe("EXPRESS WORLDWIDE EU")
  })

  it("no Boxtal-only state, no account number, no refund", async () => {
    await mount()
    const text = pane().textContent ?? ""
    for (const banned of [
      "Label on its way",
      "Label generating",
      "Check documents",
      "Boxtal",
      "Content category",
      "Cancelled at DHL",
    ]) {
      expect(text).not.toContain(banned)
    }
    expect(text.toLowerCase()).not.toContain("refund")
    expect(text).not.toContain("123456789")
  })

  it("one get_shipment read per open, none on re-render, no separate track call", async () => {
    await mount()
    expect(reads()).toEqual([{ name: "get_shipment", args: { id: "row-1" } }])
    fireEvent.click(screen.getByTestId("boxtal-dhl-claim"))
    fireEvent.click(screen.getByTestId("boxtal-dhl-claim"))
    await flush()
    expect(reads()).toHaveLength(1)
    expect(calls.tools.some((c) => c.name === "track")).toBe(false)
  })

  it("the action row is the first child of the pane", async () => {
    await mount()
    expect(pane().firstElementChild?.getAttribute("data-testid")).toBe("boxtal-dhl-actions")
    expect(screen.getByTestId("boxtal-dhl-cancel").textContent).toBe("Void label")
  })

  it("timeline newest first, last and next check stated", async () => {
    await mount()
    expect(screen.getByTestId("boxtal-dhl-event-0").textContent).toContain(
      "Arrived at DHL facility",
    )
    expect(screen.getByTestId("boxtal-dhl-event-1").textContent).toContain("Shipment picked up")
    expect(screen.getByTestId("boxtal-dhl-checked").textContent).toMatch(
      /^Last checked .+, next check about .+$/,
    )
  })

  it("no events -> No DHL scan yet", async () => {
    calls.view = { ...BASE_VIEW, events: [] }
    await mount()
    expect(screen.getByTestId("boxtal-dhl-no-scan").textContent).toBe("No DHL scan yet")
  })

  it("the daily allowance used -> tracking paused until 00:00 UTC", async () => {
    calls.view = { ...BASE_VIEW, events: [], tracking_paused_until: "2026-12-17T00:00:00.000Z" }
    await mount()
    expect(screen.getByTestId("boxtal-dhl-paused").textContent).toBe(
      "Tracking paused until 00:00 UTC (daily DHL allowance used)",
    )
  })

  it("the DHL connection gone -> tracking paused, said so", async () => {
    calls.view = { ...BASE_VIEW, events: [], connection_missing: true }
    await mount()
    expect(screen.getByTestId("boxtal-dhl-connection-missing").textContent).toBe(
      "DHL connection missing: tracking paused",
    )
  })

  it("customs, DDP and pickup in words", async () => {
    await mount()
    expect(screen.getByTestId("boxtal-dhl-customs").textContent).toContain(
      "Sent electronically (Paperless Trade)",
    )
    expect(screen.getByTestId("boxtal-dhl-incoterm").textContent).toContain(
      "Duties billed to your DHL account",
    )
    expect(screen.getByTestId("boxtal-dhl-insurance").textContent).toContain("Insured for")
    expect(screen.getByTestId("boxtal-dhl-pickup").textContent).toContain("(ref PRG201220123456)")
  })

  it("Paperless Trade refused -> paper copies with the reason", async () => {
    calls.view = {
      ...BASE_VIEW,
      customs: {
        electronic: false,
        paper_copies: 3,
        reason: "DHL did not take the invoice electronically on this lane",
      },
    }
    await mount()
    const line = screen.getByTestId("boxtal-dhl-customs").textContent ?? ""
    expect(line).toContain("Paper copies required: 3 in the print pack")
    expect(line).toContain("DHL did not take the invoice electronically on this lane")
  })

  it("voided -> the honest copy, no refund, no void action", async () => {
    calls.view = { ...BASE_VIEW, label_void: true }
    calls.status = "CANCELLED"
    await mount()
    const notice = screen.getByTestId("boxtal-dhl-void").textContent ?? ""
    expect(notice).toBe(
      "Voided in Liaison. Destroy the printed label. DHL bills per your contract for labels that were not used.",
    )
    expect((pane().textContent ?? "").toLowerCase()).not.toContain("refund")
    expect(screen.queryByTestId("boxtal-dhl-cancel")).toBeNull()
  })

  it("Void label asks first, then sends cancel_shipment and says it waits for approval", async () => {
    await mount()
    fireEvent.click(screen.getByTestId("boxtal-dhl-cancel"))
    await flush()
    expect(calls.tools.some((c) => c.name === "cancel_shipment")).toBe(false)
    fireEvent.click(screen.getByTestId("confirm-dialog-confirm-btn"))
    await flush()
    expect(calls.tools.find((c) => c.name === "cancel_shipment")?.args).toEqual({ id: "row-1" })
    expect(screen.getByTestId("boxtal-dhl-note").textContent).toContain("Sent for approval")
  })

  it("no label from DHL -> void and re-create", async () => {
    calls.view = { ...BASE_VIEW, documents: [] }
    await mount()
    expect(screen.getByTestId("boxtal-dhl-no-label").textContent).toBe(
      "DHL returned no label: void and re-create",
    )
  })

  it("an imported row without a label says to print it from MyDHL+, not to void it", async () => {
    calls.view = {
      ...BASE_VIEW,
      documents: [],
      label_missing_reason:
        "DHL Express does not serve a shipment's label again: the label is not retrievable, print it from MyDHL+",
    }
    await mount()
    expect(screen.getByTestId("boxtal-dhl-no-label").textContent).toBe(
      "Not retrievable from DHL: print it from MyDHL+",
    )
  })

  it("Re-fetch waybill only when it is missing; it calls get_documents then reads again", async () => {
    await mount()
    expect(screen.queryByTestId("boxtal-dhl-refetch-waybill")).toBeNull()
    cleanup()
    calls.tools.length = 0
    calls.view = { ...BASE_VIEW, waybill_missing: true }
    calls.documents = { files: [{ kind: "waybill", file_id: "file-w1" }] }
    await mount()
    fireEvent.click(screen.getByTestId("boxtal-dhl-refetch-waybill"))
    await flush()
    expect(calls.tools.find((c) => c.name === "get_documents")?.args).toEqual({ id: "row-1" })
    expect(reads()).toHaveLength(2)
  })

  it("Copy confirms with Copied; the tracking link opens a new tab", async () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
    await mount()
    fireEvent.click(screen.getByTestId("boxtal-dhl-awb-copy"))
    await flush()
    expect(writeText).toHaveBeenCalledWith(AWB)
    expect(screen.getByTestId("boxtal-dhl-awb-copy").textContent).toBe("Copied")
    const link = screen.getByTestId("boxtal-dhl-tracking-link")
    expect(link.getAttribute("target")).toBe("_blank")
    expect(link.getAttribute("rel")).toContain("noopener")
  })

  it("no 1970, no NaN, no Invalid Date for missing or bad times", async () => {
    calls.view = {
      ...BASE_VIEW,
      last_checked_at: "not a date",
      next_check_at: null,
      events: [{ status: "IN_TRANSIT", at: null, label: "Scan" }],
      pickup: { state: "booked" },
    }
    await mount()
    const text = pane().textContent ?? ""
    expect(text).not.toMatch(/1970|NaN|Invalid/)
  })

  it("the invoicing tab opens a DHL label by its stored file, never import_label_document", async () => {
    calls.documents = { files: [{ kind: "label", file_id: "file-l1" }] }
    const { BoxtalShipmentTab } = await import("./BoxtalShipmentTab")
    render(() => <BoxtalShipmentTab entityId="doc-1" />)
    await flush()
    fireEvent.click(screen.getByTestId("boxtal-tab-carrier-label"))
    await flush()
    expect(calls.tools.find((c) => c.name === "get_documents")?.args).toEqual({ id: "row-1" })
    expect(calls.tools.some((c) => c.name === "import_label_document")).toBe(false)
    expect(screen.queryByTestId("boxtal-tab-carrier-document-error")).toBeNull()
  })
})

describe("the DHL pane after review fixes", () => {
  it("a direct void reads the row again: the void notice shows and Void label goes", async () => {
    calls.cancelAnswer = { status: "cancelled" }
    await mount()
    expect(reads()).toHaveLength(1)
    fireEvent.click(screen.getByTestId("boxtal-dhl-cancel"))
    await flush()
    calls.view = { ...BASE_VIEW, label_void: true }
    calls.status = "CANCELLED"
    fireEvent.click(screen.getByTestId("confirm-dialog-confirm-btn"))
    await flush(10)
    expect(reads()).toHaveLength(2)
    expect(screen.getByTestId("boxtal-dhl-void").textContent).toContain("Destroy the printed label")
    expect(screen.queryByTestId("boxtal-dhl-cancel")).toBeNull()
  })

  it("a void waiting for approval: no second void and no claim offered", async () => {
    await mount()
    fireEvent.click(screen.getByTestId("boxtal-dhl-cancel"))
    await flush()
    fireEvent.click(screen.getByTestId("confirm-dialog-confirm-btn"))
    await flush()
    expect(screen.queryByTestId("boxtal-dhl-cancel")).toBeNull()
    expect(screen.queryByTestId("boxtal-dhl-claim")).toBeNull()
  })

  it("a scan time with no offset reads as the location's local time, unconverted", async () => {
    calls.view = {
      ...BASE_VIEW,
      events: [
        { status: "IN_TRANSIT", at: "2026-12-16T06:30:00", label: "Arrived at DHL facility" },
      ],
    }
    await mount()
    const line = screen.getByTestId("boxtal-dhl-event-0").textContent ?? ""
    expect(line).toContain("local time")
    expect(line).toMatch(/06:30/)
    expect(line).not.toContain("ago")
  })
})

describe("a DHL claim", () => {
  it("sent for approval says the operator files it with DHL Express", async () => {
    await mount()
    fireEvent.click(screen.getByTestId("boxtal-dhl-claim"))
    await flush()
    fireEvent.input(screen.getByTestId("boxtal-dhl-claim-amount"), { target: { value: "120" } })
    fireEvent.submit(screen.getByTestId("boxtal-dhl-claim-form"))
    await flush()
    expect(calls.tools.find((c) => c.name === "claim_open")?.args).toMatchObject({
      shipment_id: "row-1",
      amount: 120,
    })
    expect(screen.getByTestId("boxtal-dhl-note").textContent).toBe(
      "Claim sent for approval. Once approved it is recorded in Liaison, and you file it with DHL Express.",
    )
  })
  it("recorded: the filing guide reads in the reader's language, with the waybill", async () => {
    calls.locale = "fr"
    calls.claimAnswer = {
      status: "recorded",
      filing_guide:
        "File this claim with DHL Express customer service, quoting waybill 1103733901.",
    }
    await mount()
    fireEvent.click(screen.getByTestId("boxtal-dhl-claim"))
    await flush()
    fireEvent.input(screen.getByTestId("boxtal-dhl-claim-amount"), { target: { value: "120" } })
    fireEvent.submit(screen.getByTestId("boxtal-dhl-claim-form"))
    await flush()
    const note = screen.getByTestId("boxtal-dhl-note").textContent ?? ""
    expect(note).toContain("Réclamation enregistrée dans Liaison.")
    expect(note).toContain("service client DHL Express")
    expect(note).toContain("1103733901")
    expect(note).not.toContain("File this claim")
  })
})

describe("server-worded text reads in French", () => {
  it("an imported DHL row's waybill title and the import outcomes", async () => {
    calls.locale = "fr"
    const { shipmentTitle, importRowMessage } = await import("./Shipments")
    const dhlAttrs = { ...DHL_ROW.attributes }
    expect(shipmentTitle({ title: `Waybill ${AWB}`, attributes: dhlAttrs })).toBe(
      `Lettre de transport ${AWB}`,
    )
    // A Boxtal row's title is a name: as it is, even one that reads like a waybill.
    const { carrier_backend: _, ...boxtalAttrs } = dhlAttrs
    expect(shipmentTitle({ title: "Waybill 1", attributes: boxtalAttrs })).toBe("Waybill 1")
    expect(
      importRowMessage({
        outcome: "exists",
        message: "already in Liaison, bought through Boxtal: Boxtal follows its tracking",
      }),
    ).toBe("déjà dans Liaison, acheté via Boxtal : Boxtal en assure le suivi")
    expect(
      importRowMessage({
        outcome: "not_found",
        message: "DHL Express does not know this waybill number.",
      }),
    ).toBe("DHL Express ne connaît pas ce numéro de lettre de transport.")
    expect(importRowMessage({ outcome: "error", message: "HTTP 500 from DHL" })).toBe(
      "HTTP 500 from DHL",
    )
  })
})
