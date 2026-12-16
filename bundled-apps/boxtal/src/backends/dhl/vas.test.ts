// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DDP per destination (S19, D5) and insurance (S20, D6, DT-15): a destination in the DDP markets
// gets incoterm DDP, VAS DD and the duties-taxes account, every other one DAP with neither; cover
// (`II`, the declared value in its currency) follows the per-shipment override, else the setting
// when the declared value reaches the threshold in the same currency.
import { describe, expect, it } from "bun:test"
import { createMockDb } from "../../test-db"
import { carrierReferenceOf } from "../rows"
import type { CarrierCtx, CreateRequest, HostFetch } from "../types"
import CREATE_201 from "./__fixtures__/create/shipments-201-nondoc.json"
import { createBody } from "./create"
import { DhlBackendTestAccess, dhlBackend } from "./index"
import type { DhlInsurance } from "./settings"

const NOW = Date.UTC(2026, 11, 16, 9, 0, 0)
const OFF: DhlInsurance = { mode: "off", threshold: 0, currency: "EUR" }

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
      type: "BUSINESS",
      contact: {
        email: "o@acme.example",
        phone: "+441234567890",
        company: "Acme",
        lastName: "Lee",
        firstName: "Ann",
      },
      location: {
        city: "London",
        street: "1 High St",
        postalCode: "EC1A 1BB",
        countryIsoCode: "GB",
      },
    },
    parcels: [{ weight: 1, length: 30, width: 20, height: 10 }],
    declared: { total: 500, currency: "EUR" },
    customs: {
      attach: true,
      reason: "SALE",
      articles: [
        {
          description: "Touchpad",
          quantity: 1,
          unitWeight: 0.5,
          unitValue: { value: 500, currency: "EUR" },
          invoiceUnitValue: { value: 500, currency: "EUR" },
          originCountry: "FR",
          tariffNumber: "851762",
        },
      ],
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

function body(req: CreateRequest, ddpMarkets: string[] = [], insurance: DhlInsurance = OFF) {
  return createBody(req, { accountNumber: "123456789", nowMs: NOW, ddpMarkets, insurance })
}

function vas(b: ReturnType<typeof body>): string[] {
  return (b.valueAddedServices ?? []).map((v) => v.serviceCode)
}

describe("DDP per destination (S19)", () => {
  it("a DDP market: incoterm DDP, VAS DD, the duties-taxes account", () => {
    const b = body(request(), ["GB"])
    expect(b.content.incoterm).toBe("DDP")
    expect(vas(b)).toContain("DD")
    expect(b.accounts).toEqual([
      { typeCode: "shipper", number: "123456789" },
      { typeCode: "duties-taxes", number: "123456789" },
    ])
  })

  it("B3 L2: a listed destination on a lane without customs (FR->DE) stays DAP", () => {
    const req = request({
      to: {
        ...request().to,
        location: { city: "Berlin", street: "1 Str", postalCode: "10115", countryIsoCode: "DE" },
      },
      customs: { ...request().customs, attach: false },
    })
    const b = body(req, ["DE", "FR"])
    expect(b.content.incoterm).toBe("DAP")
    expect(vas(b)).not.toContain("DD")
    expect(b.accounts).toEqual([{ typeCode: "shipper", number: "123456789" }])
  })

  it("any other destination: DAP, no DD, no duties account", () => {
    const b = body(request(), ["US"])
    expect(b.content.incoterm).toBe("DAP")
    expect(vas(b)).not.toContain("DD")
    expect(b.accounts).toEqual([{ typeCode: "shipper", number: "123456789" }])
  })

  it("the default (no markets) is DAP everywhere", () => {
    expect(body(request()).content.incoterm).toBe("DAP")
  })
})

describe("insurance (S20)", () => {
  const above = (threshold: number, currency = "EUR"): DhlInsurance => ({
    mode: "above_threshold",
    threshold,
    currency,
  })
  const rows: Array<[string, Partial<CreateRequest>, DhlInsurance, boolean]> = [
    ["off: no cover", {}, OFF, false],
    ["at the threshold: cover", {}, above(500), true],
    ["below the threshold: none", {}, above(501), false],
    ["override true with the setting off: cover", { insured: true }, OFF, true],
    ["override false above the threshold: none", { insured: false }, above(100), false],
    ["threshold in another currency: none", {}, above(100, "USD"), false],
  ]
  for (const [name, patch, setting, covered] of rows) {
    it(name, () => {
      const b = body(request(patch), [], setting)
      const ii = (b.valueAddedServices ?? []).find((v) => v.serviceCode === "II")
      if (covered) expect(ii).toEqual({ serviceCode: "II", value: 500, currency: "EUR" })
      else expect(ii).toBeUndefined()
    })
  }
})

describe("dhlBackend.create reads the settings", () => {
  it("DDP market and insurance from app_config reach the body", async () => {
    const posts: Array<Record<string, unknown>> = []
    const fetch: HostFetch = async (_url, o) => {
      const parsed: unknown = JSON.parse(o?.body ?? "{}")
      posts.push(typeof parsed === "object" && parsed !== null ? { ...parsed } : {})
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
      db: createMockDb({
        seed: {
          app_config: [
            { id: "c1", key: "dhl_ddp_markets", value: ["GB"] },
            {
              id: "c2",
              key: "dhl_insurance",
              value: { mode: "above_threshold", threshold: 100, currency: "EUR" },
            },
          ],
        },
      }),
    }
    await dhlBackend.create(ctx, request())
    DhlBackendTestAccess.reset()
    const sent = posts[0] ?? {}
    expect(sent.content).toMatchObject({ incoterm: "DDP" })
    expect(sent.valueAddedServices).toEqual([
      { serviceCode: "DD" },
      { serviceCode: "II", value: 500, currency: "EUR" },
    ])
  })
})
