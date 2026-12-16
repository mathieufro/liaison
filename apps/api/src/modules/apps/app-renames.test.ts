// SPDX-License-Identifier: FSL-1.1-ALv2
import { afterEach, describe, expect, it } from "bun:test"
import {
  APP_RENAMES,
  type AppRename,
  AppRenamesTestAccess,
  activeAppRenames,
  currentAppId,
  isRenamedAwayId,
  renamedFrom,
  renameOf,
  validateRenames,
  webhookAppId,
} from "~/modules/apps/app-renames"

const TOY: readonly AppRename[] = [
  { from: "rename-alpha", to: "rename-beta", webhookAlias: true, toolAliasDays: 60 },
]

afterEach(() => AppRenamesTestAccess.reset())

describe("validateRenames", () => {
  it("accepts the toy entry", () => {
    expect(validateRenames(TOY)).toEqual([])
  })

  it("production registry is valid", () => {
    expect(validateRenames(APP_RENAMES)).toEqual([])
  })

  it("flags an entry whose from equals its to", () => {
    const problems = validateRenames([{ ...TOY[0], to: "rename-alpha" }])
    expect(problems.some((p) => p.includes("renamed to itself"))).toBe(true)
  })

  it("flags a duplicate from", () => {
    const problems = validateRenames([TOY[0], { ...TOY[0], to: "rename-gamma" }])
    expect(problems.some((p) => p.includes("more than once"))).toBe(true)
  })

  it("flags two apps renamed to one id", () => {
    const problems = validateRenames([TOY[0], { ...TOY[0], from: "rename-gamma" }])
    expect(problems.some((p) => p.includes("more than one app"))).toBe(true)
  })

  it("flags a chain (a to that is another entry's from)", () => {
    const problems = validateRenames([
      TOY[0],
      { ...TOY[0], from: "rename-beta", to: "rename-gamma" },
    ])
    expect(problems.some((p) => p.includes("chain"))).toBe(true)
  })

  it("flags a cycle", () => {
    const problems = validateRenames([
      TOY[0],
      { ...TOY[0], from: "rename-beta", to: "rename-alpha" },
    ])
    expect(problems.some((p) => p.includes("cycle"))).toBe(true)
  })

  it("flags an id that is not a valid app name", () => {
    expect(
      validateRenames([{ ...TOY[0], from: "Rename_Alpha" }]).some((p) => p.includes("app name")),
    ).toBe(true)
    expect(
      validateRenames([{ ...TOY[0], to: "rename--beta" }]).some((p) => p.includes("app name")),
    ).toBe(true)
  })

  it("flags a toolAliasDays outside 1..365", () => {
    for (const days of [0, 366, 1.5]) {
      const problems = validateRenames([{ ...TOY[0], toolAliasDays: days }])
      expect(problems.some((p) => p.includes("toolAliasDays"))).toBe(true)
    }
  })
})

describe("current and former ids", () => {
  it("follows from -> to", () => {
    expect(currentAppId("rename-alpha", TOY)).toBe("rename-beta")
  })

  it("leaves unknown ids unchanged", () => {
    expect(currentAppId("rename-gamma", TOY)).toBe("rename-gamma")
    expect(currentAppId("rename-beta", TOY)).toBe("rename-beta")
  })

  it("follows a single hop only", () => {
    const two: AppRename[] = [TOY[0], { ...TOY[0], from: "rename-beta", to: "rename-gamma" }]
    expect(currentAppId("rename-alpha", two)).toBe("rename-beta")
  })

  it("names the former id of a renamed app and tells renamed-away ids", () => {
    expect(renamedFrom("rename-beta", TOY)).toBe("rename-alpha")
    expect(renamedFrom("rename-alpha", TOY)).toBeNull()
    expect(isRenamedAwayId("rename-alpha", TOY)).toBe(true)
    expect(isRenamedAwayId("rename-beta", TOY)).toBe(false)
  })

  it("the production registry is the default and tests can swap it", () => {
    expect(activeAppRenames()).toBe(APP_RENAMES)
    AppRenamesTestAccess.set(TOY)
    expect(activeAppRenames()).toBe(TOY)
    expect(currentAppId("rename-alpha")).toBe("rename-beta")
    AppRenamesTestAccess.reset()
    expect(currentAppId("rename-alpha")).toBe("rename-alpha")
  })
})

describe("the shipping app's rename (production registry)", () => {
  it("opens boxtal as shipping, keeps Boxtal's webhook path and old tool names for 60 days", () => {
    expect(currentAppId("boxtal")).toBe("shipping")
    expect(renamedFrom("shipping")).toBe("boxtal")
    expect(isRenamedAwayId("boxtal")).toBe(true)
    expect(webhookAppId("boxtal")).toBe("shipping")
    expect(renameOf("boxtal")?.toolAliasDays).toBe(60)
    expect(currentAppId("shipping")).toBe("shipping")
  })
})
