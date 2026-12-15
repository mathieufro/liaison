// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The carrier family of a stored row is read by the row's backend: no neutral module parses a
// carrier's offer codes itself. A row with no backend is Boxtal's (its operator-code prefix).
import { afterEach, describe, expect, it } from "bun:test"
import { shopifyTrackingInfo } from "../fulfillment"
import { carrierFamilyOf } from "../print-record"
import { fakeBackend } from "./create-test-kit"
import { resetBackendsForTest, setBackendsForTest } from "./index"

afterEach(() => resetBackendsForTest())

describe("carrier family through the backend", () => {
  it("a row with no backend reads Boxtal's operator-code prefix", () => {
    expect(carrierFamilyOf("FEDX-InternationalEconomy")).toBe("fedex")
    expect(carrierFamilyOf("UPSE-Standard", null, null)).toBe("ups")
    expect(carrierFamilyOf(null)).toBeNull()
  })

  it("a dhl_express row asks its own backend, not Boxtal's parser", () => {
    setBackendsForTest([
      fakeBackend("boxtal", [], [], { carrierFamilyOf: () => "boxtal-family" }),
      fakeBackend("dhl_express", [], [], { carrierFamilyOf: () => "dhl" }),
    ])
    expect(carrierFamilyOf("P", "DHL Express", "dhl_express")).toBe("dhl")
    expect(
      shopifyTrackingInfo(
        { id: "s1", offer_code: "FEDX-InternationalEconomy", carrier_backend: "dhl_express" },
        "1234567890",
      ),
    ).toEqual({ number: "1234567890", company: "DHL Express" })
  })

  it("a backend that is not registered has no family", () => {
    setBackendsForTest([fakeBackend("boxtal", [], [])])
    expect(carrierFamilyOf("FEDX-InternationalEconomy", null, "dhl_express")).toBeNull()
  })
})
