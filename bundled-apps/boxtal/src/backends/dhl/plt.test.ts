// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL Paperless Trade (S18 rest, D3, DT-5, DT-6): `WY` and our invoicing PDF go with the create
// only on a customs-declarable lane whose rated product lists `WY`, when the PDF loads and the
// body stays under the host's request cap; `INV` for a sale invoice, `PNV` for a proforma; never
// `bypassPLTError`. A lone WY-lane refusal is retried once without WY (nothing was created),
// when the time budget still allows a create; any other refusal is not retried.
import { afterEach, describe, expect, it } from "bun:test"
import { createMockDb } from "../../test-db"
import { carrierReferenceOf } from "../rows"
import type { CarrierCtx, CreateRequest, HostFetch, NeutralOffer } from "../types"
import CREATE_201 from "./__fixtures__/create/shipments-201-nondoc.json"
import { DhlBackendTestAccess, dhlBackend } from "./index"
import { PLT_BODY_MAX_BYTES, utf8ByteLength } from "./plt"
import { dhlOffer } from "./rates.testutil"

afterEach(() => DhlBackendTestAccess.reset())

const NOW = Date.UTC(2026, 11, 16, 9, 0, 0)
const PDF =
  "JVBERi0xLjQKJcfsj6IKMSAwIG9iago8PC9UeXBlL0NhdGFsb2c+PgplbmRvYmoKdHJhaWxlcgo8PD4+CiUlRU9G"

const WY_OFFER: NeutralOffer = dhlOffer(120, 20)
const PLAIN_OFFER: NeutralOffer = {
  ...WY_OFFER,
  vas_available: (WY_OFFER.vas_available ?? []).filter((c) => c !== "WY"),
}

function request(patch: Partial<CreateRequest> = {}, pdf: string | null = PDF): CreateRequest {
  return {
    offer_code: "P",
    offer: WY_OFFER,
    from: {
      type: "BUSINESS",
      contact: {
        email: "ship@fabrikam.example",
        phone: "+33123456789",
        company: "Fabrikam SAS",
        lastName: "Martin",
        firstName: "Claire",
      },
      location: {
        city: "Paris",
        street: "10 Rue de Rivoli",
        postalCode: "75001",
        countryIsoCode: "FR",
      },
    },
    to: {
      type: "BUSINESS",
      contact: {
        email: "ops@acme.example",
        phone: "+12125550100",
        company: "Acme Corp",
        lastName: "Lee",
        firstName: "Ann",
      },
      location: {
        city: "New York",
        state: "NY",
        street: "350 5th Ave",
        postalCode: "10118",
        countryIsoCode: "US",
      },
    },
    parcels: [{ weight: 1, length: 30, width: 20, height: 10 }],
    declared: { total: 100, currency: "EUR" },
    customs: {
      attach: true,
      reason: "SALE",
      articles: [
        {
          description: "Touchpad",
          quantity: 1,
          unitWeight: 0.5,
          unitValue: { value: 100, currency: "EUR" },
          invoiceUnitValue: { value: 100, currency: "EUR" },
          originCountry: "FR",
          tariffNumber: "851762",
        },
      ],
      anchor: { kind: "invoice", number: "INV-1", date: "2026-12-10", pdfBase64: async () => pdf },
    },
    content_code: null,
    external_id: "#1001",
    label_format: "PDF_A4",
    carrier_reference: carrierReferenceOf("#1001", "3f2a9c41-7d0e-4b6a-9f00-123456789abc"),
    registration: {
      shipper_vat: null,
      shipper_eori: "FR12345678900012",
      sdt: null,
      receiver_vat: null,
    },
    ...patch,
  }
}

type Answer = { status: number; body: string }

const WY_REFUSED: Answer = {
  status: 400,
  body: JSON.stringify({
    title: "Bad request",
    status: "400",
    detail:
      "7008: Requested product(s) not available. serviceCode 'WY' not available for this lane",
  }),
}

function harness(answers: Answer[], onPost?: () => void) {
  const posts: Array<Record<string, unknown>> = []
  const urls: string[] = []
  const queue = [...answers]
  const fetch: HostFetch = async (url, o) => {
    urls.push(url)
    const parsed: unknown = JSON.parse(o?.body ?? "{}")
    posts.push(typeof parsed === "object" && parsed !== null ? { ...parsed } : {})
    onPost?.()
    const a = queue.shift() ?? { status: 201, body: JSON.stringify(CREATE_201) }
    return { status: a.status, headers: {}, body: a.body }
  }
  const ctx: CarrierCtx = {
    fetch,
    connections: {
      dhl_express: {
        getSettings: async () => ({
          values: { environment: "test", accountNumber: "123456789" },
          missing: [] as string[],
        }),
      },
    },
    db: createMockDb(),
  }
  return { ctx, posts, urls }
}

function vasCodes(body: Record<string, unknown> | undefined): string[] {
  const vas = body?.valueAddedServices
  if (!Array.isArray(vas)) return []
  return vas.map((v) =>
    typeof v === "object" && v !== null && "serviceCode" in v ? String(v.serviceCode) : "",
  )
}

describe("Paperless Trade (S18, DT-5, DT-6)", () => {
  it("runs where the app sandbox runs: no TextEncoder (the host deletes it)", async () => {
    DhlBackendTestAccess.setNow(() => NOW)
    const h = harness([])
    const saved = globalThis.TextEncoder
    Reflect.deleteProperty(globalThis, "TextEncoder")
    try {
      const out = await dhlBackend.create(h.ctx, request())
      expect(out.paperless_trade).toEqual({ requested: true, accepted: true })
    } finally {
      globalThis.TextEncoder = saved
    }
  })

  it("counts the body in UTF-8 bytes, multi-byte characters included", () => {
    for (const text of ["abc", "Gen\u00e8ve", "\u20ac 5", "\ud83d\udce6 box"]) {
      expect(utf8ByteLength(text)).toBe(Buffer.byteLength(text, "utf8"))
    }
  })

  it("a lane whose product has no WY: no WY, no document image", async () => {
    DhlBackendTestAccess.setNow(() => NOW)
    const h = harness([])
    const out = await dhlBackend.create(h.ctx, request({ offer: PLAIN_OFFER }))
    expect(h.posts).toHaveLength(1)
    expect(vasCodes(h.posts[0])).not.toContain("WY")
    expect(h.posts[0]?.documentImages).toBeUndefined()
    expect(out.paperless_trade).toEqual({ requested: false, accepted: false })
  })

  it("a WY lane: WY and our invoice PDF as INV", async () => {
    DhlBackendTestAccess.setNow(() => NOW)
    const h = harness([])
    const out = await dhlBackend.create(h.ctx, request())
    expect(vasCodes(h.posts[0])).toContain("WY")
    expect(h.posts[0]?.documentImages).toEqual([
      { typeCode: "INV", imageFormat: "PDF", content: PDF },
    ])
    expect(out.paperless_trade).toEqual({ requested: true, accepted: true })
  })

  it("a proforma anchor is sent as PNV", async () => {
    DhlBackendTestAccess.setNow(() => NOW)
    const h = harness([])
    const req = request()
    const anchor = req.customs.anchor
    if (!anchor) throw new Error("fixture")
    await dhlBackend.create(h.ctx, {
      ...req,
      customs: { ...req.customs, anchor: { ...anchor, kind: "proforma" } },
    })
    expect(h.posts[0]?.documentImages).toEqual([
      { typeCode: "PNV", imageFormat: "PDF", content: PDF },
    ])
  })

  it("a lone WY-lane refusal: exactly two POSTs, the second without WY or images (DT-5)", async () => {
    DhlBackendTestAccess.setNow(() => NOW)
    const h = harness([WY_REFUSED])
    const out = await dhlBackend.create(h.ctx, request({ deadline_ms: 29_000 }))
    expect(h.posts).toHaveLength(2)
    expect(vasCodes(h.posts[0])).toContain("WY")
    expect(vasCodes(h.posts[1])).not.toContain("WY")
    expect(h.posts[1]?.documentImages).toBeUndefined()
    expect(out.paperless_trade).toEqual({ requested: true, accepted: false })
    for (const url of h.urls) expect(url).not.toContain("bypassPLTError")
    for (const post of h.posts) expect(post).not.toHaveProperty("bypassPLTError")
  })

  it("the WY refusal with an address problem too: no retry, the address refusal", async () => {
    DhlBackendTestAccess.setNow(() => NOW)
    const mixed: Answer = {
      status: 400,
      body: JSON.stringify({
        title: "Bad request",
        status: "400",
        detail: "Multiple problems found, see Additional Details",
        additionalDetails: [
          "7008: Requested product(s) not available. serviceCode 'WY' not available for this lane",
          "1001: The requested postal code is invalid /receiverDetails/postalAddress/postalCode",
        ],
      }),
    }
    const h = harness([mixed])
    const err = await dhlBackend.create(h.ctx, request()).catch((e: unknown) => e)
    expect(h.posts).toHaveLength(1)
    expect(dhlBackend.classifyError(err, "create")?.code).toBe("address_refused")
  })

  it("the WY refusal with too little time left: one POST only, create_budget_low", async () => {
    let now = NOW
    DhlBackendTestAccess.setNow(() => now)
    const h = harness([WY_REFUSED], () => {
      now = NOW + 45_000
    })
    const err = await dhlBackend
      .create(h.ctx, request({ deadline_ms: 29_000 }))
      .catch((e: unknown) => e)
    expect(h.posts).toHaveLength(1)
    const c = dhlBackend.classifyError(err, "create")
    expect(c?.code).toBe("create_budget_low")
    expect(c?.kind).not.toBe("uncertain")
  })

  it("no PDF bytes: no WY", async () => {
    DhlBackendTestAccess.setNow(() => NOW)
    const h = harness([])
    const out = await dhlBackend.create(h.ctx, request({}, null))
    expect(vasCodes(h.posts[0])).not.toContain("WY")
    expect(h.posts[0]?.documentImages).toBeUndefined()
    expect(out.paperless_trade).toEqual({ requested: false, accepted: false })
  })

  it("a body over the request cap: no WY", async () => {
    DhlBackendTestAccess.setNow(() => NOW)
    const h = harness([])
    await dhlBackend.create(h.ctx, request({}, "A".repeat(PLT_BODY_MAX_BYTES)))
    expect(vasCodes(h.posts[0])).not.toContain("WY")
    expect(h.posts[0]?.documentImages).toBeUndefined()
  })

  it("a lane without customs never asks for WY nor loads the PDF", async () => {
    DhlBackendTestAccess.setNow(() => NOW)
    const h = harness([])
    let loads = 0
    const req = request()
    const out = await dhlBackend.create(h.ctx, {
      ...req,
      to: {
        ...req.to,
        location: { city: "Lyon", street: "1 Rue A", postalCode: "69001", countryIsoCode: "FR" },
      },
      customs: {
        ...req.customs,
        attach: false,
        anchor: {
          kind: "invoice",
          number: "INV-1",
          date: "2026-12-10",
          pdfBase64: async () => {
            loads++
            return PDF
          },
        },
      },
    })
    expect(vasCodes(h.posts[0])).not.toContain("WY")
    expect(loads).toBe(0)
    // No customs at all: the shipment records no Paperless Trade state, so its detail shows no
    // customs line (the print pack holds one invoice copy, not the three of an export).
    expect(out.paperless_trade).toBeUndefined()
  })
})
