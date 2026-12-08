// SPDX-License-Identifier: FSL-1.1-ALv2
//
// P8-F92: the catalog's "+ New pack" button did nothing (no handler). It now opens a form whose
// `pack_upsert` call is built here: a name, a gross weight, the carton's three sizes and its products.

import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { packChoices, packUpsertParams } from "./Catalog"

const form = { name: "Studio bundle", weight: "3,2", length: "40", width: "30", height: "20" }

describe("new pack", () => {
  it("builds the pack_upsert call: decimal commas read, empty product lines left out", () => {
    const r = packUpsertParams({
      ...form,
      components: [
        { ref: "local:RAL-44", quantity: 1 },
        { ref: "shopify:gid://shopify/ProductVariant/8200000", quantity: 2 },
        { ref: "", quantity: 1 },
      ],
    })
    expect(r).toEqual({
      ok: true,
      params: {
        name: "Studio bundle",
        gross_weight: 3.2,
        length: 40,
        width: 30,
        height: 20,
        components: [
          { product_source: "local", product_id: "RAL-44", quantity: 1 },
          {
            product_source: "shopify",
            product_id: "gid://shopify/ProductVariant/8200000",
            quantity: 2,
          },
        ],
      },
    })
  })

  it("says what is missing instead of sending a broken pack", () => {
    expect(
      packUpsertParams({ ...form, name: " ", components: [{ ref: "local:A", quantity: 1 }] }),
    ).toEqual({
      ok: false,
      reason: "Give the pack a name.",
    })
    expect(
      packUpsertParams({ ...form, height: "0", components: [{ ref: "local:A", quantity: 1 }] }),
    ).toEqual({
      ok: false,
      reason: "Weight and the three sizes are numbers above zero.",
    })
    expect(packUpsertParams({ ...form, components: [{ ref: "", quantity: 1 }] })).toEqual({
      ok: false,
      reason: "Add at least one product to the pack.",
    })
  })

  it("offers local SKUs and profiled store variants", () => {
    const choices = packChoices(
      [{ id: "1", sku: "RAL-44", label: "Preamp" }],
      [
        {
          id: "p",
          label: "Kestrel 6",
          short_code: "K6",
          unit_weight: 2.4,
          variants: [
            { product_source: "shopify", product_id: "gid://shopify/ProductVariant/8200000" },
          ],
          short_code_sync: null,
        },
      ],
    )
    expect(choices.map((c) => c.ref)).toEqual([
      "local:RAL-44",
      "shopify:gid://shopify/ProductVariant/8200000",
    ])
  })

  it("the button opens the form", () => {
    const src = readFileSync(join(import.meta.dir, "Catalog.tsx"), "utf8")
    expect(src).toMatch(/testid="boxtal-new-pack" onClick=\{\(\) => setNewPack\(true\)\}/)
  })
})
