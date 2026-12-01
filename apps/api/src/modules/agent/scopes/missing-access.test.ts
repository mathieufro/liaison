// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import type { RunContext } from "~/modules/agent/runtime/run-context"
import {
  accessAnAskCannotReach,
  askerLacksAccessNote,
  noteMissingScopes,
} from "~/modules/agent/scopes/missing-access"

function frame(): RunContext {
  return { runId: "r", parentRunId: null, rootRunId: "r", nestingDepth: 0 }
}

describe("the access a turn was told it lacks", () => {
  it("records each scope of a locked entry's joined form", () => {
    const f = frame()
    noteMissingScopes(["stripe:payments:read, stripe:disputes:read"], f)
    noteMissingScopes(["?"], f)
    expect([...(f.missingScopes ?? [])].sort()).toEqual([
      "stripe:disputes:read",
      "stripe:payments:read",
    ])
  })

  it("an ask cannot reach access outside the person's grants that the colleague's area covers", () => {
    expect(
      accessAnAskCannotReach({
        missing: ["stripe:payments:read"],
        bound: ["projects:*"],
        calleeCeiling: ["stripe:*", "invoicing:*"],
      }),
    ).toEqual(["stripe:payments:read"])
  })

  it("is empty when the person holds it, or the colleague's area does not cover it", () => {
    expect(
      accessAnAskCannotReach({
        missing: ["stripe:payments:read"],
        bound: ["*"],
        calleeCeiling: ["stripe:*"],
      }),
    ).toEqual([])
    expect(
      accessAnAskCannotReach({
        missing: ["stripe:payments:read"],
        bound: [],
        calleeCeiling: ["tickets:*"],
      }),
    ).toEqual([])
  })

  it("names the missing access in readable labels, never the scope", () => {
    const note = askerLacksAccessNote("@finance", ["stripe:payments:read"])
    expect(note).toContain("payment data")
    expect(note).not.toContain("stripe:")
    // The way to the access, not a dead end: an admin grants it, the agent can request it.
    expect(note).toContain("A workspace admin can grant this access")
    expect(note).toContain("request it for them")
  })
})
