// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A backend whose label comes back with the create (`asyncLabel: false`) attaches it in the same
// call through `files_importAttachment` and never enters the asynchronous label path: no document
// poll, no approval parked on `awaiting_output`, no missing-label alert, no label OCR. Boxtal (an
// asynchronous label) still parks on `awaiting_output` while its label is not generated.
import { afterEach, describe, expect, it } from "bun:test"
import { checkMissingLabels, LABEL_MISSING_AFTER_MS } from "../label-missing"
import { sourceTrackingFromLabel } from "../label-tracking"
import { createShipment } from "../shipment"
import { boxtalFetch, CREATE_INPUT, fakeBackend, makeCtx, OUTCOME, rowsOf } from "./create-test-kit"
import { BackendsTestAccess } from "./index"
import type { BackendCapabilities, HostFetch } from "./types"

afterEach(() => BackendsTestAccess.reset())

const SYNC_LABEL: BackendCapabilities = {
  asyncLabel: false,
  pushTracking: false,
  cancel: false,
  pickup: true,
  paperlessTrade: true,
  ddp: true,
  insurance: true,
  returns: true,
}

const LABEL = {
  bytesBase64: "JVBERi0xLjQK",
  filename: "label-1234567890.pdf",
  mimeType: "application/pdf",
}

/** The host bridges the label path may touch, each recording its calls. */
function bridges() {
  const seen = {
    attachments: [] as Array<Record<string, unknown>>,
    fromUrl: 0,
    started: 0,
    awaiting: [] as Array<string | undefined>,
  }
  return {
    seen,
    extra: {
      files_importAttachment: async (argsJson: string) => {
        seen.attachments.push(JSON.parse(argsJson) as Record<string, unknown>)
        return JSON.stringify({ id: `file-${seen.attachments.length}` })
      },
      files_importFromUrl: async () => {
        seen.fromUrl++
        return JSON.stringify({ id: "file-from-url" })
      },
      approval_recordStarted: async () => {
        seen.started++
      },
      approval_recordAwaitingOutput: async (_tool: string, ref?: string) => {
        seen.awaiting.push(ref)
      },
    },
  }
}

describe("a synchronous-label backend", () => {
  it("attaches the label returned by create in the same call, and parks nothing", async () => {
    const listDocuments: string[] = []
    BackendsTestAccess.set([
      fakeBackend("dhl_express", [{ ...OUTCOME, label: [LABEL] }], [], {
        capabilities: SYNC_LABEL,
        listDocuments: async (_ctx, ref) => {
          listDocuments.push(ref.id)
          return []
        },
      }),
    ])
    const { seen, extra } = bridges()
    const { ctx, db } = makeCtx({ extra })
    const res = await createShipment(ctx, CREATE_INPUT)
    expect(res.error).toBeUndefined()
    const [row] = rowsOf(db)
    expect(res).toMatchObject({ label_file_id: "file-1" })
    expect(seen.attachments).toEqual([
      {
        targetApp: "shipping",
        targetEntityType: "shipment",
        targetEntityId: row?.id,
        filename: LABEL.filename,
        mimeType: LABEL.mimeType,
        bytesBase64: LABEL.bytesBase64,
      },
    ])
    expect(seen.fromUrl).toBe(0)
    expect(listDocuments).toEqual([])
    expect(seen.started).toBe(0)
    expect(seen.awaiting).toEqual([])
  })

  it("several labels are merged into one file, like the asynchronous path", async () => {
    const merges: unknown[] = []
    BackendsTestAccess.set([
      fakeBackend(
        "dhl_express",
        [{ ...OUTCOME, label: [LABEL, { ...LABEL, filename: "label-2.pdf" }] }],
        [],
        { capabilities: SYNC_LABEL },
      ),
    ])
    const { extra } = bridges()
    const { ctx } = makeCtx({ extra })
    const execute = ctx.executeTool
    ctx.executeTool = async (target, args) => {
      if (target !== "kernel:files_merge_pdfs") return execute(target, args)
      merges.push(args)
      return { status: "completed", result: { fileId: "file-merged" } }
    }
    const res = await createShipment(ctx, CREATE_INPUT)
    expect(res).toMatchObject({ label_file_id: "file-merged" })
    expect(merges).toEqual([{ file_ids: ["file-1", "file-2"], title: "label-CARRIER-1.pdf" }])
  })

  it("its rows raise no missing-label alert and are never read for a tracking number", async () => {
    BackendsTestAccess.set([fakeBackend("dhl_express", [], [], { capabilities: SYNC_LABEL })])
    const now = Date.parse("2026-12-15T12:00:00Z")
    const { ctx, db } = makeCtx()
    const fetches: string[] = []
    const fetch: HostFetch = async (url) => {
      fetches.push(url)
      return { status: 200, headers: {}, body: "" }
    }
    ctx.fetch = fetch
    const row = {
      id: "s-dhl",
      document_ref: "doc-9",
      link_state: "created",
      order_status: "PENDING",
      tracking_status: null,
      tracking_number: null,
      carrier_backend: "dhl_express",
      carrier_order_id: "CARRIER-9",
      boxtal_order_id: null,
      offer_code: "DHLE-ExpressWorldwide",
      created_at: new Date(now - 2 * LABEL_MISSING_AFTER_MS).toISOString(),
    }
    await db.insert("shipment", row)
    const result = await checkMissingLabels(ctx, { now })
    expect(result.missing).toBe(0)
    expect(db.__all("shipment").find((r) => r.id === "s-dhl")?.label_missing_alerted ?? false).toBe(
      false,
    )
    expect(
      await sourceTrackingFromLabel(ctx, row, { labelUrl: "https://label.example/1.pdf" }),
    ).toBeNull()
    expect(fetches).toEqual([])
  })
})

describe("a synchronous-label backend, gates on rows that carry an order id", () => {
  it("a label the host cannot attach is not parked on awaiting_output", async () => {
    const listDocuments: string[] = []
    BackendsTestAccess.set([
      fakeBackend("dhl_express", [{ ...OUTCOME, label: [LABEL] }], [], {
        capabilities: SYNC_LABEL,
        listDocuments: async (_ctx, ref) => {
          listDocuments.push(ref.id)
          return []
        },
      }),
    ])
    const { seen, extra } = bridges()
    const { files_importAttachment: _absent, ...withoutAttach } = extra
    const { ctx } = makeCtx({ extra: withoutAttach })
    const res = await createShipment(ctx, CREATE_INPUT)
    expect(res).toMatchObject({ label_file_id: null })
    expect(seen.started).toBe(0)
    expect(seen.awaiting).toEqual([])
    expect(listDocuments).toEqual([])
  })

  it("a row read with its order id (as get_shipment builds it) raises no alert and reads no label", async () => {
    const listDocuments: string[] = []
    BackendsTestAccess.set([
      fakeBackend("dhl_express", [], [], {
        capabilities: SYNC_LABEL,
        listDocuments: async (_ctx, ref) => {
          listDocuments.push(ref.id)
          return [{ url: "https://label.example/2.pdf", type: "LABEL", format: "PDF_A4" }]
        },
      }),
    ])
    const now = Date.parse("2026-12-15T12:00:00Z")
    const { ctx, db } = makeCtx()
    const fetches: string[] = []
    const fetch: HostFetch = async (url) => {
      fetches.push(url)
      return { status: 200, headers: {}, body: "" }
    }
    ctx.fetch = fetch
    const row = {
      id: "s-dhl",
      document_ref: "doc-9",
      link_state: "created",
      order_status: "PENDING",
      tracking_status: null,
      tracking_number: null,
      carrier_backend: "dhl_express",
      carrier_order_id: "CARRIER-9",
      boxtal_order_id: "CARRIER-9",
      offer_code: "FEDX-InternationalEconomy",
      created_at: new Date(now - 2 * LABEL_MISSING_AFTER_MS).toISOString(),
    }
    await db.insert("shipment", row)
    const result = await checkMissingLabels(ctx, { now })
    expect(result.missing).toBe(0)
    expect(
      await sourceTrackingFromLabel(ctx, row, { labelUrl: "https://label.example/1.pdf" }),
    ).toBeNull()
    expect(await sourceTrackingFromLabel(ctx, row)).toBeNull()
    expect(listDocuments).toEqual([])
    expect(fetches).toEqual([])
  })
})

describe("Boxtal (asynchronous label) control", () => {
  it("parks on awaiting_output while the label is not generated", async () => {
    const { fetch } = boxtalFetch([])
    const { seen, extra } = bridges()
    const { ctx } = makeCtx({ fetch, extra })
    const res = await createShipment(ctx, CREATE_INPUT)
    expect(res).toMatchObject({ boxtal_order_id: "ord-1", label_file_id: null })
    expect(seen.attachments).toEqual([])
    expect(seen.started).toBe(1)
    expect(seen.awaiting).toHaveLength(1)
  })
})
