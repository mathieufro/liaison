// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Test support for the DHL create_shipment tests (dhl-create-flow, dhl-create-durability): the
// real DHL backend behind a recording fetch (rates, POST /shipments, get-image), the label
// import and PDF merge bridges scripted, every db write recorded (method, entity, keys) and
// failures injectable on the durable writes. Imported only by `*.test.ts`.
import type { BoxtalToolCtx } from "../ctx"
import type { MockDb } from "../test-db"
import { CREATE_INPUT, MULTI_XML, makeCtx } from "./create-test-kit"
import CREATE_201 from "./dhl/__fixtures__/create/shipments-201-nondoc.json"
import { ratesAnswer } from "./dhl/rates.testutil"
import type { HostFetch } from "./types"

export { CREATE_201 }

export const DHL_INPUT = { ...CREATE_INPUT, offer_code: "P", quoted_price_ttc: 120 }

/** The published 201 answer with one label (the merge is not needed) or as published (two). */
export function created(patch: Record<string, unknown> = {}, opts: { oneLabel?: boolean } = {}) {
  const answer = structuredClone(CREATE_201)
  if (opts.oneLabel) answer.documents = answer.documents.filter((_, i) => i !== 1)
  return { status: 201, body: JSON.stringify({ ...answer, ...patch }) }
}

export type ShipmentsAnswer = { status: number; body: string } | { throws: unknown }

export interface Write {
  method: "insert" | "update" | "insertNow" | "updateNow" | "delete"
  entity: string
  keys: string[]
}

export interface HarnessOptions {
  shipments?: ShipmentsAnswer[]
  /** Per import call in order: "ok" or "throw"; past the end every import succeeds. */
  imports?: Array<"ok" | "throw">
  /** Every import throws. */
  importsAlwaysFail?: boolean
  mergeFails?: boolean
  /** How many times the stash insert throws. */
  stashInsertFails?: number
  /** The first stash insert commits, then throws (a reply lost after the commit). */
  stashCommitsThenThrows?: boolean
  /** How many times the AWB write (`updateNow` carrying carrier_order_id) throws. */
  awbWriteFails?: number
  getImage?: { status: number; body: string }
  /** Extra ctx bridges. */
  extra?: Partial<BoxtalToolCtx>
  /** The `shipper_eori` setting (A15); null = unset. Default: a test EORI. */
  eori?: string | null
  /** Also answer Boxtal's cotation (both backends quoting). */
  boxtalCotation?: boolean
  /** The DHL rates answer (default: the published one, every product listing WY). */
  rates?: unknown
}

export const TEST_EORI = "FR12345678900012"

export function dhlHarness(opts: HarnessOptions = {}) {
  const calls = {
    rates: 0,
    shipments: [] as Array<{ url: string; timeoutMs?: number; body?: string }>,
    getImage: [] as string[],
    other: [] as string[],
  }
  const shipments = [...(opts.shipments ?? [created()])]
  const fetch: HostFetch = async (url, o) => {
    const reply = (status: number, body: string) => ({ status, headers: {}, body })
    if (opts.boxtalCotation && url.includes("/cotation")) return reply(200, MULTI_XML)
    if (url.endsWith("/rates")) {
      calls.rates++
      return reply(200, JSON.stringify(opts.rates ?? ratesAnswer(120, 20)))
    }
    if (url.includes("/get-image")) {
      calls.getImage.push(url)
      const g = opts.getImage ?? {
        status: 200,
        body: JSON.stringify({
          documents: [
            {
              shipmentTrackingNumber: "1103733901",
              typeCode: "waybill",
              encodingFormat: "PDF",
              content: "JVBERi0xLjQK",
            },
          ],
        }),
      }
      return reply(g.status, g.body)
    }
    if (url.includes("/shipments") && o?.method === "POST") {
      calls.shipments.push({ url, timeoutMs: o.timeoutMs, body: o.body })
      const next = shipments.shift() ?? created()
      if ("throws" in next) throw next.throws
      return reply(next.status, next.body)
    }
    calls.other.push(url)
    return reply(404, "{}")
  }

  const imports = [...(opts.imports ?? [])]
  const imported: Array<{ filename: string; targetEntityId: string }> = []
  let fileSeq = 0
  const events: Array<{ entity: string; action: string; data?: Record<string, unknown> }> = []
  const merges: string[][] = []
  const baseExtra: Partial<BoxtalToolCtx> = {
    files_importAttachment: async (args) => {
      const step = opts.importsAlwaysFail ? "throw" : (imports.shift() ?? "ok")
      if (step === "throw") throw new Error("storage quota exceeded")
      const parsed: unknown = JSON.parse(args)
      const filename =
        typeof parsed === "object" && parsed !== null && "filename" in parsed
          ? String(parsed.filename)
          : ""
      const target =
        typeof parsed === "object" && parsed !== null && "targetEntityId" in parsed
          ? String(parsed.targetEntityId)
          : ""
      imported.push({ filename, targetEntityId: target })
      fileSeq++
      return JSON.stringify({ id: `file-${fileSeq}` })
    },
    files_importFromUrl: async () => {
      throw new Error("files_importFromUrl must not be called for a DHL label")
    },
    emit: async (e) => {
      events.push(e)
    },
  }
  const made = makeCtx({
    fetch,
    seedPrepQuote: true,
    uuidIds: true,
    extra: { ...baseExtra, ...opts.extra },
  })
  const { ctx, db } = made
  // The merge and the invoice reads share executeTool.
  const executeTool = ctx.executeTool
  ctx.executeTool = async (target, args) => {
    if (target === "kernel:files_merge_pdfs") {
      const ids =
        typeof args === "object" &&
        args !== null &&
        "file_ids" in args &&
        Array.isArray(args.file_ids)
          ? args.file_ids.map(String)
          : []
      merges.push(ids)
      return opts.mergeFails
        ? {
            status: "error" as const,
            error: { code: "label_merge_failed", message: "pdf pipeline unavailable" },
          }
        : { status: "completed", result: { fileId: `merged-${merges.length}` } }
    }
    return executeTool(target, args)
  }
  ctx.connections = {
    ...(typeof ctx.connections === "object" && ctx.connections !== null ? ctx.connections : {}),
    dhl_express: {
      getSettings: async () => ({
        values: { environment: "test", accountNumber: "123456789" },
        missing: [] as string[],
      }),
    },
  }
  const eori = opts.eori === undefined ? TEST_EORI : opts.eori
  if (eori !== null) db.__seed("app_config", [{ id: "cfg-eori", key: "shipper_eori", value: eori }])
  const writes = recordWrites(db, opts)
  return { ctx, db, calls, imported, events, merges, writes }
}

function recordWrites(db: MockDb, opts: HarnessOptions): Write[] {
  const writes: Write[] = []
  let stashFails = opts.stashInsertFails ?? 0
  let commitThenThrow = opts.stashCommitsThenThrows === true
  let awbFails = opts.awbWriteFails ?? 0
  const insert = db.insert.bind(db)
  const update = db.update.bind(db)
  const insertNow = db.insertNow.bind(db)
  const updateNow = db.updateNow.bind(db)
  const del = db.delete.bind(db)
  // The mock's insertNow/updateNow run through insert/update: record the outer call only.
  let nested = false
  const outer = async <T>(write: Write, run: () => Promise<T>): Promise<T> => {
    if (!nested) writes.push(write)
    const was = nested
    nested = true
    try {
      return await run()
    } finally {
      nested = was
    }
  }
  db.insert = async (entity, data) =>
    outer({ method: "insert", entity, keys: Object.keys(data) }, () => insert(entity, data))
  db.update = async (entity, id, data) =>
    outer({ method: "update", entity, keys: Object.keys(data) }, () => update(entity, id, data))
  db.insertNow = async (entity, data) =>
    outer({ method: "insertNow", entity, keys: Object.keys(data) }, async () => {
      if (entity === "carrier_document_stash" && stashFails > 0) {
        stashFails--
        throw new Error("connection reset")
      }
      // The manifest's unique [shipment_id] on the stash.
      if (
        entity === "carrier_document_stash" &&
        db.__all(entity).some((r) => r.shipment_id === data.shipment_id)
      ) {
        throw new Error(
          'pg: duplicate key value violates unique constraint "carrier_document_stash_org_id_shipment_id_key" (23505)',
        )
      }
      const out = await insertNow(entity, data)
      if (entity === "carrier_document_stash" && commitThenThrow) {
        commitThenThrow = false
        throw new Error("connection reset after commit")
      }
      return out
    })
  db.updateNow = async (entity, id, data) =>
    outer({ method: "updateNow", entity, keys: Object.keys(data) }, async () => {
      if (entity === "shipment" && "carrier_order_id" in data && awbFails > 0) {
        awbFails--
        throw new Error("connection reset")
      }
      return updateNow(entity, id, data)
    })
  db.delete = async (entity, id) => {
    writes.push({ method: "delete", entity, keys: [] })
    return del(entity, id)
  }
  return writes
}

export function shipmentRow(db: MockDb): Record<string, unknown> | undefined {
  return db.__all("shipment").find((r) => r.document_ref === "doc-1")
}

export function detailsOf(row: Record<string, unknown> | undefined): Record<string, unknown> {
  const d = row?.carrier_details
  const out: Record<string, unknown> = {}
  if (typeof d === "object" && d !== null) for (const [k, v] of Object.entries(d)) out[k] = v
  return out
}
