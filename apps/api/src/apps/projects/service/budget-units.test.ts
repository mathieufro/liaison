// SPDX-License-Identifier: FSL-1.1-ALv2
// A project billed by the day reads its budget in days worded as its reconcile and invoice lines
// word them (hundredths of a day), so the same minutes never read two ways.
import { describe, expect, test } from "bun:test"
import { budgetFigure, budgetOf } from "./budget"
import { worded } from "./reconcile-lines"

describe("budget figures in the project's unit", () => {
  test("21 h at 8 h a day reads 2.63 d, as the reconcile line words it", () => {
    expect(budgetFigure("daily", 480)(1260)).toBe("2.63 d")
    expect(budgetFigure("daily", 480)(1260)).toBe(worded(1260, "daily", 480))
    expect(budgetOf("daily", 480)(1260, 3360)).toBe("2.63 of 7 d")
  })

  test("the same 21 h at 7 h a day reads 3 d: the display follows hours in a day", () => {
    expect(budgetFigure("daily", 420)(1260)).toBe("3 d")
  })

  test("halves and whole days read as before", () => {
    expect(budgetFigure("daily", 420)(1470)).toBe("3.5 d")
    expect(budgetOf("daily", 420)(3360, 2940)).toBe("8 of 7 d")
  })

  test("a project billed by the hour or not billed reads hours, as before", () => {
    expect(budgetFigure("hourly", 480)(1260)).toBe("21 h")
    expect(budgetFigure("none", 480)(80)).toBe("1.3 h")
  })
})
