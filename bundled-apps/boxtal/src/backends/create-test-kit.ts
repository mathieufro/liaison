// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Test support for the create_shipment seam tests (create-decisions, sync-label): one invoice
// draft, a recording Boxtal fetch, a typed tool ctx over the mock db, and a scripted fake backend.
// Imported only by `*.test.ts`.
import type { BoxtalToolCtx } from "../ctx"
import { createMockDb, type MockDb } from "../test-db"
import type {
  BackendId,
  CarrierBackend,
  CarrierErrorKind,
  CarrierOp,
  CreateOutcome,
  CreateRequest,
  HostFetch,
  NeutralCarrierError,
  NeutralOffer,
} from "./types"

export const SENDER_PARTY = {
  name: "Fabrikam SAS",
  company: "Fabrikam SAS",
  email: "ship@fabrikam.example",
  phone: "+33123456789",
  street: "10 Rue de Rivoli",
  city: "Paris",
  postalCode: "75001",
  countryIsoCode: "FR",
}

export const RECIPIENT_ADDRESS = {
  name: "Acme Corp",
  email: "ops@acme.example",
  phone: "+12125550100",
  street: "350 5th Ave",
  city: "New York",
  postalCode: "10118",
  countryIsoCode: "US",
  state: "NY",
}

export const INVOICE = {
  id: "doc-1",
  currency: "EUR",
  incoterm: "DAP",
  counterparty_country: "US",
  counterparty_name: "Acme Corp",
  counterparty_contact_id: "contact-1",
  lines: [
    {
      id: "line-1",
      description: "Touchpad",
      quantity: 1,
      unit_price_minor: "10000",
      hs_code: "851762",
      country_of_origin: "FR",
      customs_description: "Tessera touchpad",
      product_source: "shopify",
      external_id: "V1",
    },
  ],
}

export const CREATE_INPUT = {
  draft_id: "doc-1",
  offer_code: "CHRP-Chrono18",
  recipient_phone: "+12125550100",
  recipient_address: RECIPIENT_ADDRESS,
  quoted_price_ttc: 9.36,
}

export const MULTI_XML = `<?xml version="1.0"?><cotation><shipment>
  <offer><mode>COM</mode><operator><code>CHRP</code><label>Chronopost</label></operator><service><code>Chrono18</code><label>Chrono 18</label></service><price><currency>EUR</currency><tax-exclusive>7.80</tax-exclusive><tax-inclusive>9.36</tax-inclusive></price><collection><date>2026-06-01</date></collection><delivery><date>2026-06-02</date><type><code>DELIVERY</code></type></delivery></offer>
</shipment></cotation>`

export type Answer = { status: number; body: string }
export type PostAnswer = Answer | { throws: unknown }

export interface Call {
  url: string
  method: string
  body?: string
}

/** The upstream Boxtal answers: the cotation, and the create POST from `post` (in order). */
export function boxtalFetch(post: PostAnswer[]): { fetch: HostFetch; calls: Call[] } {
  const calls: Call[] = []
  const queue = [...post]
  const json = (content: unknown): Answer => ({
    status: 200,
    body: JSON.stringify({ status: 200, timestamp: "t", content }),
  })
  const fetch: HostFetch = async (url, o) => {
    const method = o?.method ?? "GET"
    calls.push({ url, method, body: o?.body })
    const reply = (a: Answer) => ({ status: a.status, headers: {}, body: a.body })
    if (url.includes("/cotation")) return reply({ status: 200, body: MULTI_XML })
    if (url.endsWith("/shipping-order") && method === "POST") {
      const next = queue.shift() ?? json({ id: "ord-1", status: "PENDING" })
      if ("throws" in next) throw next.throws
      return reply(next)
    }
    if (url.includes("/tracking"))
      return reply(
        json([{ status: "ANNOUNCED", trackingNumber: "TRK1", trackingDateTime: "t", history: [] }]),
      )
    if (url.includes("/shipping-document")) return reply(json([]))
    return reply(json({}))
  }
  return { fetch, calls }
}

export function makeCtx(opts?: {
  fetch?: HostFetch
  seedPrepQuote?: boolean
  /** UUID-shaped row ids (print_pack and import_label_document look a row id up as a UUID). */
  uuidIds?: boolean
  /** Extra host bridges (label import, approval bookkeeping) for this ctx. */
  extra?: Partial<BoxtalToolCtx>
}): {
  ctx: BoxtalToolCtx
  db: MockDb
} {
  const db = createMockDb(
    {
      seed: {
        shipping_profile: [
          {
            id: "p1",
            product_source: "shopify",
            product_id: "V1",
            unit_weight: 0.5,
            solo_length: 30,
            solo_width: 20,
            solo_height: 10,
            content_category: "content:v1:10120",
          },
        ],
        app_config: [{ id: "cfg-sender", key: "sender_address", value: SENDER_PARTY }],
        ...(opts?.seedPrepQuote
          ? { prep_quote: [{ id: "pq-1", document_ref: "doc-1", offers: [], quote_error: null }] }
          : {}),
      },
    },
    { uuidIds: opts?.uuidIds },
  )
  const ctx: BoxtalToolCtx = {
    orgId: "org-1",
    db,
    fetch: opts?.fetch ?? boxtalFetch([]).fetch,
    executeTool: async (target) =>
      target === "invoicing:documents_search"
        ? { status: "completed", result: [INVOICE] }
        : { status: "completed", result: INVOICE },
    connections: {
      boxtal: {
        getSettings: async () => ({ values: { environment: "sandbox" }, missing: [] as string[] }),
      },
    },
    config: { get: async () => "whsecret", has: async () => true },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    ...opts?.extra,
  }
  return { ctx, db }
}

export const OFFER: NeutralOffer = {
  offer_code: "CHRP-Chrono18",
  carrier: "Chronopost",
  carrier_code: "CHRP",
  service: "Chrono 18",
  service_code: "Chrono18",
  price_ht: 7.8,
  price_ttc: 9.36,
  currency: "EUR",
  collection_date: "2026-06-01",
  delivery_date: "2026-06-02",
  insurance_ht: null,
  needs_relay_point: false,
  collection_type: "COMPANY",
  pickup_at_sender: true,
}

export class FakeRefusal extends Error {
  constructor(readonly kind: CarrierErrorKind) {
    super(`fake ${kind} refusal`)
  }
}

export function unused(name: string): never {
  throw new Error(`fake backend: ${name} not expected`)
}

/** A backend whose creates answer from `script` in order: an outcome, or a classified refusal. */
export function fakeBackend(
  id: BackendId,
  script: Array<CreateOutcome | FakeRefusal>,
  creates: CreateRequest[] = [],
  overrides: Partial<CarrierBackend> = {},
): CarrierBackend {
  const queue = [...script]
  return {
    id,
    sellerLabel: id,
    connection: id,
    capabilities: {
      asyncLabel: true,
      pushTracking: false,
      cancel: false,
      pickup: false,
      paperlessTrade: false,
      ddp: false,
      insurance: false,
      returns: false,
    },
    ready: async () => ({ ok: true, value: undefined }),
    quote: async () => [id === "boxtal" ? OFFER : { ...OFFER, backend: id }],
    create: async (_ctx, req) => {
      creates.push(req)
      const next = queue.shift()
      if (!next) return unused("create beyond the script")
      if (next instanceof FakeRefusal) throw next
      return next
    },
    getShipment: async () => unused("getShipment"),
    trackMany: async () => unused("trackMany"),
    listDocuments: async () => [],
    fetchDocument: async () => unused("fetchDocument"),
    cancel: async () => unused("cancel"),
    classifyError(err: unknown, op: CarrierOp): NeutralCarrierError | null {
      if (op !== "create" || !(err instanceof FakeRefusal)) return null
      return { kind: err.kind, code: `${err.kind}_code`, message: err.message }
    },
    carrierFamilyOf: () => "dhl",
    labelFormats: () => ["A4"],
    ...overrides,
  }
}

export const OUTCOME: CreateOutcome = {
  carrier_order_id: "CARRIER-1",
  order_status: "PENDING",
  tracking_number: "1234567890",
  carrier_shipment_ref: "SHIP-REF-1",
  label: null,
}

export function rowsOf(db: MockDb) {
  return db.__all("shipment").filter((r) => r.document_ref === "doc-1")
}
