// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { taintDisclosureAuthority } from "./authority"

describe("the deciding scope of a write parked only for what the turn read", () => {
  it("is the tool's own scope, never a read scope of the turn", () => {
    const taint = ["agreements:agreements:read", "calendar:events:read", "projects:tasks:read"]
    expect(
      taintDisclosureAuthority(taint, { requiredScopes: ["projects:settings:admin"] }),
    ).toEqual({ approveScope: "projects:settings:admin", dimensionConstraint: null })
  })

  it("takes the first of several required scopes, sorted, so the answer is stable", () => {
    expect(
      taintDisclosureAuthority(["a:x:read"], { requiredScopes: ["b:y:write", "a:z:write"] })
        ?.approveScope,
    ).toBe("a:z:write")
  })

  it("falls back to the turn's first read scope for a tool that requires none, and is null on no taint", () => {
    expect(taintDisclosureAuthority(["b:read", "a:read"], {})?.approveScope).toBe("a:read")
    expect(taintDisclosureAuthority([], { requiredScopes: ["a:write"] })).toBeNull()
  })
})
