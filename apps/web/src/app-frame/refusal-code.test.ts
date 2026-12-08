// SPDX-License-Identifier: FSL-1.1-ALv2
// A refused call carries the server's machine code to the frame, never anything else.
import { describe, expect, it } from "vitest"
import { ApiError } from "~/lib/api-error"
import { refusalCode } from "./protocol"

describe("refusalCode", () => {
  it("is the code of a refused tool", () => {
    expect(refusalCode(new ApiError("Draft d1 ...", 400, "applies_required"))).toBe(
      "applies_required",
    )
  })

  it("is none for an error without a code, or with text that is not a code", () => {
    expect(refusalCode(new Error("boom"))).toBeUndefined()
    expect(refusalCode(new ApiError("x", 400, "Not A Code"))).toBeUndefined()
    expect(refusalCode(null)).toBeUndefined()
  })
})
