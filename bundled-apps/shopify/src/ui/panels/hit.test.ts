// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { firstText, flattenHit, moneyOf, tagList } from "./hit"

// The shape the app's read tools answer (reads.ts NormalizedHit), trimmed.
const customerHit = {
  id: "gid://shopify/Customer/1",
  entity: "customer",
  title: "Klangwerk GmbH",
  market: null,
  currency: "EUR",
  attributes: {
    email: "orders@example.com",
    tags: ["dealer", "vip"],
    recentOrders: [{ name: "#1090", items: [{ title: "Recorder", quantity: 2 }] }],
  },
}

describe("flattenHit", () => {
  it("lifts the attributes beside the hit's own fields", () => {
    const d = flattenHit(customerHit)
    expect(d.title).toBe("Klangwerk GmbH")
    expect(d.email).toBe("orders@example.com")
    expect(d.currency).toBe("EUR")
    expect(d.recentOrders).toEqual(customerHit.attributes.recentOrders)
    expect("attributes" in d).toBe(false)
  })

  it("lets the hit's own fields win over an attribute of the same name", () => {
    expect(
      flattenHit({ id: "1", title: "Top", attributes: { title: "Inner", status: "OPEN" } }),
    ).toEqual({
      id: "1",
      title: "Top",
      status: "OPEN",
    })
  })

  it("keeps a flat record (no attributes) as it is, and empties anything else", () => {
    expect(flattenHit({ name: "#1069-R1", status: "REQUESTED" })).toEqual({
      name: "#1069-R1",
      status: "REQUESTED",
    })
    expect(flattenHit(null)).toEqual({})
    expect(flattenHit([1])).toEqual({})
  })
})

describe("tagList", () => {
  it("reads an array or a comma-separated string", () => {
    expect(tagList(["dealer", " vip "])).toEqual(["dealer", "vip"])
    expect(tagList("dealer, vip,")).toEqual(["dealer", "vip"])
    expect(tagList(undefined)).toEqual([])
  })
})

describe("moneyOf", () => {
  it("takes a money object or a bare amount with the hit's currency", () => {
    expect(moneyOf({ amount: "10.00", currencyCode: "EUR" }, "USD")).toEqual({
      amount: "10.00",
      currencyCode: "EUR",
    })
    expect(moneyOf("8094.00", "EUR")).toEqual({ amount: "8094.00", currencyCode: "EUR" })
    expect(moneyOf(null, "EUR")).toBeUndefined()
    expect(moneyOf({}, "EUR")).toBeUndefined()
  })
})

describe("firstText", () => {
  it("skips empty values", () => {
    expect(firstText(undefined, "", "  ", "D100")).toBe("D100")
    expect(firstText(null)).toBeUndefined()
  })
})
