// SPDX-License-Identifier: FSL-1.1-ALv2
// Keys typed while the folder's editor hands over to the page's (typed-ahead.ts): held, never
// dropped; a key that reaches a field stays that field's.
import { afterEach, describe, expect, it } from "vitest"
import { holdTypedKeys, takeTypedKeys } from "./typed-ahead"

const press = (key: string, target: EventTarget = document.body) => {
  const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
  target.dispatchEvent(e)
  return e
}

afterEach(() => {
  takeTypedKeys()
  document.body.innerHTML = ""
})

describe("keys typed during a hand-over", () => {
  it("holds the keys that reach no field, Backspace included, and gives them back once", () => {
    holdTypedKeys()
    for (const k of "promis") press(k)
    press("Backspace")
    const e = press("e")
    press(" ")
    expect(e.defaultPrevented).toBe(true)
    expect(takeTypedKeys()).toBe("promie ")
    expect(takeTypedKeys()).toBe("")
  })

  it("leaves a field's keys and shortcuts alone, and holds nothing when not asked", () => {
    press("x")
    holdTypedKeys()
    const field = document.createElement("textarea")
    document.body.append(field)
    expect(press("a", field).defaultPrevented).toBe(false)
    const shortcut = new KeyboardEvent("keydown", { key: "s", metaKey: true, cancelable: true })
    document.body.dispatchEvent(shortcut)
    expect(shortcut.defaultPrevented).toBe(false)
    expect(takeTypedKeys()).toBe("")
  })
})
