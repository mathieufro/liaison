// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Formula columns (tables/formula.ts), pure: the save checks (syntax, unknown keys, non-number
// columns, cycles), the shape, and the evaluation from a row's computed cell values: months
// month by month with scalars broadcast, cumsum, empties and division by zero.

import { describe, expect, it } from "bun:test"
import { type Column, columnSchema, columnsSchema } from "~/modules/dashboards/tables/columns"
import {
  applyFormulas,
  failedFormulas,
  formulaOrder,
  formulaProblems,
  isMonthsFormula,
} from "~/modules/dashboards/tables/formula"

const WINDOW = ["2026-11", "2026-12", "2027-01"]

const base: Column[] = [
  { key: "item", label: "Item", type: "text" },
  { key: "stock", label: "Stock", type: "number" },
  { key: "price", label: "Price", type: "amount", currency: "EUR" },
  { key: "expected", label: "Expected", type: "months" },
  {
    key: "sold",
    label: "Sold",
    type: "lookup",
    lookup: {
      source: { tool: "shop:orders" },
      match: { field: "sku", on: "item" },
      value: "qty",
      valueType: "number",
    },
  },
  {
    key: "supplier",
    label: "Supplier",
    type: "lookup",
    lookup: {
      source: { tool: "shop:orders" },
      match: { field: "sku", on: "item" },
      value: "vendor",
      valueType: "text",
    },
  },
]

const formula = (key: string, expr: string, extra: Partial<Column> = {}): Column => ({
  key,
  label: key,
  type: "formula",
  formula: { expr },
  ...extra,
})

function run(
  columns: Column[],
  cells: Record<string, unknown>,
  failed: Record<string, string> = {},
): Record<string, unknown> {
  const [row] = applyFormulas(columns, [{ id: "r1", cells }], () => WINDOW, failed)
  return row!.cells
}

describe("formula column: save checks", () => {
  it("accepts a formula over number, amount, number lookup, months and formula columns", () => {
    const cols = [
      ...base,
      formula("free", "stock - sold"),
      formula("projected", "free + cumsum(expected) * 1", { horizon: 3, emphasis: "negative" }),
      formula("value", "stock × price ÷ 2 − 1"),
    ]
    expect(formulaProblems(cols)).toEqual([])
    expect(columnsSchema.safeParse(cols).success).toBe(true)
  })

  it("refuses a syntax error, an unknown key, a text column and an unknown function", () => {
    const messages = (expr: string) =>
      formulaProblems([...base, formula("f", expr)]).map((p) => p.message)
    expect(messages("stock -")[0]).toContain("ends too early")
    expect(messages("stock + nope")[0]).toContain("'nope' is not a column of this table")
    expect(messages("stock + supplier")[0]).toContain("'supplier' is a lookup column, not a number")
    expect(messages("stock + item")[0]).toContain("'item' is a text column, not a number")
    expect(messages("sqrt(stock)")[0]).toContain("unknown function 'sqrt'")
    expect(messages("cumsum(stock, 2)")[0]).toContain("cumsum takes one value")
  })

  it("refuses formulas that read each other in a circle, and one that reads itself", () => {
    const cycle = formulaProblems([
      ...base,
      formula("a", "b + 1"),
      formula("b", "c"),
      formula("c", "a"),
    ])
    expect(cycle.map((p) => p.message)).toEqual([
      "formulas read each other in a circle: a -> b -> c -> a",
    ])
    expect(formulaProblems([...base, formula("a", "a + 1")])[0]?.message).toContain("reads itself")
    const parsed = columnsSchema.safeParse([...base, formula("a", "b"), formula("b", "a")])
    expect(parsed.success).toBe(false)
  })

  it("a formula column names its expression; horizon and emphasis are allowed, required is not", () => {
    expect(columnSchema.safeParse({ key: "f", label: "F", type: "formula" }).success).toBe(false)
    expect(
      columnSchema.safeParse({
        key: "f",
        label: "F",
        type: "formula",
        formula: { expr: "1" },
        required: true,
      }).success,
    ).toBe(false)
    expect(
      columnSchema.safeParse({ key: "n", label: "N", type: "number", formula: { expr: "1" } })
        .success,
    ).toBe(false)
    expect(
      columnSchema.safeParse({
        key: "f",
        label: "F",
        type: "formula",
        formula: { expr: "1" },
        horizon: 6,
        fromOffset: 1,
        emphasis: "negative",
      }).success,
    ).toBe(true)
  })

  it("orders formulas after the formulas they read", () => {
    const cols = [...base, formula("c", "b * 2"), formula("b", "a + 1"), formula("a", "stock")]
    expect(formulaOrder(cols).map((c) => c.key)).toEqual(["a", "b", "c"])
  })

  it("is months-shaped when it reads months (directly or through a formula) or calls cumsum", () => {
    const cols = [
      ...base,
      formula("a", "stock - sold"),
      formula("b", "a + expected"),
      formula("c", "cumsum(stock)"),
    ]
    expect(isMonthsFormula(cols[6]!, cols)).toBe(false)
    expect(isMonthsFormula(cols[7]!, cols)).toBe(true)
    expect(isMonthsFormula(cols[8]!, cols)).toBe(true)
  })
})

describe("formula column: evaluation", () => {
  it("computes a number from numbers, amounts and a number lookup", () => {
    const cols = [...base, formula("f", "(stock - sold) * price / 4")]
    expect(run(cols, { stock: 10, sold: 2, price: 3 }).f).toBe(6)
  })

  it("an empty number operand empties the result; a division by zero empties it", () => {
    const cols = [...base, formula("f", "stock - sold"), formula("g", "stock / sold")]
    const out = run(cols, { stock: 10 })
    expect(out.f).toBeUndefined()
    expect(run(cols, { stock: 10, sold: 0 }).g).toBeUndefined()
    expect(run(cols, { stock: 10, sold: 4 }).g).toBe(2.5)
  })

  it("projected stock: stock - sold + cumsum(expected), month by month over its window", () => {
    const cols = [...base, formula("projected", "stock - sold + cumsum(expected)")]
    const out = run(cols, {
      stock: 5,
      sold: 8,
      expected: { "2026-11": 10, "2027-01": 4, "2026-09": 99 },
    })
    // 2026-12 has no value: it counts 0. 2026-09 (outside the window) is not read.
    expect(out.projected).toEqual({ "2026-11": 7, "2026-12": 7, "2027-01": 11 })
  })

  it("an empty months cell counts as all zeros; scalars broadcast to every month", () => {
    const cols = [...base, formula("p", "stock + expected * 2")]
    expect(run(cols, { stock: 3 }).p).toEqual({ "2026-11": 3, "2026-12": 3, "2027-01": 3 })
  })

  it("an empty number in a months formula empties every month", () => {
    const cols = [...base, formula("p", "stock - sold + cumsum(expected)")]
    expect(run(cols, { sold: 1, expected: { "2026-11": 1 } }).p).toBeUndefined()
  })

  it("a division by zero empties only that month, and cumsum carries it forward", () => {
    const cols = [...base, formula("ratio", "stock / expected"), formula("run", "cumsum(ratio)")]
    const out = run(cols, { stock: 12, expected: { "2026-11": 4, "2027-01": 3 } })
    expect(out.ratio).toEqual({ "2026-11": 3, "2027-01": 4 })
    // The month without a value in ratio's map reads 0 in run (a months operand's missing month).
    expect(out.run).toEqual({ "2026-11": 3, "2026-12": 3, "2027-01": 7 })
    const direct = run([...base, formula("run", "cumsum(stock / expected)")], {
      stock: 12,
      expected: { "2026-11": 4, "2027-01": 3 },
    })
    expect(direct.run).toEqual({ "2026-11": 3 })
  })

  it("cumsum of a single number is a running total; min, max, abs and round work per month", () => {
    const cols = [
      ...base,
      formula("c", "cumsum(stock)"),
      formula("m", "max(expected - 2, 0)"),
      formula("r", "round(stock / 3, 2)"),
      formula("a", "abs(0 - stock)"),
    ]
    const out = run(cols, { stock: 2, expected: { "2026-11": 5, "2026-12": 1 } })
    expect(out.c).toEqual({ "2026-11": 2, "2026-12": 4, "2027-01": 6 })
    expect(out.m).toEqual({ "2026-11": 3, "2026-12": 0, "2027-01": 0 })
    expect(out.r).toBe(0.67)
    expect(out.a).toBe(2)
  })

  it("reads rollup values: a number, or by month a months map (an empty one counts 0)", () => {
    const rollup = (key: string, byMonth?: string): Column => ({
      key,
      label: key,
      type: "rollup",
      rollup: {
        table: "00000000-0000-4000-8000-000000000001",
        link: "part",
        value: "qty",
        agg: "sum",
        ...(byMonth ? { byMonth } : {}),
      },
    })
    const cols = [
      ...base,
      rollup("ordered"),
      rollup("arriving", "eta"),
      formula("open", "stock + ordered"),
      formula("projected", "stock + cumsum(arriving)"),
    ]
    expect(formulaProblems(cols)).toEqual([])
    expect(isMonthsFormula(cols[9]!, cols)).toBe(true)
    const out = run(cols, { stock: 2, ordered: 5, arriving: { "2026-12": 3 } })
    expect(out.open).toBe(7)
    expect(out.projected).toEqual({ "2026-11": 2, "2026-12": 5, "2027-01": 5 })
    expect(run(cols, { stock: 2, ordered: 0 }).projected).toEqual({
      "2026-11": 2,
      "2026-12": 2,
      "2027-01": 2,
    })
  })

  it("reads any computed value that is a number or a months map", () => {
    const cols = [...base, formula("a", "stock + 1"), formula("b", "a * 2")]
    expect(run(cols, { stock: 1 }).b).toBe(4)
  })

  it("never reads a value stored under the formula's own key", () => {
    const cols = [...base, formula("f", "stock + 1")]
    expect(run(cols, { stock: 1, f: 100 }).f).toBe(2)
    expect(run(cols, { f: 100 }).f).toBeUndefined()
  })
})

describe("formula column: ifempty", () => {
  const shop = {
    key: "shop",
    label: "Shop",
    type: "lookup",
    lookup: {
      source: { tool: "shop:products" },
      match: { field: "sku", on: "item" },
      value: "qty",
      valueType: "number",
    },
  } as const satisfies Column

  it("reads the fallback where the value is empty, and the value otherwise", () => {
    const cols = [...base, shop, formula("have", "ifempty(shop, stock)")]
    expect(formulaProblems(cols)).toEqual([])
    expect(run(cols, { stock: 4 }).have).toBe(4)
    expect(run(cols, { shop: 9, stock: 4 }).have).toBe(9)
    expect(run(cols, { shop: 0, stock: 4 }).have).toBe(0)
    expect(run(cols, {}).have ?? null).toBeNull()
  })

  it("gives a projection to an item with only a typed stock", () => {
    const cols = [...base, shop, formula("projected", "ifempty(shop, stock) + cumsum(expected)")]
    expect(run(cols, { stock: 10, expected: { "2026-12": 5 } }).projected).toEqual({
      "2026-11": 10,
      "2026-12": 15,
      "2027-01": 15,
    })
  })

  it("takes exactly a value and a fallback", () => {
    expect(formulaProblems([...base, formula("f", "ifempty(stock)")])[0]?.message).toContain(
      "ifempty takes a value and a fallback",
    )
  })
})

describe("formula column: a column whose read failed", () => {
  const shop = {
    key: "shop",
    label: "Shop stock",
    type: "lookup",
    lookup: {
      source: { tool: "shop:products" },
      match: { field: "sku", on: "item" },
      value: "qty",
      valueType: "number",
    },
  } as const satisfies Column
  const FAILED = { shop: "shop:products needs shop:products:read" }

  it("empties every formula reading it, with a note naming the column and its reason", () => {
    const cols = [...base, shop, formula("left", "shop - sold"), formula("plain", "stock + 1")]
    const out = run(cols, { stock: 4, sold: 1 }, FAILED)
    expect(out.left).toBeUndefined()
    // A formula that does not read the failed column is computed as usual.
    expect(out.plain).toBe(5)
    const notes = failedFormulas(cols, FAILED)
    expect(Object.keys(notes)).toEqual(["left"])
    expect(notes.left).toContain("Shop stock")
    expect(notes.left).toContain("shop:products needs shop:products:read")
  })

  it("is never swallowed by ifempty, while a real empty still falls through to the fallback", () => {
    const cols = [...base, shop, formula("have", "ifempty(shop, stock)")]
    // Failed: empty with a note, never the typed fallback.
    expect(run(cols, { stock: 4 }, FAILED).have).toBeUndefined()
    expect(failedFormulas(cols, FAILED).have).toContain("Shop stock")
    // A failed fallback empties it too, even where the first value is there.
    expect(run(cols, { shop: 9 }, { stock: "unreadable" }).have).toBeUndefined()
    // No match (the read worked, no row for this item): the fallback, no note.
    expect(run(cols, { stock: 4 }).have).toBe(4)
    expect(failedFormulas(cols, {})).toEqual({})
    // A value: the value.
    expect(run(cols, { shop: 9, stock: 4 }).have).toBe(9)
  })

  it("carries through a chain of formulas, the note naming the column that failed", () => {
    const cols = [
      ...base,
      shop,
      formula("have", "ifempty(shop, stock)"),
      formula("free", "have - sold"),
      formula("cover", "free / 2"),
    ]
    const out = run(cols, { stock: 4, sold: 1 }, FAILED)
    expect(out.have).toBeUndefined()
    expect(out.free).toBeUndefined()
    expect(out.cover).toBeUndefined()
    const notes = failedFormulas(cols, FAILED)
    expect(Object.keys(notes).sort()).toEqual(["cover", "free", "have"])
    for (const note of Object.values(notes)) expect(note).toContain("Shop stock")
    // The same chain with a successful read computes.
    expect(run(cols, { shop: 10, stock: 4, sold: 1 }).cover).toBe(4.5)
  })

  it("empties a months-shaped formula (never months of zeros), ifempty and cumsum included", () => {
    const cols = [
      ...base,
      shop,
      formula("projected", "ifempty(shop, stock) - sold + cumsum(expected)"),
    ]
    expect(isMonthsFormula(cols[7]!, cols)).toBe(true)
    const cells = { stock: 4, sold: 1, expected: { "2026-12": 5 } }
    expect(run(cols, cells, FAILED).projected).toBeUndefined()
    expect(failedFormulas(cols, FAILED).projected).toContain("Shop stock")
    expect(run(cols, cells).projected).toEqual({ "2026-11": 3, "2026-12": 8, "2027-01": 8 })
  })

  it("treats a rollup whose read failed like a failed lookup (a by-month one never reads as zeros)", () => {
    const arriving: Column = {
      key: "arriving",
      label: "Arriving",
      type: "rollup",
      rollup: {
        table: "00000000-0000-4000-8000-000000000001",
        link: "part",
        value: "qty",
        agg: "sum",
        byMonth: "eta",
      },
    }
    const cols = [...base, arriving, formula("projected", "stock + cumsum(arriving)")]
    const failed = { arriving: "you cannot read the table" }
    expect(run(cols, { stock: 2 }, failed).projected).toBeUndefined()
    expect(failedFormulas(cols, failed).projected).toContain("you cannot read the table")
  })

  it("ignores a note on a column no formula reads (a link to a table one may not read)", () => {
    const cols = [...base, formula("f", "stock + 1")]
    expect(failedFormulas(cols, { item: "you cannot read the table" })).toEqual({})
    expect(run(cols, { stock: 1 }, { item: "you cannot read the table" }).f).toBe(2)
  })
})
