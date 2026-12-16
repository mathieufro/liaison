// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL create (S17 core, A31, A33): the body carries only schema keys, the label template per
// format, the waybill copy only for a customs-declarable shipment (account hidden), never DHL's
// invoice or receipt, a per-reservation CU reference, a planned time after now and no
// `bypassPLTError`; the published 201 answer maps to an AWB, piece ids, every label in order,
// the unrequested invoice dropped, and a 2xx without an AWB is an unknown outcome.
import { afterEach, describe, expect, it } from "bun:test"
import { createMockDb } from "../../test-db"
import { carrierReferenceOf } from "../rows"
import type { CarrierCtx, CreateRequest, HostFetch } from "../types"
import CREATE_201 from "./__fixtures__/create/shipments-201-nondoc.json"
import { DhlTransportError } from "./client"
import { createBody, createOutcomeOf, LABEL_TEMPLATES } from "./create"
import { DhlBackendTestAccess, dhlBackend } from "./index"
import { plannedToUtcMs } from "./time"

afterEach(() => DhlBackendTestAccess.reset())

const NOW = Date.UTC(2026, 11, 16, 9, 0, 0)
const ACCOUNT = { accountNumber: "123456789", url: "/shipments" }

function request(patch: Partial<CreateRequest> = {}): CreateRequest {
  return {
    offer_code: "P",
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
      type: "RESIDENTIAL",
      contact: {
        email: "ann@example.com",
        phone: "+12125550100",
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
    parcels: [{ weight: 1.5, length: 30, width: 20, height: 10 }],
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
          originCountry: "FR",
          tariffNumber: "851762",
        },
      ],
    },
    content_code: null,
    external_id: "#1001",
    label_format: "PDF_A4",
    // A customs-declarable DHL create carries the shipper EORI (A15).
    registration: {
      shipper_vat: null,
      shipper_eori: "FR12345678900012",
      sdt: null,
      receiver_vat: null,
    },
    carrier_reference: carrierReferenceOf("#1001", "3f2a9c41-7d0e-4b6a-9f00-123456789abc"),
    ...patch,
  }
}

const domestic = (): CreateRequest => {
  const req = request()
  return {
    ...req,
    to: {
      ...req.to,
      location: { city: "Lyon", street: "1 Rue A", postalCode: "69001", countryIsoCode: "FR" },
    },
    customs: { ...req.customs, attach: false },
  }
}

const BODY_KEYS = [
  "plannedShippingDateAndTime",
  "pickup",
  "productCode",
  "localProductCode",
  "getRateEstimates",
  "accounts",
  "valueAddedServices",
  "outputImageProperties",
  "customerReferences",
  "identifiers",
  "customerDetails",
  "content",
  "documentImages",
  "onDemandDelivery",
  "requestOndemandDeliveryURL",
  "shipmentNotification",
  "prepaidCharges",
  "getTransliteratedResponse",
  "estimatedDeliveryDate",
  "getAdditionalInformation",
  "parentShipment",
]
const CONTENT_KEYS = [
  "packages",
  "areMorePackagesToBeAddedLater",
  "isCustomsDeclarable",
  "declaredValue",
  "declaredValueCurrency",
  "exportDeclaration",
  "description",
  "USFilingTypeValue",
  "incoterm",
  "unitOfMeasurement",
]
const IMAGE_OPTION_KEYS = [
  "typeCode",
  "templateName",
  "isRequested",
  "hideAccountNumber",
  "numberOfCopies",
]

describe("createBody", () => {
  it("carries only schema keys, the account, the party mapping and the content", () => {
    const body = createBody(request(), { accountNumber: "123456789", nowMs: NOW })
    for (const k of Object.keys(body)) expect(BODY_KEYS).toContain(k)
    for (const k of Object.keys(body.content)) expect(CONTENT_KEYS).toContain(k)
    for (const o of body.outputImageProperties.imageOptions)
      for (const k of Object.keys(o)) expect(IMAGE_OPTION_KEYS).toContain(k)
    expect(body.accounts).toEqual([{ typeCode: "shipper", number: "123456789" }])
    expect(body.productCode).toBe("P")
    expect(body.getRateEstimates).toBe(true)
    expect(body.pickup).toEqual({ isRequested: false })
    expect(body.content).toMatchObject({
      isCustomsDeclarable: true,
      declaredValue: 100,
      declaredValueCurrency: "EUR",
      description: "Touchpad",
      incoterm: "DAP",
      unitOfMeasurement: "metric",
    })
    expect(body.customerDetails.receiverDetails.contactInformation.companyName).toBe("Ann Lee")
  })

  it("label template per format", () => {
    for (const format of ["PDF_A4", "PDF_10x15"] as const) {
      const body = createBody(request({ label_format: format }), { accountNumber: "1", nowMs: NOW })
      expect(body.outputImageProperties.imageOptions[0]).toEqual({
        typeCode: "label",
        templateName: LABEL_TEMPLATES[format],
      })
    }
    expect(LABEL_TEMPLATES).toEqual({ PDF_A4: "ECOM26_84_A4_001", PDF_10x15: "ECOM26_A6_002" })
  })

  it("waybill asked only when customs-declarable; DHL invoice and receipt never", () => {
    const options = (req: CreateRequest) =>
      createBody(req, { accountNumber: "1", nowMs: NOW }).outputImageProperties
    const declarable = options(request())
    expect(declarable.splitTransportAndWaybillDocLabels).toBe(true)
    expect(declarable.encodingFormat).toBe("pdf")
    expect(declarable.imageOptions.slice(1)).toEqual([
      { typeCode: "waybillDoc", isRequested: true, hideAccountNumber: true },
      { typeCode: "invoice", isRequested: false },
      { typeCode: "shipmentReceipt", isRequested: false },
    ])
    expect(options(domestic()).imageOptions[1]).toEqual({
      typeCode: "waybillDoc",
      isRequested: false,
      hideAccountNumber: true,
    })
  })

  it("CU reference = carrier_reference (<= 35); two reservations of one order differ", () => {
    const a = carrierReferenceOf("#1001 Long order name from the shop", "3f2a9c41-7d0e-4b6a-9f00-1")
    const b = carrierReferenceOf("#1001 Long order name from the shop", "9b07e2d3-1111-4b6a-9f00-2")
    expect(a).not.toBe(b)
    expect(a.length).toBeLessThanOrEqual(35)
    expect(a).toBe("#1001 Long order name #3f2a9c417d0")
    const body = createBody(request({ carrier_reference: a }), { accountNumber: "1", nowMs: NOW })
    expect(body.customerReferences).toEqual([{ typeCode: "CU", value: a }])
  })

  it("the planned date is after now; a pickup is asked with its close time", () => {
    const body = createBody(
      request({ pickup: { requested: true, close_time: "17:30", location: "Front desk" } }),
      { accountNumber: "1", nowMs: NOW },
    )
    expect(plannedToUtcMs(body.plannedShippingDateAndTime) ?? 0).toBeGreaterThan(NOW)
    expect(body.pickup).toEqual({ isRequested: true, closeTime: "17:30", location: "Front desk" })
  })
})

describe("createOutcomeOf", () => {
  const req = request()

  it("the published answer: AWB, one piece, two labels, the invoice dropped", () => {
    const out = createOutcomeOf(CREATE_201, req, ACCOUNT)
    expect(out.carrier_order_id).toBe("1103733901")
    expect(out.tracking_number).toBe("1103733901")
    expect(out.order_status).toBe("CONFIRMED")
    expect(out.tracking_status).toBe("ANNOUNCED")
    expect(out.carrier_shipment_ref).toBeNull()
    expect(out.piece_ids).toEqual(["JD014600004617230770"])
    expect(out.label?.map((l) => l.filename)).toEqual([
      "dhl-label-1103733901-1.pdf",
      "dhl-label-1103733901-2.pdf",
    ])
    expect(out.label?.[0]?.mimeType).toBe("application/pdf")
    expect(out.documents).toEqual([])
    expect(out.requested_documents).toEqual(["waybill"])
    expect(out.pickup).toEqual({ requested: false, dispatch_confirmation_number: null })
    expect(out.charges).toBeNull()
  })

  it("a waybillDoc entry -> one waybill document; shipmentCharges BILLC -> charges", () => {
    const answer = structuredClone(CREATE_201)
    answer.documents.push({ imageFormat: "PDF", content: "JVBERi0xLjQK", typeCode: "waybillDoc" })
    const withCharges = {
      ...answer,
      dispatchConfirmationNumber: "PRG201220123456",
      warnings: ["Pickup requested for next business day"],
      shipmentCharges: [
        { currencyType: "BILLC", priceCurrency: "EUR", price: 147.88 },
        { currencyType: "BASEC", priceCurrency: "EUR", price: 147.88 },
      ],
    }
    const out = createOutcomeOf(withCharges, req, ACCOUNT)
    expect(out.documents?.map((d) => [d.kind, d.filename])).toEqual([
      ["waybill", "dhl-waybill-1103733901-1.pdf"],
    ])
    expect(out.charges).toEqual({ value: 147.88, currency: "EUR" })
    expect(out.pickup?.dispatch_confirmation_number).toBe("PRG201220123456")
    expect(out.warnings).toEqual(["Pickup requested for next business day"])
  })

  it("3 packages -> 3 piece ids (edge 18); no label -> label null", () => {
    const answer = structuredClone(CREATE_201)
    answer.packages = [1, 2, 3].map((n) => ({
      referenceNumber: n,
      trackingNumber: `JD0000000000000000${n}`,
      trackingUrl: "",
    }))
    answer.documents = []
    const out = createOutcomeOf(answer, req, ACCOUNT)
    expect(out.piece_ids).toHaveLength(3)
    expect(out.label).toBeNull()
  })

  it("2xx without shipmentTrackingNumber -> DhlTransportError (outcome unknown)", () => {
    const { shipmentTrackingNumber: _awb, ...noAwb } = CREATE_201
    expect(() => createOutcomeOf(noAwb, req, ACCOUNT)).toThrow(DhlTransportError)
    try {
      createOutcomeOf(noAwb, req, ACCOUNT)
    } catch (err) {
      expect(dhlBackend.classifyError(err, "create")?.kind).toBe("uncertain")
    }
  })
})

describe("dhlBackend.create", () => {
  it("one POST /shipments without bypassPLTError, with the deadline as the time hint", async () => {
    const calls: Array<{ url: string; opts: NonNullable<Parameters<HostFetch>[1]> }> = []
    const fetch: HostFetch = async (url, opts) => {
      calls.push({ url, opts: opts ?? {} })
      return { status: 201, headers: {}, body: JSON.stringify(CREATE_201) }
    }
    DhlBackendTestAccess.setNow(() => NOW)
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
    const out = await dhlBackend.create(
      ctx,
      request({ deadline_ms: 29_000, source_platform: "shopify" }),
    )
    expect(out.carrier_order_id).toBe("1103733901")
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe("https://express.api.dhl.com/mydhlapi/test/shipments")
    expect(calls[0]?.url).not.toContain("bypassPLTError")
    expect(calls[0]?.opts.method).toBe("POST")
    expect(calls[0]?.opts.timeoutMs).toBe(29_000)
    expect(calls[0]?.opts.headers?.["Webstore-Platform-Name"]).toBe("Shopify")
  })
})
