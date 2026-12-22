// SPDX-License-Identifier: FSL-1.1-ALv2
//
// P8-F29: the catalog's variant lines read "gid://shopify/ProductVariant/8200000 shopify". A
// variant reads as its number and its source as a name.
import { describe, expect, it } from "bun:test"
import { componentLabel, productSourceLabel, profileName, variantIdLabel } from "./Catalog"

describe("catalog variant labels", () => {
  it("a Shopify gid reads as its number, any other id as itself", () => {
    expect(variantIdLabel("gid://shopify/ProductVariant/8200000")).toBe("8200000")
    expect(variantIdLabel("SKU-12")).toBe("SKU-12")
  })

  it("a product source reads as a name, never its key", () => {
    expect(productSourceLabel("shopify")).toBe("Shopify")
    expect(productSourceLabel("woocommerce")).toBe("WooCommerce")
    expect(productSourceLabel("local")).toBe("Local")
    expect(productSourceLabel("some_shop")).toBe("Some shop")
  })
})

describe("pack component label", () => {
  const profiles = [
    {
      id: "p1",
      label: "Kestrel 6 Field Recorder",
      unit_weight: 2.4,
      variants: [{ product_source: "shopify", product_id: "gid://shopify/ProductVariant/1" }],
    },
  ]
  it("a label that is only the gid reads as the profile's name, else the variant number", () => {
    const gid = "gid://shopify/ProductVariant/1"
    expect(componentLabel({ product_id: gid, label: gid }, profiles)).toBe(
      "Kestrel 6 Field Recorder",
    )
    expect(componentLabel({ product_id: gid, label: null }, profiles)).toBe(
      "Kestrel 6 Field Recorder",
    )
    expect(
      componentLabel({ product_id: "gid://shopify/ProductVariant/9", label: null }, profiles),
    ).toBe("9")
    expect(componentLabel({ product_id: gid, label: "Travel case" }, profiles)).toBe("Travel case")
  })
})

describe("profile name", () => {
  it("a profile with no label or code reads as its first variant's SKU, else its number", () => {
    const base = { id: "p1", unit_weight: 1 }
    const gid = "gid://shopify/ProductVariant/51568861282635"
    expect(
      profileName({
        ...base,
        variants: [{ product_source: "shopify", product_id: gid, sku: "EMB-TOTE-1" }],
      }),
    ).toBe("EMB-TOTE-1")
    expect(
      profileName({ ...base, variants: [{ product_source: "shopify", product_id: gid }] }),
    ).toBe("51568861282635")
  })
})
