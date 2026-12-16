// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The Boxtal entries' bridge calls, pinned. Each entry below runs on a Boxtal row or offer through
// a recording ctx (every `db.*`, `config.*`, `connections_getSettings`, cross-app `executeTool` and
// `files_*` call: method and arguments, in order) and is compared to a literal captured before the
// DHL backend existed. A DHL-only read that leaks onto the Boxtal path shows up here as one more
// line. The literals change only by the recorded-fixture insertions the DHL work is allowed (one
// `connections_getSettings ["dhl_express"]` where the ready backends are resolved, one shipment
// read in the cancel lookup), each marked `// A28` where it is added.
import { afterEach, describe, expect, it } from "bun:test"
import { BackendsTestAccess } from "./backends"
import {
  boxtalFetch,
  CREATE_INPUT,
  INVOICE,
  makeCtx,
  type PostAnswer,
} from "./backends/create-test-kit"
import type { BoxtalToolCtx } from "./ctx"
import { shipmentDraftGetHandler } from "./handlers"
import { printPack } from "./print-pack"
import { createCardContext } from "./reads"
import { cancelShipment, createShipment, createShipmentPreflight, quote } from "./shipment"
import type { MockDb } from "./test-db"

afterEach(() => BackendsTestAccess.reset())

const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

/** One bridge call as a stable line: method, then its arguments as JSON without volatile values. */
function line(method: string, args: unknown[]): string {
  const json = JSON.stringify(args, (_k, v: unknown) => (typeof v === "function" ? "<fn>" : v))
  return `${method} ${(json ?? "").replace(ISO, "<ts>").replace(UUID, "<uuid>")}`
}

/** Wrap the ctx so every bridge call is recorded, in order, before it runs. */
function recording(ctx: BoxtalToolCtx, db: MockDb): { ctx: BoxtalToolCtx; calls: string[] } {
  const calls: string[] = []
  /** `fn`, recording each call as `method` and its arguments before running it. */
  const tap =
    <A extends unknown[], R>(method: string, fn: (...args: A) => R) =>
    (...args: A): R => {
      calls.push(line(method, args))
      return fn(...args)
    }
  const recDb: MockDb = {
    ...db,
    findMany: tap("db.findMany", db.findMany.bind(db)),
    findOne: tap("db.findOne", db.findOne.bind(db)),
    insert: tap("db.insert", db.insert.bind(db)),
    update: tap("db.update", db.update.bind(db)),
    insertNow: tap("db.insertNow", db.insertNow.bind(db)),
    updateNow: tap("db.updateNow", db.updateNow.bind(db)),
    updateMany: tap("db.updateMany", db.updateMany.bind(db)),
    delete: tap("db.delete", db.delete.bind(db)),
    count: tap("db.count", db.count.bind(db)),
    batch: tap("db.batch", db.batch.bind(db)),
  }
  const wrapped: BoxtalToolCtx = {
    ...ctx,
    db: recDb,
    config: {
      get: tap("config.get", (k: string) => ctx.config.get(k)),
      has: tap("config.has", (k: string) => ctx.config.has(k)),
    },
    connections: {
      getSettings: tap("connections_getSettings", async (name: string) =>
        name === "boxtal" ? { values: { environment: "sandbox" }, missing: [] } : null,
      ),
    },
    executeTool: tap("executeTool", ctx.executeTool),
    files_importFromUrl: tap("files_importFromUrl", async (_a: string) =>
      JSON.stringify({ id: "f-url" }),
    ),
    files_importAttachment: tap("files_importAttachment", async (_a: string) =>
      JSON.stringify({ id: "f-att" }),
    ),
    files_listAttachments: tap("files_listAttachments", async (_a: string) => JSON.stringify([])),
  }
  return { ctx: wrapped, calls }
}

function run(post: PostAnswer[] = [], seed?: (db: MockDb) => void) {
  const { fetch } = boxtalFetch(post)
  const base = makeCtx({ fetch })
  seed?.(base.db)
  return recording(base.ctx, base.db)
}

const ROW_ID = "5a1e0000-0000-4000-8000-000000000001"

const BOXTAL_ROW = {
  id: ROW_ID,
  document_ref: "doc-1",
  link_state: "created",
  order_status: "PENDING",
  boxtal_order_id: "ord-9",
  tracking_number: "TRK9",
}

const seedRow = (db: MockDb) => db.__seed("shipment", [BOXTAL_ROW])

// Captured at a8166615e2 (before any DHL code). Change only by a marked `// A28` line.
const FROZEN = {
  create_success: [
    'connections_getSettings ["boxtal"]',
    'connections_getSettings ["dhl_express"]', // A28
    'executeTool ["invoicing:documents_get",{"id":"doc-1"}]',
    'db.findMany ["product_profile_link",{"limit":1000}]',
    'db.findMany ["product_profile",{"limit":1000}]',
    'db.findMany ["shipping_profile",{"limit":1000}]',
    'db.findMany ["pack",{"limit":1000}]',
    'db.findMany ["pack_component",{"limit":1000}]',
    'db.findMany ["app_config",{"where":{"key":"draft_override:doc-1"},"limit":1}]',
    'db.findMany ["prep_state",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["prep_order_state",{"where":{"proforma_document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"packaging_policy"},"limit":1}]',
    'db.findMany ["prep_meta",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["variant_sku",{"where":{"product_source":"shopify","product_id":{"in":["V1"]}},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'executeTool ["kernel:contacts_read",{"contactId":"contact-1"}]',
    'executeTool ["kernel:contacts_addresses_list",{"contactId":"contact-1","role":"delivery"}]',
    'db.findMany ["prep_order_state",{"where":{"order_key":"doc:doc-1"},"limit":1}]',
    'db.findMany ["prep_meta",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'executeTool ["invoicing:documents_get",{"id":"doc-1"}]',
    'connections_getSettings ["dhl_express"]', // A28
    'executeTool ["invoicing:documents_get",{"id":"doc-1"}]',
    'db.findMany ["product_profile_link",{"limit":1000}]',
    'db.findMany ["product_profile",{"limit":1000}]',
    'db.findMany ["shipping_profile",{"limit":1000}]',
    'db.findMany ["pack",{"limit":1000}]',
    'db.findMany ["pack_component",{"limit":1000}]',
    'db.findMany ["app_config",{"where":{"key":"draft_override:doc-1"},"limit":1}]',
    'db.findMany ["prep_state",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["prep_order_state",{"where":{"proforma_document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"packaging_policy"},"limit":1}]',
    'db.findMany ["prep_meta",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["variant_sku",{"where":{"product_source":"shopify","product_id":{"in":["V1"]}},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'executeTool ["kernel:contacts_read",{"contactId":"contact-1"}]',
    'executeTool ["kernel:contacts_addresses_list",{"contactId":"contact-1","role":"delivery"}]',
    'db.findMany ["prep_order_state",{"where":{"order_key":"doc:doc-1"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"exclude_pickup_point_services"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'db.findMany ["shipment",{"where":{"document_ref":"doc-1"},"limit":100}]',
    'db.findMany ["prep_meta",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'executeTool ["invoicing:documents_get",{"id":"doc-1"}]',
    'db.findMany ["app_config",{"where":{"key":"label_format"},"limit":1}]',
    'db.findMany ["prep_meta",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["shipment",{"where":{"document_ref":"doc-1"},"limit":100}]',
    'db.insertNow ["shipment",{"document_ref":"doc-1","external_id":null,"contact_ref":"contact-1","offer_code":"CHRP-Chrono18","recipient_summary":"Acme Corp","route_summary":"US","declared_total":100,"currency":"EUR","kind":"outbound","return_reason":null,"created_by":null,"batch_seq":1,"line_quantities":null,"link_state":"create_in_flight","order_status":null,"boxtal_order_id":null,"tracking_number":null,"tracking_status":null,"status_fetched_at":null,"documents":[]}]',
    'db.findMany ["prep_meta",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.updateNow ["shipment","shipment_1",{"link_state":"created","order_status":"PENDING","boxtal_order_id":"ord-1","queue_facts":{"customer":"Acme Corp","destination":"US","items":1,"products":"1xTOU","weight":0.5,"parcels":[{"length":30,"width":20,"height":10,"weight":0.5}],"package_count":1,"category":"sale","order_name":null,"order_created_at":null,"staff_note":null,"skus":["V1"],"carrier_family":"chronopost","print":{"invoice":{"number":null,"date":null},"order":{"name":null,"customer":"Acme Corp","company":null,"email":"ops@acme.example","phone":"+12125550100","address":{"street":"350 5th Ave","postal_code":"10118","city":"New York","state":"NY","country_iso2":"US"}},"carrier_name":"Chronopost","carrier_family":"chronopost","lines":[{"description":"Tessera touchpad","sku":"V1","hts":"851762","origin":"FR","quantity":1,"value":100,"unit_value":100,"currency":"EUR"}]},"to_postcode":"10118","to_country":"US"},"tracking_number":"TRK1","label_cost_ttc":9.36}]',
    'db.findMany ["app_config",{"where":{"key":"draft_override:doc-1"},"limit":1}]',
    'db.findMany ["shipment",{"where":{"document_ref":"doc-1"},"limit":50}]',
    'executeTool ["invoicing:documents_get",{"id":"doc-1"}]',
    'executeTool ["kernel:product_attributes_list",{"skus":["V1"]}]',
    'executeTool ["kernel:document_rules_match",{"recordType":"shipping:order","records":[{"id":"doc-1","skus":["V1"],"countryIso2":"US","carrier_family":"chronopost"}]}]',
    'db.findMany ["prep_state",{"where":{"document_ref":"doc-1"},"limit":1}]',
  ],
  create_uncertain: [
    'connections_getSettings ["boxtal"]',
    'connections_getSettings ["dhl_express"]', // A28
    'executeTool ["invoicing:documents_get",{"id":"doc-1"}]',
    'db.findMany ["product_profile_link",{"limit":1000}]',
    'db.findMany ["product_profile",{"limit":1000}]',
    'db.findMany ["shipping_profile",{"limit":1000}]',
    'db.findMany ["pack",{"limit":1000}]',
    'db.findMany ["pack_component",{"limit":1000}]',
    'db.findMany ["app_config",{"where":{"key":"draft_override:doc-1"},"limit":1}]',
    'db.findMany ["prep_state",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["prep_order_state",{"where":{"proforma_document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"packaging_policy"},"limit":1}]',
    'db.findMany ["prep_meta",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["variant_sku",{"where":{"product_source":"shopify","product_id":{"in":["V1"]}},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'executeTool ["kernel:contacts_read",{"contactId":"contact-1"}]',
    'executeTool ["kernel:contacts_addresses_list",{"contactId":"contact-1","role":"delivery"}]',
    'db.findMany ["prep_order_state",{"where":{"order_key":"doc:doc-1"},"limit":1}]',
    'db.findMany ["prep_meta",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'executeTool ["invoicing:documents_get",{"id":"doc-1"}]',
    'connections_getSettings ["dhl_express"]', // A28
    'executeTool ["invoicing:documents_get",{"id":"doc-1"}]',
    'db.findMany ["product_profile_link",{"limit":1000}]',
    'db.findMany ["product_profile",{"limit":1000}]',
    'db.findMany ["shipping_profile",{"limit":1000}]',
    'db.findMany ["pack",{"limit":1000}]',
    'db.findMany ["pack_component",{"limit":1000}]',
    'db.findMany ["app_config",{"where":{"key":"draft_override:doc-1"},"limit":1}]',
    'db.findMany ["prep_state",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["prep_order_state",{"where":{"proforma_document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"packaging_policy"},"limit":1}]',
    'db.findMany ["prep_meta",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["variant_sku",{"where":{"product_source":"shopify","product_id":{"in":["V1"]}},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'executeTool ["kernel:contacts_read",{"contactId":"contact-1"}]',
    'executeTool ["kernel:contacts_addresses_list",{"contactId":"contact-1","role":"delivery"}]',
    'db.findMany ["prep_order_state",{"where":{"order_key":"doc:doc-1"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"exclude_pickup_point_services"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'db.findMany ["shipment",{"where":{"document_ref":"doc-1"},"limit":100}]',
    'db.findMany ["prep_meta",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'executeTool ["invoicing:documents_get",{"id":"doc-1"}]',
    'db.findMany ["app_config",{"where":{"key":"label_format"},"limit":1}]',
    'db.findMany ["prep_meta",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["shipment",{"where":{"document_ref":"doc-1"},"limit":100}]',
    'db.insertNow ["shipment",{"document_ref":"doc-1","external_id":null,"contact_ref":"contact-1","offer_code":"CHRP-Chrono18","recipient_summary":"Acme Corp","route_summary":"US","declared_total":100,"currency":"EUR","kind":"outbound","return_reason":null,"created_by":null,"batch_seq":1,"line_quantities":null,"link_state":"create_in_flight","order_status":null,"boxtal_order_id":null,"tracking_number":null,"tracking_status":null,"status_fetched_at":null,"documents":[]}]',
    'db.update ["shipment","shipment_1",{"link_state":"create_uncertain"}]',
  ],
  create_preflight: [
    'executeTool ["invoicing:documents_get",{"id":"doc-1"}]',
    'db.findMany ["product_profile_link",{"limit":1000}]',
    'db.findMany ["product_profile",{"limit":1000}]',
    'db.findMany ["shipping_profile",{"limit":1000}]',
    'db.findMany ["pack",{"limit":1000}]',
    'db.findMany ["pack_component",{"limit":1000}]',
    'db.findMany ["app_config",{"where":{"key":"draft_override:doc-1"},"limit":1}]',
    'db.findMany ["prep_state",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["prep_order_state",{"where":{"proforma_document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"packaging_policy"},"limit":1}]',
    'db.findMany ["prep_meta",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["variant_sku",{"where":{"product_source":"shopify","product_id":{"in":["V1"]}},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'executeTool ["kernel:contacts_read",{"contactId":"contact-1"}]',
    'executeTool ["kernel:contacts_addresses_list",{"contactId":"contact-1","role":"delivery"}]',
    'db.findMany ["prep_order_state",{"where":{"order_key":"doc:doc-1"},"limit":1}]',
    'db.findMany ["shipment",{"where":{"document_ref":"doc-1"},"limit":100}]',
    'connections_getSettings ["boxtal"]',
    'connections_getSettings ["dhl_express"]', // A28
    'executeTool ["invoicing:documents_get",{"id":"doc-1"}]',
    'db.findMany ["product_profile_link",{"limit":1000}]',
    'db.findMany ["product_profile",{"limit":1000}]',
    'db.findMany ["shipping_profile",{"limit":1000}]',
    'db.findMany ["pack",{"limit":1000}]',
    'db.findMany ["pack_component",{"limit":1000}]',
    'db.findMany ["app_config",{"where":{"key":"draft_override:doc-1"},"limit":1}]',
    'db.findMany ["prep_state",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["prep_order_state",{"where":{"proforma_document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"packaging_policy"},"limit":1}]',
    'db.findMany ["prep_meta",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["variant_sku",{"where":{"product_source":"shopify","product_id":{"in":["V1"]}},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'executeTool ["kernel:contacts_read",{"contactId":"contact-1"}]',
    'executeTool ["kernel:contacts_addresses_list",{"contactId":"contact-1","role":"delivery"}]',
    'db.findMany ["prep_order_state",{"where":{"order_key":"doc:doc-1"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"exclude_pickup_point_services"},"limit":1}]',
  ],
  quote: [
    'connections_getSettings ["boxtal"]',
    'connections_getSettings ["dhl_express"]', // A28
    'executeTool ["invoicing:documents_get",{"id":"doc-1"}]',
    'db.findMany ["product_profile_link",{"limit":1000}]',
    'db.findMany ["product_profile",{"limit":1000}]',
    'db.findMany ["shipping_profile",{"limit":1000}]',
    'db.findMany ["pack",{"limit":1000}]',
    'db.findMany ["pack_component",{"limit":1000}]',
    'db.findMany ["app_config",{"where":{"key":"draft_override:doc-1"},"limit":1}]',
    'db.findMany ["prep_state",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["prep_order_state",{"where":{"proforma_document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"packaging_policy"},"limit":1}]',
    'db.findMany ["prep_meta",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["variant_sku",{"where":{"product_source":"shopify","product_id":{"in":["V1"]}},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'executeTool ["kernel:contacts_read",{"contactId":"contact-1"}]',
    'executeTool ["kernel:contacts_addresses_list",{"contactId":"contact-1","role":"delivery"}]',
    'db.findMany ["prep_order_state",{"where":{"order_key":"doc:doc-1"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"carrier_allowlist"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"exclude_pickup_point_services"},"limit":1}]',
  ],
  cancel: [
    'connections_getSettings ["boxtal"]',
    'connections_getSettings ["dhl_express"]', // A28
    'db.findMany ["shipment",{"where":{"boxtal_order_id":"ord-9"},"limit":1}]', // A28
    'db.findMany ["shipment",{"where":{"boxtal_order_id":"ord-9"},"limit":1}]',
    'db.update ["shipment","<uuid>",{"order_status":"CANCELLED"}]',
  ],
  print_pack: [
    'db.findMany ["shipment",{"where":{"id":"<uuid>"},"limit":1}]',
    'connections_getSettings ["boxtal"]',
    'connections_getSettings ["dhl_express"]', // A28
    'db.findMany ["shipment",{"where":{"boxtal_order_id":"<uuid>"},"limit":1}]',
    'db.findMany ["shipment",{"where":{"id":"<uuid>"},"limit":1}]',
    'executeTool ["invoicing:documents_get",{"id":"doc-1"}]',
    'executeTool ["invoicing:documents_download_pdf",{"id":"doc-1"}]',
    'executeTool ["invoicing:documents_retry_pdf",{"id":"doc-1"}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'db.findMany ["shipment",{"where":{"document_ref":"doc-1"},"limit":50}]',
    'executeTool ["invoicing:documents_get",{"id":"doc-1"}]',
    'db.findMany ["product_profile_link",{"limit":1000}]',
    'db.findMany ["product_profile",{"limit":1000}]',
    'db.findMany ["shipping_profile",{"limit":1000}]',
    'db.findMany ["pack",{"limit":1000}]',
    'db.findMany ["pack_component",{"limit":1000}]',
    'db.findMany ["app_config",{"where":{"key":"draft_override:doc-1"},"limit":1}]',
    'db.findMany ["prep_state",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["prep_order_state",{"where":{"proforma_document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"packaging_policy"},"limit":1}]',
    'db.findMany ["prep_meta",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["variant_sku",{"where":{"product_source":"shopify","product_id":{"in":["V1"]}},"limit":1}]',
    'db.findMany ["app_config",{"where":{"key":"sender_address"},"limit":1}]',
    'executeTool ["kernel:contacts_read",{"contactId":"contact-1"}]',
    'executeTool ["kernel:contacts_addresses_list",{"contactId":"contact-1","role":"delivery"}]',
    'db.findMany ["prep_order_state",{"where":{"order_key":"doc:doc-1"},"limit":1}]',
    'executeTool ["invoicing:documents_get",{"id":"doc-1"}]',
    'executeTool ["kernel:product_attributes_list",{"skus":["V1"]}]',
    'executeTool ["kernel:document_rules_match",{"recordType":"shipping:order","records":[{"id":"doc-1","skus":["V1"]}]}]',
    'db.findMany ["prep_state",{"where":{"document_ref":"doc-1"},"limit":1}]',
    'db.findMany ["prep_state",{"where":{"document_ref":{"in":["doc-1"]}},"limit":1000}]',
  ],
}

const PRINT = process.env.CALL_SEQUENCE_PRINT === "1"
const check = (name: keyof typeof FROZEN, calls: string[]) => {
  if (PRINT) console.log(`@@${name}\n${JSON.stringify(calls, null, 2)}`)
  expect(calls).toEqual(FROZEN[name])
}

describe("Boxtal entries make the same bridge calls (pinned)", () => {
  it("create_shipment, success", async () => {
    const { ctx, calls } = run()
    const res = await createShipment(ctx, CREATE_INPUT)
    expect(res.error).toBeUndefined()
    check("create_success", calls)
  })

  it("create_shipment, create_uncertain", async () => {
    const { ctx, calls } = run([{ status: 503, body: "" }])
    const res = await createShipment(ctx, CREATE_INPUT)
    expect(res.error?.code).toBe("create_uncertain")
    check("create_uncertain", calls)
  })

  it("createShipmentPreflight", async () => {
    const { ctx, calls } = run()
    expect(await createShipmentPreflight(ctx, CREATE_INPUT)).toEqual({ ok: true })
    check("create_preflight", calls)
  })

  it("quote on the draft", async () => {
    const { ctx, calls } = run()
    const res = await quote(ctx, { draft_id: INVOICE.id })
    expect(res.error).toBeUndefined()
    check("quote", calls)
  })

  it("cancel_shipment on a Boxtal row", async () => {
    const { ctx, calls } = run([], seedRow)
    const res = await cancelShipment(ctx, { id: "ord-9" })
    expect(res.order_status).toBe("CANCELLED")
    check("cancel", calls)
  })

  it("print_pack on a Boxtal row", async () => {
    const { ctx, calls } = run([], seedRow)
    await printPack(ctx, { shipment_id: ROW_ID })
    check("print_pack", calls)
  })
})

describe("the create_shipment card's context on a Boxtal buy", () => {
  it("create_card_context reads what shipment_draft_get read, with or without backend boxtal", async () => {
    const lines = [{ line_id: "line-1", quantity: 1 }]
    const before = run()
    await shipmentDraftGetHandler({ draft_id: "doc-1", lines }, before.ctx)
    expect(before.calls.length).toBeGreaterThan(0)
    for (const backend of [undefined, "boxtal"]) {
      const now = run()
      await createCardContext(now.ctx, {
        draft_id: "doc-1",
        lines,
        offer_code: CREATE_INPUT.offer_code,
        recipient_address: CREATE_INPUT.recipient_address,
        ...(backend ? { backend } : {}),
      })
      expect(now.calls).toEqual(before.calls)
    }
  })
})

describe("the recorder sees a leaked read", () => {
  it("one extra config read on the Boxtal path changes the sequence", async () => {
    const { ctx, calls } = run()
    await ctx.db.findMany("app_config", { where: { key: "dhl_quota_per_day" } })
    await createShipment(ctx, CREATE_INPUT)
    expect(calls).not.toEqual(FROZEN.create_success)
  })
})
