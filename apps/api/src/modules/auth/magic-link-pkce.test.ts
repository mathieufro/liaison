// SPDX-License-Identifier: FSL-1.1-ALv2
// The S256 code challenge a native app's sign-in token is bound to (RFC 7636 4.2).
import { describe, expect, test } from "bun:test"
import { PKCE_CODE_CHALLENGE_PATTERN } from "@liaison/control-plane-contract"
import { pkceS256Challenge } from "~/modules/auth/magic-link"

describe("pkceS256Challenge", () => {
  test("base64url(SHA-256(verifier)) without padding (value computed independently)", () => {
    expect(pkceS256Challenge("dBjftJeZ4CVP-mJ92K9Zf8QkaVf3Eu2yb3SzTL5M1t4")).toBe(
      "FRE3w8TL50wnQGKhL9mGsR3lfuyfqQdmMwVy_SBg0E4",
    )
  })

  test("its output is what the signed cloud op accepts as a code challenge", () => {
    expect(PKCE_CODE_CHALLENGE_PATTERN.test(pkceS256Challenge("x".repeat(43)))).toBe(true)
  })
})
