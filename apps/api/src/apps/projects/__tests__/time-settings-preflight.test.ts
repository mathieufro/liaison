// SPDX-License-Identifier: FSL-1.1-ALv2
// D348: a days-per-week change the handler would refuse is refused before anything is staged,
// by the tool's preflight, naming the access it needs; never parked as a card that fails on approve.
import { describe, expect, it } from "bun:test"
import projectsManifest from "../app.manifest.json"
import { ProjectsServiceError } from "../service/statuses"
import { assertMaySetTimeSettings } from "../service/time-settings"

const ME = "00000000-0000-4000-8000-00000000a001"
const CLARA = "00000000-0000-4000-8000-00000000a002"

describe("time_settings_set preflight", () => {
  it("is declared on the tool, so it runs before any gate parks the call", () => {
    const tools = projectsManifest.tools as Record<string, { preflight?: string }>
    const tool = tools.time_settings_set
    expect(tool?.preflight).toBe("timeSettingsSetPreflight")
  })

  it("lets a person set their own days per week", () => {
    expect(() =>
      assertMaySetTimeSettings({ userId: ME, scopes: [], input: { daysPerWeek: 4 } }),
    ).not.toThrow()
    expect(() =>
      assertMaySetTimeSettings({ userId: ME, scopes: [], input: { userId: ME } }),
    ).not.toThrow()
  })

  it("refuses someone else's for a caller who may not act for others, naming the access", () => {
    let err: unknown
    try {
      assertMaySetTimeSettings({
        userId: ME,
        scopes: ["projects:projects:read"],
        input: { userId: CLARA },
      })
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(ProjectsServiceError)
    expect((err as ProjectsServiceError).status).toBe(403)
    expect((err as Error).message).toContain("projects:capacity:write")
  })

  it("lets a holder of capacity write set someone else's", () => {
    expect(() =>
      assertMaySetTimeSettings({
        userId: ME,
        scopes: ["projects:capacity:write"],
        input: { userId: CLARA },
      }),
    ).not.toThrow()
  })
})
