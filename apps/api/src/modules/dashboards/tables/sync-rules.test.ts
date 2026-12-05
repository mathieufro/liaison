// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Table sync rules, the pure half: a rule checked against the table's columns and the target's
// declared links, what a row asks for (E1, E6, E7), and which column changes suspend a rule (A7).

import { describe, expect, it } from "bun:test"
import type { Column } from "~/modules/dashboards/tables/columns"
import {
  desiredOf,
  ruleColumnProblems,
  ruleMeaning,
  type SyncRule,
  storedSyncRules,
  suspensions,
} from "~/modules/dashboards/tables/sync-rules"

const TARGET = { app: "stockapp", links: { product: "productId" } }

const COLUMNS: Column[] = [
  { key: "batch", label: "Batch", type: "text" },
  { key: "status", label: "Status", type: "choice", choices: ["ordered", "arrived"] },
  { key: "delivered", label: "Delivered", type: "number" },
  { key: "defects", label: "Defects", type: "number" },
  {
    key: "product",
    label: "Product",
    type: "link",
    linkTo: { app: "stockapp", entityType: "product" },
  },
  {
    key: "stock_row",
    label: "Stock row",
    type: "link",
    linkTo: {
      app: "kernel",
      entityType: "table_row",
      table: "00000000-0000-4000-8000-000000000001",
    },
  },
]

const RULE: SyncRule = {
  id: "receive",
  enabled: true,
  when: { column: "status", in: ["arrived"] },
  qty: { column: "delivered", minus: "defects" },
  target: { link: "product", tool: "stockapp:receive" },
}

const product = (id: string) => ({ app: "stockapp", entityType: "product", id, label: id })

describe("a sync rule against the table's columns", () => {
  it("a well-formed rule has no problem", () => {
    expect(ruleColumnProblems(RULE, COLUMNS, TARGET)).toEqual([])
  })

  it("names each wrong column: unknown state, non-number quantity, link to another app", () => {
    const bad = {
      ...RULE,
      when: { column: "status", in: ["landed"] },
      qty: { column: "batch" },
      target: { link: "batch", tool: "stockapp:receive" },
    }
    const problems = ruleColumnProblems(bad, COLUMNS, TARGET)
    expect(problems.join("\n")).toContain("'landed' is not a choice of 'status'")
    expect(problems.join("\n")).toContain("'batch' must be a number column")
    expect(problems.join("\n")).toContain("'batch' must be a link column")
  })

  it("a link the target does not take is refused; a row link needs `through`", () => {
    const otherEntity = ruleColumnProblems(RULE, COLUMNS, {
      app: "stockapp",
      links: { variant: "variantId" },
    })
    expect(otherEntity[0]).toContain("takes a variant, not a product")
    const rowLink = ruleColumnProblems(
      { ...RULE, target: { link: "stock_row", tool: "stockapp:receive" } },
      COLUMNS,
      TARGET,
    )
    expect(rowLink[0]).toContain("target.through")
  })

  it("a stored rule list drops a malformed entry instead of throwing", () => {
    expect(storedSyncRules([RULE, { id: "x" }, "nope"]).map((r) => r.id)).toEqual(["receive"])
    expect(storedSyncRules(null)).toEqual([])
  })

  it("the meaning ignores the order of the states and the system fields", () => {
    const a = ruleMeaning({ ...RULE, when: { column: "status", in: ["arrived", "ordered"] } })
    const b = ruleMeaning({ ...RULE, when: { column: "status", in: ["ordered", "arrived"] } })
    expect(a).toBe(b)
    expect(ruleMeaning({ ...RULE, qty: { column: "delivered" } })).not.toBe(ruleMeaning(RULE))
  })
})

describe("what a row asks for", () => {
  it("in state: delivered minus defects, on the linked item (E7)", () => {
    const d = desiredOf(
      RULE,
      COLUMNS,
      { status: "arrived", delivered: 120, defects: 3, product: product("P1") },
      TARGET,
    )
    expect(d).toEqual({
      inState: true,
      link: { key: "stockapp:product:P1", param: "productId", id: "P1" },
      qty: 120,
      defects: 3,
      blocked: null,
    })
  })

  it("out of state or deleted: nothing", () => {
    expect(desiredOf(RULE, COLUMNS, { status: "ordered", delivered: 120 }, TARGET).inState).toBe(
      false,
    )
    expect(desiredOf(RULE, COLUMNS, null, TARGET)).toMatchObject({ inState: false, qty: 0 })
  })

  it("an empty quantity or link blocks it with the cause (E1, E6)", () => {
    expect(
      desiredOf(RULE, COLUMNS, { status: "arrived", product: product("P1") }, TARGET).blocked,
    ).toBe("not applied: Delivered is empty")
    expect(desiredOf(RULE, COLUMNS, { status: "arrived", delivered: 5 }, TARGET).blocked).toBe(
      "not applied: Product is empty",
    )
    expect(
      desiredOf(
        RULE,
        COLUMNS,
        { status: "arrived", delivered: 5, defects: 9, product: product("P1") },
        TARGET,
      ).blocked,
    ).toContain("is more than")
    expect(
      desiredOf(
        RULE,
        COLUMNS,
        { status: "arrived", delivered: 2.5, product: product("P1") },
        TARGET,
      ).blocked,
    ).toContain("whole number")
  })

  it("a link through another table's row reads that row's item link", () => {
    const rule = {
      ...RULE,
      target: { link: "stock_row", through: "item", tool: "stockapp:receive" },
    }
    const cells = {
      status: "arrived",
      delivered: 4,
      stock_row: { app: "kernel", entityType: "table_row", id: "r9", label: "r9" },
    }
    expect(
      desiredOf(rule, COLUMNS, cells, TARGET, { cells: { item: product("P7") }, label: "Item" })
        .link?.key,
    ).toBe("stockapp:product:P7")
    expect(
      desiredOf(rule, COLUMNS, cells, TARGET, { cells: null, label: "Item" }).blocked,
    ).toContain("gone")
  })
})

describe("a column change under a rule suspends it, never reverses (A7)", () => {
  it("a renamed state choice, a dropped column, a retyped link", () => {
    const renamed = COLUMNS.map((c) =>
      c.key === "status" ? { ...c, choices: ["ordered", "received"] } : c,
    )
    expect(suspensions([RULE], COLUMNS, renamed)).toEqual([
      { ruleId: "receive", reason: "the choice 'arrived' of 'Status' was renamed or removed" },
    ])
    const dropped = COLUMNS.filter((c) => c.key !== "defects")
    expect(suspensions([RULE], COLUMNS, dropped)[0]?.reason).toBe(
      "the column 'Defects' was removed",
    )
    const relinked = COLUMNS.map((c) =>
      c.key === "product" ? { ...c, linkTo: { app: "stockapp", entityType: "order" } } : c,
    )
    expect(suspensions([RULE], COLUMNS, relinked)[0]?.reason).toContain("links something else")
  })

  it("a change elsewhere, a label rename or a rule already off suspends nothing", () => {
    const relabeled = COLUMNS.map((c) => (c.key === "status" ? { ...c, label: "State" } : c))
    expect(suspensions([RULE], COLUMNS, relabeled)).toEqual([])
    const dropped = COLUMNS.filter((c) => c.key !== "batch")
    expect(suspensions([RULE], COLUMNS, dropped)).toEqual([])
    expect(suspensions([{ ...RULE, enabled: false }], COLUMNS, COLUMNS.slice(0, 1))).toEqual([])
  })
})
