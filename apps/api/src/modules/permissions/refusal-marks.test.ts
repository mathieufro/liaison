// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A refusal's marks survive its explanation: the explained copy is a new object, and the
// platform's own marks (a taint refusal, a call refused before its handler ran) are
// non-enumerable symbols a spread drops. Without them the MCP gateway took a read refused for a
// missing scope as a read and tainted the session with the scope the person lacks (walk N5).
import { describe, expect, it } from "bun:test"
import {
  isPlatformTaintRefusal,
  markPlatformTaintRefusal,
  markRefusedBeforeRun,
  wasRefusedBeforeRun,
} from "~/modules/agent/scopes/scope-taint"
import { explainRefusal } from "./refusal"

describe("explainRefusal keeps the refusal's marks", () => {
  it("a missing-scope refusal refused before its handler ran", () => {
    const err = markRefusedBeforeRun(
      { code: "forbidden", status: 403, message: "missing scope: test:locked:read" },
      "test:locked_read",
    )
    const out = explainRefusal(err)
    expect(out).not.toBe(err)
    expect(out.details?.missingScopes).toEqual(["test:locked:read"])
    expect(wasRefusedBeforeRun(out, "test:locked_read")).toBe(true)
  })

  it("a taint refusal given the default way forward", () => {
    const err = markPlatformTaintRefusal({
      code: "E_SCOPE_TAINT_BLOCKED",
      status: 403,
      message: "NOT EXECUTED: this conversation has read data.",
    })
    const out = explainRefusal(err)
    expect(out).not.toBe(err)
    expect(isPlatformTaintRefusal(out)).toBe(true)
  })

  it("a refusal it leaves alone is the same object", () => {
    const err = { code: "invalid_params", message: "bad" }
    expect(explainRefusal(err)).toBe(err)
  })
})
