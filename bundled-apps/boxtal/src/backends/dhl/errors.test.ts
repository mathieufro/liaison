// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL answers become neutral carrier errors (spec "DHL -> neutral errors", A36). Errors are built
// through the real client from the YAML examples (fixtures) and hand-built problem bodies.
import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { CarrierErrorKind, CarrierOp, HostFetch, NeutralCarrierError } from "../types"
import { createDhlClient, DhlNotSentError, DhlQuotaError, DhlTransportError } from "./client"
import { classifyDhlError } from "./errors"
import type { QuotaMeter } from "./quota-meter"

const ACCOUNT = "123456789"
/** The account as a whole number (B-8: a longer number that contains its digits is another number). */
const ACCOUNT_RUN = new RegExp(`(?<!\\d)${ACCOUNT}(?!\\d)`)
const FIXTURES = join(import.meta.dir, "__fixtures__", "errors")
const fixture = (name: string) => readFileSync(join(FIXTURES, `${name}.json`), "utf8")

const OPEN_METER: QuotaMeter = {
  before: async () => ({ allowed: true }),
  exhausted: async () => {},
}

/** The error the client raises for one answer (or one fetch throw). */
async function errorFor(answer: { status: number; body: string } | { throws: unknown }) {
  const fetch: HostFetch = async () => {
    if ("throws" in answer) throw answer.throws
    return { status: answer.status, headers: {}, body: answer.body }
  }
  const client = createDhlClient({
    fetch,
    environment: "test",
    accountNumber: ACCOUNT,
    meter: OPEN_METER,
    appVersion: "1",
    sourcePlatform: null,
  })
  try {
    await client.request({ method: "POST", path: "/shipments", body: {} })
  } catch (err) {
    return err
  }
  throw new Error("expected a throw")
}

const problem = (detail: string, additionalDetails?: string[], status = "400") =>
  JSON.stringify({
    instance: "/expressapi/shipments",
    detail,
    title: "Bad request",
    ...(additionalDetails ? { additionalDetails } : {}),
    status,
  })
const multi = (details: string[]) =>
  problem("Multiple problems found, see Additional Details", details)

const pick = (e: NeutralCarrierError | null) =>
  e === null ? null : { kind: e.kind, code: e.code, message: e.message }

interface Row {
  name: string
  answer: { status: number; body: string } | { throws: unknown }
  op: CarrierOp
  expected: { kind: CarrierErrorKind; code: string; message: string | RegExp } | null
}

const UNCERTAIN = /^DHL Express: /
const RECEIVER_POSTCODE =
  "#/customerDetails/receiverDetails/postalAddress/postalCode: postal code 99999 is invalid for US"
const SHIPPER_POSTCODE =
  "#/customerDetails/shipperDetails/postalAddress/postalCode: postal code 0000 is invalid for FR"
const EXPORT_7099 =
  "7099: Missing the Account Number and Shipper Reference in #/content/exportDeclaration/0/invoice/customerReferences/0/value with typeCode = 'CU' in request. Please check the request message and retry."
const PICKUP_5556 =
  "5556: The Original Shipper Account Number must match with the Shipper Account Number used previously to create/update successful pickup request. Please check the Original Shipper Account Number and retry."
const ACCOUNT_NOT_FOUND =
  "The account number is not found or invalid. Please check the account number and retry."
const WY_7008 =
  "7008: The requested Special Service Code  #/valueAddedServices/1/serviceCode 'WY' is not available between this origin and destination."
const DD_7008 =
  "7008: The requested Special Service Code  #/valueAddedServices/0/serviceCode 'DD' is not available between this origin and destination."

const ROWS: Row[] = [
  {
    name: "500 example (code '500') on create -> uncertain",
    answer: { status: 500, body: fixture("shipments-500-process") },
    op: "create",
    expected: { kind: "uncertain", code: "create_uncertain", message: UNCERTAIN },
  },
  {
    name: "500 example on quote -> upstream carrier_unavailable",
    answer: { status: 500, body: fixture("shipments-500-process") },
    op: "quote",
    expected: { kind: "upstream", code: "carrier_unavailable", message: UNCERTAIN },
  },
  {
    name: "503 on track -> upstream",
    answer: { status: 503, body: "" },
    op: "track",
    expected: { kind: "upstream", code: "carrier_unavailable", message: UNCERTAIN },
  },
  {
    name: "transport error on create -> uncertain",
    answer: { throws: new TypeError("fetch failed") },
    op: "create",
    expected: { kind: "uncertain", code: "create_uncertain", message: UNCERTAIN },
  },
  {
    name: "transport error on quote -> upstream",
    answer: { throws: new TypeError("fetch failed") },
    op: "quote",
    expected: { kind: "upstream", code: "carrier_unavailable", message: UNCERTAIN },
  },
  {
    name: "response too large on create -> uncertain, check MyDHL+",
    answer: { throws: new Error("Response body exceeds 1000000 bytes") },
    op: "create",
    expected: {
      kind: "uncertain",
      code: "create_uncertain",
      message:
        "DHL Express: DHL's answer was larger than Liaison accepts (1 MB); the label may have been bought. Check MyDHL+ before buying again.",
    },
  },
  {
    name: "401 -> auth",
    answer: { status: 401, body: "" },
    op: "quote",
    expected: { kind: "auth", code: "carrier_auth", message: UNCERTAIN },
  },
  {
    name: "403 on create -> auth (released)",
    answer: { status: 403, body: problem("Forbidden", undefined, "403") },
    op: "create",
    expected: { kind: "auth", code: "carrier_auth", message: "DHL Express: Forbidden" },
  },
  {
    name: "429 -> quota",
    answer: { status: 429, body: "" },
    op: "quote",
    expected: { kind: "quota", code: "carrier_quota", message: UNCERTAIN },
  },
  {
    name: "account pointer -> account",
    answer: {
      status: 400,
      body: problem(`#/accounts/0/number: account ${ACCOUNT} is not valid for this service`),
    },
    op: "create",
    expected: {
      kind: "account",
      code: "carrier_account_invalid",
      message:
        "DHL Express: DHL refused the account number: #/accounts/0/number: account *** is not valid for this service",
    },
  },
  {
    name: "receiver postal code pointer -> address (not validation)",
    answer: { status: 400, body: problem(RECEIVER_POSTCODE) },
    op: "create",
    expected: {
      kind: "address",
      code: "address_refused",
      message: `DHL Express: ${RECEIVER_POSTCODE}`,
    },
  },
  {
    name: "receiver city pointer on quote -> address",
    answer: {
      status: 422,
      body: problem(
        "#/customerDetails/receiverDetails/postalAddress/cityName: unknown city",
        undefined,
        "422",
      ),
    },
    op: "quote",
    expected: { kind: "address", code: "address_refused", message: /cityName/ },
  },
  {
    name: "shipper postal code pointer -> sender_address_refused",
    answer: { status: 400, body: problem(SHIPPER_POSTCODE) },
    op: "create",
    expected: {
      kind: "validation",
      code: "sender_address_refused",
      message:
        "DHL Express: DHL refused the ship-from address (postalCode): fix it in Shipping settings",
    },
  },
  {
    name: "7127 sellerDetails -> sender_address_refused",
    answer: {
      status: 400,
      body: problem("7127: The sellerDetails/postalAddress/countryCode value provided is invalid."),
    },
    op: "create",
    expected: {
      kind: "validation",
      code: "sender_address_refused",
      message:
        "DHL Express: DHL refused the ship-from address (countryCode): fix it in Shipping settings",
    },
  },
  {
    name: "1001 with no party pointer -> address",
    answer: { status: 400, body: problem("1001: The destination location is invalid.") },
    op: "create",
    expected: {
      kind: "address",
      code: "address_refused",
      message: "DHL Express: 1001: The destination location is invalid.",
    },
  },
  {
    name: "3008 naming the shipper -> sender_address_refused",
    answer: { status: 400, body: problem("3008: Shipper postal code is invalid.") },
    op: "create",
    expected: { kind: "validation", code: "sender_address_refused", message: /ship-from address/ },
  },
  {
    name: "receiver phone pointer -> validation naming party and field",
    answer: {
      status: 400,
      body: problem(
        "#/customerDetails/receiverDetails/contactInformation/phone: expected minLength: 1",
      ),
    },
    op: "create",
    expected: {
      kind: "validation",
      code: "validation",
      message:
        "DHL Express: DHL refused the receiver phone: #/customerDetails/receiverDetails/contactInformation/phone: expected minLength: 1",
    },
  },
  {
    name: "shipper email pointer -> validation naming the shipper",
    answer: {
      status: 400,
      body: problem("#/customerDetails/shipperDetails/contactInformation/email: not a valid email"),
    },
    op: "create",
    expected: { kind: "validation", code: "validation", message: /DHL refused the shipper email/ },
  },
  {
    name: "996 -> offer_unavailable",
    answer: { status: 400, body: problem("996: The requested product(s) (P) not available.") },
    op: "create",
    expected: { kind: "validation", code: "offer_unavailable", message: /^DHL Express: 996/ },
  },
  {
    name: "410138 -> offer_unavailable",
    answer: { status: 400, body: problem("410138: Product not available for the requested date.") },
    op: "create",
    expected: { kind: "validation", code: "offer_unavailable", message: /410138/ },
  },
  {
    name: "8035 -> offer_unavailable",
    answer: { status: 400, body: problem("8035: Pickup date not available.") },
    op: "quote",
    expected: { kind: "validation", code: "offer_unavailable", message: /8035/ },
  },
  {
    name: "lone 7008 naming WY -> plt_lane_refused",
    answer: { status: 400, body: problem(WY_7008) },
    op: "create",
    expected: { kind: "validation", code: "plt_lane_refused", message: `DHL Express: ${WY_7008}` },
  },
  {
    name: "7008 naming DD -> ddp_unavailable",
    answer: { status: 400, body: problem(DD_7008) },
    op: "create",
    expected: { kind: "validation", code: "ddp_unavailable", message: `DHL Express: ${DD_7008}` },
  },
  {
    name: "7008 on 'xx' (YAML example) -> carrier_invalid",
    answer: { status: 400, body: fixture("shipments-400-service") },
    op: "create",
    expected: { kind: "validation", code: "carrier_invalid", message: /^DHL Express: 7008/ },
  },
  {
    name: "WY 7008 with another problem -> not plt_lane_refused",
    answer: {
      status: 400,
      body: multi([WY_7008, "400104: The provided Shipment Identification Number is invalid."]),
    },
    op: "create",
    expected: { kind: "validation", code: "carrier_invalid", message: /400104/ },
  },
  {
    name: "validate-only multi-code YAML example -> sender_address_refused, not plt",
    answer: { status: 400, body: fixture("shipments-validate-only-multi") },
    op: "create",
    expected: {
      kind: "validation",
      code: "sender_address_refused",
      message:
        "DHL Express: DHL refused the ship-from address (countryCode): fix it in Shipping settings",
    },
  },
  {
    name: "account beats receiver address in one answer",
    answer: {
      status: 400,
      body: multi([RECEIVER_POSTCODE, "#/accounts/0/number: not found"]),
    },
    op: "create",
    expected: { kind: "account", code: "carrier_account_invalid", message: /account number/ },
  },
  {
    name: "receiver address beats sender address in one answer",
    answer: { status: 400, body: multi([SHIPPER_POSTCODE, RECEIVER_POSTCODE]) },
    op: "create",
    expected: { kind: "address", code: "address_refused", message: /receiverDetails/ },
  },
  {
    name: "DD beats offer in one answer",
    answer: {
      status: 400,
      body: multi(["996: The requested product(s) (P) not available.", DD_7008]),
    },
    op: "create",
    expected: { kind: "validation", code: "ddp_unavailable", message: /7008/ },
  },
  {
    name: "400 date example -> carrier_invalid with DHL's detail",
    answer: { status: 400, body: fixture("shipments-400-date") },
    op: "create",
    expected: {
      kind: "validation",
      code: "carrier_invalid",
      message:
        "DHL Express: 998: ShipTimeStamp is not well formatted.(Expected Sample Format : '2010-02-11T17:10:09 GMT+01:00')",
    },
  },
  {
    name: "422 schema example -> carrier_invalid",
    answer: { status: 422, body: fixture("shipments-422-schema") },
    op: "create",
    expected: { kind: "validation", code: "carrier_invalid", message: /extraneous key/ },
  },
  {
    name: "multi-problem message joins the details",
    answer: { status: 400, body: multi(["7147: bad description.", "400104: bad id."]) },
    op: "create",
    expected: {
      kind: "validation",
      code: "carrier_invalid",
      message: "DHL Express: 7147: bad description.; 400104: bad id.",
    },
  },
  {
    name: "404 on track -> not_found",
    answer: { status: 404, body: problem("Shipment not found", undefined, "404") },
    op: "track",
    expected: { kind: "not_found", code: "not_found", message: /not found/ },
  },
  {
    name: "404 on get_order -> not_found",
    answer: { status: 404, body: "" },
    op: "get_order",
    expected: { kind: "not_found", code: "not_found", message: /^DHL Express: / },
  },
  {
    name: "7099 on an exportDeclaration pointer (Y:1783) is not an account refusal (B-1)",
    answer: { status: 400, body: problem(EXPORT_7099) },
    op: "create",
    expected: {
      kind: "validation",
      code: "carrier_invalid",
      message: `DHL Express: ${EXPORT_7099}`,
    },
  },
  {
    name: "7099 next to a receiver postal code: the address refusal wins (B-1)",
    answer: { status: 400, body: multi([EXPORT_7099, RECEIVER_POSTCODE]) },
    op: "create",
    expected: {
      kind: "address",
      code: "address_refused",
      message: `DHL Express: ${RECEIVER_POSTCODE}`,
    },
  },
  {
    name: "5556 pickup account mismatch (Y:155) is not an account refusal (B-1)",
    answer: { status: 400, body: problem(PICKUP_5556) },
    op: "create",
    expected: { kind: "validation", code: "carrier_invalid", message: /^DHL Express: 5556:/ },
  },
  {
    name: "8007 'The Shipper Account is invalid' -> account (B-1)",
    answer: { status: 400, body: problem("8007: The Shipper Account is invalid.") },
    op: "quote",
    expected: { kind: "account", code: "carrier_account_invalid", message: /8007/ },
  },
  {
    name: "'The account number is not found or invalid' (Y:449) -> account (B-1)",
    answer: { status: 400, body: problem(ACCOUNT_NOT_FOUND) },
    op: "quote",
    expected: { kind: "account", code: "carrier_account_invalid", message: /not found or invalid/ },
  },
  {
    name: "a lone WY 7008 repeated in detail and details is still alone (B-6)",
    answer: { status: 400, body: problem(WY_7008, [WY_7008]) },
    op: "create",
    expected: { kind: "validation", code: "plt_lane_refused", message: `DHL Express: ${WY_7008}` },
  },
  {
    name: "a detail naming the account never reaches the message",
    answer: { status: 400, body: problem(`998: bad value ${ACCOUNT} in request`) },
    op: "create",
    expected: {
      kind: "validation",
      code: "carrier_invalid",
      message: "DHL Express: 998: bad value *** in request",
    },
  },
]

describe("classifyDhlError", () => {
  it("has at least 26 rows", () => {
    expect(ROWS.length).toBeGreaterThanOrEqual(26)
  })

  for (const row of ROWS) {
    it(row.name, async () => {
      const got = pick(classifyDhlError(await errorFor(row.answer), row.op))
      if (row.expected === null) {
        expect(got).toBeNull()
        return
      }
      expect(got?.kind).toBe(row.expected.kind)
      expect(got?.code).toBe(row.expected.code)
      if (typeof row.expected.message === "string") expect(got?.message).toBe(row.expected.message)
      else expect(got?.message ?? "").toMatch(row.expected.message)
      expect(got?.message ?? "").not.toMatch(ACCOUNT_RUN)
      expect((got?.message ?? "").length).toBeLessThanOrEqual("DHL Express: ".length + 300)
    })
  }

  it("DhlNotSentError on create -> upstream carrier_unavailable, not uncertain", () => {
    const e = classifyDhlError(new DhlNotSentError("POST /shipments", "db down", ACCOUNT), "create")
    expect(pick(e)).toEqual({
      kind: "upstream",
      code: "carrier_unavailable",
      message: "DHL Express POST /shipments not sent: db down",
    })
  })

  it("DhlQuotaError -> quota with the meter's text", () => {
    const e = classifyDhlError(
      new DhlQuotaError("rates", "DHL Express rates unavailable: daily API quota reached", ACCOUNT),
      "quote",
    )
    expect(pick(e)).toEqual({
      kind: "quota",
      code: "carrier_quota",
      message: "DHL Express rates unavailable: daily API quota reached",
    })
  })

  it("a transport error on a read is upstream", async () => {
    const err = await errorFor({ throws: new TypeError("fetch failed") })
    expect(err).toBeInstanceOf(DhlTransportError)
    expect(classifyDhlError(err, "documents")?.kind).toBe("upstream")
  })

  it("a non-DHL Error -> null", () => {
    expect(classifyDhlError(new Error("socket hang up"), "create")).toBeNull()
    expect(classifyDhlError("boom", "quote")).toBeNull()
  })

  it("a long detail is cut to 300", async () => {
    const err = await errorFor({ status: 400, body: problem(`998: ${"x".repeat(500)}`) })
    expect(classifyDhlError(err, "create")?.message.length).toBe("DHL Express: ".length + 300)
  })
})
