// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "vitest"
import { currentStatusSince } from "./task-time"

describe("since when the task is in its status", () => {
  const x = (toStatusId: string, at: string) =>
    ({
      id: at,
      fromStatusId: null,
      fromStatusLabel: null,
      toStatusId,
      toStatusLabel: null,
      at,
    }) as never
  it("reads the latest transition into the current status, the clock the strip reads", () => {
    const transitions = [x("open", "2026-12-01T09:00:00Z"), x("won", "2026-12-01T09:57:00Z")]
    expect(currentStatusSince("won", "2026-12-01T09:00:00Z", transitions)).toBe(
      "2026-12-01T09:57:00Z",
    )
  })
  it("falls back to the task's own date when the history does not end in that status", () => {
    expect(
      currentStatusSince("won", "2026-12-01T09:00:00Z", [x("open", "2026-12-01T08:00:00Z")]),
    ).toBe("2026-12-01T09:00:00Z")
    expect(currentStatusSince("won", null, undefined)).toBeNull()
  })
})
