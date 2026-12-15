// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `create_shipment` buys through the offer's backend and decides keep-or-release from the neutral
// error kind the backend classifies: `uncertain` keeps the reservation (a blind retry is refused),
// `address` releases it and records the refusal on the draft's cached quote, every other kind
// releases it. A non-Boxtal success writes the neutral columns; a Boxtal success writes exactly
// what it wrote before (A6). The second half runs the REAL Boxtal backend over a recording fetch:
// every create error branch keeps today's exact code, message and kept-or-released row, and the
// one POST of a success is byte-identical to the pre-seam body.
import { afterEach, describe, expect, it } from "bun:test"
import type { BoxtalToolCtx } from "../ctx"
import { createShipment } from "../shipment"
import { createMockDb, type MockDb } from "../test-db"
import { resetBackendsForTest, setBackendsForTest } from "./index"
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

afterEach(() => resetBackendsForTest())

const SENDER_PARTY = {
  name: "Fabrikam SAS",
  company: "Fabrikam SAS",
  email: "ship@fabrikam.example",
  phone: "+33123456789",
  street: "10 Rue de Rivoli",
  city: "Paris",
  postalCode: "75001",
  countryIsoCode: "FR",
}

const RECIPIENT_ADDRESS = {
  name: "Acme Corp",
  email: "ops@acme.example",
  phone: "+12125550100",
  street: "350 5th Ave",
  city: "New York",
  postalCode: "10118",
  countryIsoCode: "US",
  state: "NY",
}

const INVOICE = {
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

const CREATE_INPUT = {
  draft_id: "doc-1",
  offer_code: "CHRP-Chrono18",
  recipient_phone: "+12125550100",
  recipient_address: RECIPIENT_ADDRESS,
  quoted_price_ttc: 9.36,
}

const MULTI_XML = `<?xml version="1.0"?><cotation><shipment>
  <offer><mode>COM</mode><operator><code>CHRP</code><label>Chronopost</label></operator><service><code>Chrono18</code><label>Chrono 18</label></service><price><currency>EUR</currency><tax-exclusive>7.80</tax-exclusive><tax-inclusive>9.36</tax-inclusive></price><collection><date>2026-06-01</date></collection><delivery><date>2026-06-02</date><type><code>DELIVERY</code></type></delivery></offer>
</shipment></cotation>`

type Answer = { status: number; body: string }
type PostAnswer = Answer | { throws: unknown }

interface Call {
  url: string
  method: string
  body?: string
}

/** The upstream Boxtal answers: the cotation, and the create POST from `post` (in order). */
function boxtalFetch(post: PostAnswer[]): { fetch: HostFetch; calls: Call[] } {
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

function makeCtx(opts?: { fetch?: HostFetch; seedPrepQuote?: boolean }): {
  ctx: BoxtalToolCtx
  db: MockDb
} {
  const db = createMockDb({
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
  })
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
  }
  return { ctx, db }
}

const OFFER: NeutralOffer = {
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

class FakeRefusal extends Error {
  constructor(readonly kind: CarrierErrorKind) {
    super(`fake ${kind} refusal`)
  }
}

function unused(name: string): never {
  throw new Error(`fake backend: ${name} not expected`)
}

/** A backend whose creates answer from `script` in order: an outcome, or a classified refusal. */
function fakeBackend(
  id: BackendId,
  script: Array<CreateOutcome | FakeRefusal>,
  creates: CreateRequest[] = [],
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
  }
}

const OUTCOME: CreateOutcome = {
  carrier_order_id: "CARRIER-1",
  order_status: "PENDING",
  tracking_number: "1234567890",
  carrier_shipment_ref: "SHIP-REF-1",
  label: null,
}

function rowsOf(db: MockDb) {
  return db.__all("shipment").filter((r) => r.document_ref === "doc-1")
}

describe("create decisions from the neutral error kind (fake backend)", () => {
  it("uncertain: the row is kept create_uncertain and a second create is refused duplicate", async () => {
    setBackendsForTest([fakeBackend("boxtal", [new FakeRefusal("uncertain")])])
    const { ctx, db } = makeCtx()
    const res = await createShipment(ctx, CREATE_INPUT)
    expect(res.error).toEqual({ code: "uncertain_code", message: "fake uncertain refusal" })
    expect(rowsOf(db).map((r) => r.link_state)).toEqual(["create_uncertain"])
    const again = await createShipment(ctx, CREATE_INPUT)
    expect(again.error?.code).toBe("duplicate")
  })

  it("validation: the reservation is released and a retry goes through", async () => {
    const creates: CreateRequest[] = []
    setBackendsForTest([fakeBackend("boxtal", [new FakeRefusal("validation"), OUTCOME], creates)])
    const { ctx, db } = makeCtx()
    const res = await createShipment(ctx, CREATE_INPUT)
    expect(res.error).toEqual({ code: "validation_code", message: "fake validation refusal" })
    expect(rowsOf(db)).toHaveLength(0)
    const retry = await createShipment(ctx, CREATE_INPUT)
    expect(retry.error).toBeUndefined()
    expect(creates).toHaveLength(2)
  })

  it("address: released, and the draft's cached quote carries the refusal text", async () => {
    setBackendsForTest([fakeBackend("boxtal", [new FakeRefusal("address")])])
    const { ctx, db } = makeCtx({ seedPrepQuote: true })
    const res = await createShipment(ctx, CREATE_INPUT)
    expect(res.error).toEqual({ code: "address_code", message: "fake address refusal" })
    expect(rowsOf(db)).toHaveLength(0)
    expect(db.__all("prep_quote")[0]?.quote_error).toBe("fake address refusal")
  })

  for (const kind of ["auth", "quota"] as const) {
    it(`${kind}: released, nothing recorded on the draft's cached quote`, async () => {
      setBackendsForTest([fakeBackend("boxtal", [new FakeRefusal(kind)])])
      const { ctx, db } = makeCtx({ seedPrepQuote: true })
      const res = await createShipment(ctx, CREATE_INPUT)
      expect(res.error).toEqual({ code: `${kind}_code`, message: `fake ${kind} refusal` })
      expect(rowsOf(db)).toHaveLength(0)
      expect(db.__all("prep_quote")[0]?.quote_error).toBeNull()
    })
  }

  it("a non-Boxtal success writes the neutral columns and leaves boxtal_order_id empty", async () => {
    const creates: CreateRequest[] = []
    setBackendsForTest([fakeBackend("dhl_express", [OUTCOME], creates)])
    const { ctx, db } = makeCtx()
    const res = await createShipment(ctx, CREATE_INPUT)
    expect(res.error).toBeUndefined()
    expect(creates).toHaveLength(1)
    expect(creates[0]?.offer_code).toBe("CHRP-Chrono18")
    const [row] = rowsOf(db)
    expect(row?.link_state).toBe("created")
    expect(row?.carrier_backend).toBe("dhl_express")
    expect(row?.carrier_order_id).toBe("CARRIER-1")
    expect(row?.carrier_shipment_ref).toBe("SHIP-REF-1")
    expect(row?.boxtal_order_id ?? null).toBeNull()
    expect(row?.tracking_number).toBe("1234567890")
  })

  it("a Boxtal success writes no neutral column (A6)", async () => {
    const { fetch } = boxtalFetch([])
    const { ctx, db } = makeCtx({ fetch })
    const res = await createShipment(ctx, CREATE_INPUT)
    expect(res.error).toBeUndefined()
    const [row] = rowsOf(db)
    expect(row?.boxtal_order_id).toBe("ord-1")
    expect(row && "carrier_backend" in row).toBe(false)
    expect(row && "carrier_order_id" in row).toBe(false)
    expect(row && "carrier_shipment_ref" in row).toBe(false)
  })
})

const UNCERTAIN_MESSAGE =
  "Boxtal returned a server error; verify the order in the Boxtal dashboard before retrying."
const unknownMessage = (detail: string) =>
  `Boxtal did not confirm the shipment (${detail}). ` +
  "Check the order in the Boxtal dashboard before retrying, so a second label is not bought."

interface RealRow {
  name: string
  post: PostAnswer[]
  error: { code: string; message: string }
  kept: boolean
}

const REAL_ROWS: RealRow[] = [
  {
    name: "503 -> create_uncertain, kept",
    post: [{ status: 503, body: "" }],
    error: { code: "create_uncertain", message: UNCERTAIN_MESSAGE },
    kept: true,
  },
  {
    name: "504 -> create_uncertain, kept",
    post: [{ status: 504, body: "" }],
    error: { code: "create_uncertain", message: UNCERTAIN_MESSAGE },
    kept: true,
  },
  {
    name: "403 -> validation with Boxtal's reason, released",
    post: [{ status: 403, body: JSON.stringify({ message: "forbidden for this account" }) }],
    error: {
      code: "validation",
      message: "Boxtal rejected the shipment (403): forbidden for this account",
    },
    kept: false,
  },
  {
    name: "200 non-JSON -> validation (raw slice), released",
    post: [{ status: 200, body: "<html>oops</html>" }],
    error: { code: "validation", message: "Boxtal rejected the shipment (200): <html>oops</html>" },
    kept: false,
  },
  {
    name: "401 after refresh -> validation, released",
    post: [
      { status: 401, body: "" },
      { status: 401, body: "" },
    ],
    error: { code: "validation", message: "Boxtal rejected the shipment (401)" },
    kept: false,
  },
  {
    name: "429 -> validation, released",
    post: [{ status: 429, body: "" }],
    error: { code: "validation", message: "Boxtal rejected the shipment (429)" },
    kept: false,
  },
  {
    name: "422 naming Phone and InvalidPaymentException -> the phone wins, released",
    post: [
      {
        status: 422,
        body: JSON.stringify({
          messages: [{ severity: "ERROR", text: "Phone missing" }],
          errors: [{ code: "InvalidPaymentException" }],
        }),
      },
    ],
    error: { code: "validation", message: "recipient phone invalid: Phone missing" },
    kept: false,
  },
  {
    name: "fetch throws TypeError -> unknown, kept",
    post: [{ throws: new TypeError("fetch failed") }],
    error: { code: "unknown", message: unknownMessage("fetch failed") },
    kept: true,
  },
  {
    name: "IPC-flattened plain Error '(500)' -> unknown, kept",
    post: [{ throws: new Error("Boxtal v3 POST /shipping/v3.1/shipping-order failed (500)") }],
    error: {
      code: "unknown",
      message: unknownMessage("Boxtal v3 POST /shipping/v3.1/shipping-order failed (500)"),
    },
    kept: true,
  },
  {
    name: "a thrown string -> unknown, kept",
    post: [{ throws: "boom" }],
    error: { code: "unknown", message: unknownMessage("boom") },
    kept: true,
  },
]

// The create POST body of CREATE_INPUT, captured from the pre-seam create path (createShipment
// with the private buildCreateDraft) and frozen: any drift in a key, its order or a value fails.
const FROZEN_CREATE_BODY =
  '{"shippingOfferCode":"CHRP-Chrono18","insured":false,"labelType":"PDF_A4","shipment":{"packages":[{"weight":0.5,"length":30,"width":20,"height":10,"value":{"value":100,"currency":"EUR"}}],"fromAddress":{"type":"BUSINESS","contact":{"email":"ship@fabrikam.example","phone":"+33123456789","company":"Fabrikam SAS","firstName":"Fabrikam","lastName":"SAS"},"location":{"city":"Paris","street":"10 Rue de Rivoli","postalCode":"75001","countryIsoCode":"FR"}},"toAddress":{"type":"BUSINESS","contact":{"email":"ops@acme.example","phone":"+12125550100","firstName":"Acme","lastName":"Corp"},"location":{"city":"New York","street":"350 5th Ave","postalCode":"10118","countryIsoCode":"US","state":"NY"}},"content":{"id":"content:v1:10120","description":""},"externalId":"doc-1","customsDeclaration":{"reason":"SALE","articles":[{"description":"Tessera touchpad","quantity":1,"unitWeight":0.5,"unitValue":{"value":100,"currency":"EUR"},"originCountry":"FR","tariffNumber":"851762"}]}},"expectedTakingOverDate":"2026-06-01"}'

describe("create through the real Boxtal backend keeps today's answers", () => {
  for (const row of REAL_ROWS) {
    it(row.name, async () => {
      const { fetch } = boxtalFetch(row.post)
      const { ctx, db } = makeCtx({ fetch })
      const res = await createShipment(ctx, CREATE_INPUT)
      expect(res.error).toEqual(row.error)
      const rows = rowsOf(db)
      if (row.kept) expect(rows.map((r) => r.link_state)).toEqual(["create_uncertain"])
      else expect(rows).toHaveLength(0)
    })
  }

  it("a success makes exactly one create POST, byte-identical to the pre-seam body", async () => {
    const { fetch, calls } = boxtalFetch([])
    const { ctx } = makeCtx({ fetch })
    const res = await createShipment(ctx, CREATE_INPUT)
    expect(res.error).toBeUndefined()
    const posts = calls.filter((c) => c.url.endsWith("/shipping-order") && c.method === "POST")
    expect(posts).toHaveLength(1)
    expect(posts[0]?.body).toBe(FROZEN_CREATE_BODY)
  })
})
