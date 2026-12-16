// SPDX-License-Identifier: FSL-1.1-ALv2
//
// import_shipments — pull existing Boxtal orders into the local `shipment`
// table by their Boxtal order id.
//
// WHY per-id and not a backfill: Boxtal's API (v3 AND legacy v1) has NO
// endpoint that lists or searches an account's shipping orders — the only
// reads are GET shipping-order/{id} (+ /tracking, /shipping-document), and
// webhook subscriptions only fire for orders created through the same API
// application. An account's web-UI order history is therefore unreachable by
// API; the honest capability is "import the orders you can name", not "sync
// everything". The notice on the result states this so an agent never
// promises a full backfill.
//
// LOCAL-ONLY writes: this tool creates/updates rows in the app's own table —
// it never creates anything at Boxtal — so it is ungated (unlike
// create_shipment). Document descriptors are stored url-stripped ({type,
// format} only), same discipline as the webhook/link store; signed URLs are
// always re-minted on read via get_documents.

import { backendById, backendsFor } from "./backends/index"
import type { NormalizedOrder, NormalizedTracking, ShippingDocument } from "./backends/types"
import type { BoxtalToolCtx } from "./ctx"
import { carrierDetailsOf, mergeCarrierDetails } from "./link-store"
import { settingsSenderAddressGet } from "./settings"

/** Max ids per call — each id costs up to 3 live Boxtal reads. */
const MAX_IDS = 20

const API_LIMIT_NOTICE =
  "Boxtal's API has no order-list endpoint: only orders created through this API application can be fetched, by id. " +
  "Orders created directly in the Boxtal web interface are not reachable by API and cannot be imported."

const DHL_NOTICE = "DHL Express: import by waybill number; the label itself cannot be fetched again"

const DHL_LABEL_MESSAGE = "label not retrievable from DHL: print it from MyDHL+"

export interface ImportShipmentsInput {
  /** Boxtal v3 shipping-order ids, or DHL Express waybill numbers (deduped; max 20 per call). */
  ids: string[]
  /** Whose ids these are (absent = Boxtal, today's path). */
  backend?: "boxtal" | "dhl_express"
}

/** `exists`: the parcel is already in Liaison through another seller; nothing was written. */
export type ImportOutcome = "imported" | "updated" | "exists" | "not_found" | "error"

export interface ImportRowResult {
  id: string
  outcome: ImportOutcome
  order_status?: string | null
  tracking_status?: string | null
  message?: string
  /** DHL only: the tracking events read (no events column exists), oldest first. */
  events?: NormalizedTracking["events"]
  /** DHL only: the waybill copy stored as kernel files on the row. */
  waybill_file_ids?: string[]
}

export interface ImportShipmentsResult {
  rows: ImportRowResult[]
  imported: number
  updated: number
  failed: number
  /** The API-capability limitation, stated on every result (see header). */
  notice: string
  /** Present when Boxtal is not connected — see getClientOrError. */
  error?: { code: string; message: string }
}

const EMPTY_TRACKING: NormalizedTracking = {
  tracking_number: null,
  tracking_status: null,
  events: [],
  pickup_deadline: null,
}

export async function importShipments(
  ctx: BoxtalToolCtx,
  input: ImportShipmentsInput,
): Promise<ImportShipmentsResult> {
  const ids = [...new Set((input.ids ?? []).map((s) => s.trim()).filter(Boolean))].slice(0, MAX_IDS)
  if (input.backend === "dhl_express") return importDhlShipments(ctx, ids)
  const ready = await backendsFor(ctx)
  if (!ready.ok) {
    return {
      rows: [],
      imported: 0,
      updated: 0,
      failed: 0,
      notice: API_LIMIT_NOTICE,
      error: ready.error,
    }
  }
  // The ids are Boxtal shipping-order ids: Boxtal's backend reads them.
  const backend = backendById("boxtal")
  const importByRef = backend.importByRef ?? backend.getShipment

  const rows: ImportRowResult[] = []
  let imported = 0
  let updated = 0
  let failed = 0

  let shipFrom: string | null | undefined
  const shipFromCountry = async (): Promise<string | null> => {
    if (shipFrom === undefined) {
      const { sender } = await settingsSenderAddressGet(ctx)
      shipFrom = sender?.countryIsoCode?.toUpperCase() ?? null
    }
    return shipFrom
  }

  for (const id of ids) {
    // A DHL parcel bought through Boxtal carries the same waybill as its tracking number: it is
    // already in Liaison, followed by Boxtal. Nothing is written and DHL is not asked.
    const elsewhere = (await ctx.db.findMany("shipment", {
      where: { tracking_number: id },
      limit: 5,
    })) as Array<{ carrier_backend?: unknown }>
    const other = elsewhere.find((r) => (r.carrier_backend ?? "boxtal") !== "dhl_express")
    if (other) {
      rows.push({
        id,
        outcome: "exists",
        message: "already in Liaison, bought through Boxtal: Boxtal follows its tracking",
      })
      continue
    }
    let order: NormalizedOrder
    try {
      order = await importByRef(ctx, { id })
    } catch (err) {
      failed++
      if (backend.classifyError(err, "import_order")?.kind === "not_found") {
        rows.push({
          id,
          outcome: "not_found",
          message:
            "Boxtal doesn't know this order id via the API. Only orders created through this API application are fetchable. Web-interface orders are not.",
        })
      } else {
        rows.push({
          id,
          outcome: "error",
          message: err instanceof Error ? err.message : String(err),
        })
      }
      continue
    }

    let tracking: NormalizedTracking = { ...EMPTY_TRACKING, events: [] }
    try {
      const [read] = await backend.trackMany(ctx, [{ id }])
      if (read) tracking = read
    } catch (err) {
      // Tracking not generated yet is a normal state for a fresh order.
      if (backend.classifyError(err, "track")?.kind !== "not_ready") {
        rows.push({
          id,
          outcome: "error",
          message: err instanceof Error ? err.message : String(err),
        })
        failed++
        continue
      }
    }

    let documents: ShippingDocument[] = []
    try {
      documents = await backend.listDocuments(ctx, { id })
    } catch (err) {
      if (backend.classifyError(err, "documents")?.kind !== "not_ready") {
        rows.push({
          id,
          outcome: "error",
          message: err instanceof Error ? err.message : String(err),
        })
        failed++
        continue
      }
    }

    const patch = {
      order_status: order.order_status,
      tracking_status: tracking.tracking_status,
      tracking_number: tracking.tracking_number,
      // URL-stripped descriptors only — signed URLs are re-minted on read.
      documents: documents.map((d) => ({ type: d.type, format: d.format })),
      status_fetched_at: new Date().toISOString(),
    }

    const existing = (await ctx.db.findMany("shipment", {
      where: { boxtal_order_id: id },
      limit: 1,
    })) as Array<{ id: string | number }>

    if (existing[0]) {
      await ctx.db.update("shipment", String(existing[0].id), patch)
      updated++
      rows.push({
        id,
        outcome: "updated",
        order_status: patch.order_status,
        tracking_status: patch.tracking_status,
      })
    } else {
      await ctx.db.insert("shipment", {
        ...patch,
        boxtal_order_id: id,
        link_state: "created",
        kind: await importedKind(order, shipFromCountry),
        created_by: "user",
      })
      imported++
      rows.push({
        id,
        outcome: "imported",
        order_status: patch.order_status,
        tracking_status: patch.tracking_status,
      })
    }
  }

  return { rows, imported, updated, failed, notice: API_LIMIT_NOTICE }
}

/** Store one imported document as a kernel file on the row; null when the import failed. */
async function importFile(
  ctx: BoxtalToolCtx,
  rowId: string,
  doc: { filename: string; mimeType: string; bytesBase64: string },
): Promise<string | null> {
  const importAttachment = ctx.files_importAttachment
  if (!importAttachment) return null
  try {
    const res: unknown = JSON.parse(
      await importAttachment(
        JSON.stringify({
          targetApp: "boxtal",
          targetEntityType: "shipment",
          targetEntityId: rowId,
          filename: doc.filename,
          mimeType: doc.mimeType,
          bytesBase64: doc.bytesBase64,
        }),
      ),
    )
    const id = typeof res === "object" && res !== null && "id" in res ? res.id : null
    return typeof id === "string" && id !== "" ? id : null
  } catch (err) {
    ctx.logger?.warn?.("imported waybill not stored", {
      carrier_order_id: rowId,
      reason: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}

/**
 * An imported waybill's direction: a return when DHL says it was shipped from abroad to the
 * org's ship-from country (an Import Express return), else outbound. A route DHL does not say,
 * or a domestic one, stays outbound.
 */
async function importedKind(
  order: NormalizedOrder,
  shipFromCountry: () => Promise<string | null>,
): Promise<"outbound" | "return"> {
  const from = order.route?.from_country ?? null
  const to = order.route?.to_country ?? null
  if (!from || !to || from === to) return "outbound"
  return to === (await shipFromCountry()) ? "return" : "outbound"
}

/**
 * DHL Express by waybill number: one all-checkpoints tracking read and the waybill copy
 * per AWB (two DHL calls, each asked of the quota meter first). The label is never fetched: DHL
 * does not serve it again. A row Liaison bought keeps its order status (a local void stays
 * CANCELLED), its label and its stored documents; only its tracking moves.
 */
async function importDhlShipments(
  ctx: BoxtalToolCtx,
  ids: string[],
): Promise<ImportShipmentsResult> {
  const backend = backendById("dhl_express")
  const ready = await backend.ready(ctx)
  if (!ready.ok) {
    return { rows: [], imported: 0, updated: 0, failed: 0, notice: DHL_NOTICE, error: ready.error }
  }
  const importByRef = backend.importByRef ?? backend.getShipment
  const rows: ImportRowResult[] = []
  let imported = 0
  let updated = 0
  let failed = 0

  let shipFrom: string | null | undefined
  const shipFromCountry = async (): Promise<string | null> => {
    if (shipFrom === undefined) {
      const { sender } = await settingsSenderAddressGet(ctx)
      shipFrom = sender?.countryIsoCode?.toUpperCase() ?? null
    }
    return shipFrom
  }

  for (const id of ids) {
    // A DHL parcel bought through Boxtal carries the same waybill as its tracking number: it is
    // already in Liaison, followed by Boxtal. Nothing is written and DHL is not asked.
    const elsewhere = (await ctx.db.findMany("shipment", {
      where: { tracking_number: id },
      limit: 5,
    })) as Array<{ carrier_backend?: unknown }>
    const other = elsewhere.find((r) => (r.carrier_backend ?? "boxtal") !== "dhl_express")
    if (other) {
      rows.push({
        id,
        outcome: "exists",
        message: "already in Liaison, bought through Boxtal: Boxtal follows its tracking",
      })
      continue
    }
    let order: NormalizedOrder
    try {
      order = await importByRef(ctx, { id })
    } catch (err) {
      failed++
      // DHL's 404 on an AWB comes from the tracking read (DHL's classifier maps it for "track").
      const c = backend.classifyError(err, "track")
      rows.push(
        c?.kind === "not_found"
          ? { id, outcome: "not_found", message: "DHL Express does not know this waybill number." }
          : { id, outcome: "error", message: err instanceof Error ? err.message : String(err) },
      )
      continue
    }
    const tracking = order.tracking ?? { ...EMPTY_TRACKING, tracking_number: id, events: [] }
    const existing = (await ctx.db.findMany("shipment", {
      where: { carrier_backend: "dhl_express", carrier_order_id: id },
      limit: 1,
    })) as Array<{ id: string | number; carrier_details?: unknown; order_status?: unknown }>
    const trackingFields = {
      tracking_status: tracking.tracking_status,
      tracking_number: tracking.tracking_number ?? id,
      status_fetched_at: new Date().toISOString(),
    }

    let row = existing[0]
    let outcome: ImportOutcome
    let labelStored = false
    if (row) {
      labelStored = (carrierDetailsOf(row).label_file_ids ?? []).length > 0
      await ctx.db.update("shipment", String(row.id), trackingFields)
      updated++
      outcome = "updated"
    } else {
      const inserted = await ctx.db.insert("shipment", {
        ...trackingFields,
        order_status: order.order_status,
        carrier_backend: "dhl_express",
        carrier_order_id: id,
        link_state: "created",
        kind: await importedKind(order, shipFromCountry),
        created_by: "user",
        carrier_details: {
          label_file_ids: [],
          document_file_ids: {},
          label_missing_reason: order.import_note ?? DHL_LABEL_MESSAGE,
        },
      })
      row = { id: inserted.id, carrier_details: { label_file_ids: [], document_file_ids: {} } }
      imported++
      outcome = "imported"
    }

    // The waybill copy, stored once: a row that holds one keeps it.
    const rowId = String(row.id)
    let waybillIds = carrierDetailsOf(row).document_file_ids?.waybill ?? []
    if (waybillIds.length === 0) {
      const stored: string[] = []
      for (const doc of order.documents ?? []) {
        if (doc.kind !== "waybill") continue
        const fileId = await importFile(ctx, rowId, doc)
        if (fileId) stored.push(fileId)
      }
      if (stored.length > 0) {
        // Merge into the details as they are now, never over them.
        const found: unknown = await ctx.db.findOne("shipment", rowId)
        const current =
          typeof found === "object" && found !== null && "carrier_details" in found
            ? { carrier_details: found.carrier_details }
            : row
        await ctx.db.update("shipment", rowId, {
          carrier_details: mergeCarrierDetails(current, {
            document_file_ids: { ...carrierDetailsOf(current).document_file_ids, waybill: stored },
          }),
        })
        waybillIds = stored
      }
    }

    rows.push({
      id,
      outcome,
      order_status: typeof row.order_status === "string" ? row.order_status : order.order_status,
      tracking_status: tracking.tracking_status,
      ...(labelStored ? {} : { message: DHL_LABEL_MESSAGE }),
      events: tracking.events,
      waybill_file_ids: waybillIds,
    })
  }

  return { rows, imported, updated, failed, notice: DHL_NOTICE }
}
