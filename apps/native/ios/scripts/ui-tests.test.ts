// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, test } from "bun:test"
import { uiTestIndex, unknownSelections } from "./ui-tests"

describe("UI test selections", () => {
  const index = uiTestIndex()

  test("a method is indexed under the class that declares it, not a sibling class of the same file", () => {
    expect(index.get("ShellSmokeUITests")?.has("testTheOfflineLineSitsBelowTheIPadsTabBar")).toBe(true)
    expect(index.get("ShellScreenshotUITests")?.has("testTheOfflineLineSitsBelowTheIPadsTabBar")).toBe(false)
    expect(index.get("ShellScreenshotUITests")?.has("testCaptureOnboardingScreens")).toBe(true)
  })

  test("a selection naming no test is refused, with the class that has it", () => {
    expect(
      unknownSelections([
        "-only-testing:LiaisonUITests/ShellScreenshotUITests/testTheOfflineLineSitsBelowTheIPadsTabBar",
        "-only-testing:LiaisonUITests/NoSuchUITests",
        "-skip-testing:LiaisonUITests/AddOnsUITests/testNope",
      ]),
    ).toEqual([
      "-only-testing:LiaisonUITests/ShellScreenshotUITests/testTheOfflineLineSitsBelowTheIPadsTabBar: ShellScreenshotUITests has no testTheOfflineLineSitsBelowTheIPadsTabBar (it is in ShellSmokeUITests)",
      "-only-testing:LiaisonUITests/NoSuchUITests: no XCTestCase class NoSuchUITests in LiaisonUITests",
      "-skip-testing:LiaisonUITests/AddOnsUITests/testNope: AddOnsUITests has no testNope",
    ])
  })

  test("real selections pass; other targets and plain arguments are left alone", () => {
    expect(
      unknownSelections([
        "test-without-building",
        "-only-testing:LiaisonUITests/AccountSettingsUITests",
        "-only-testing:LiaisonUITests/ProjectsUITests/testOfflineShowsTheCachedBoardAndRefusesWrites",
        "-only-testing:LiaisonTests/AnythingTests/testX",
      ]),
    ).toEqual([])
  })

  test("every UI test class declares tests", () => {
    for (const [cls, methods] of index) expect([cls, methods.size > 0]).toEqual([cls, true])
  })
})
