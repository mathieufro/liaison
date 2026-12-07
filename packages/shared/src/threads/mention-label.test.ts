// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { mentionChipLabel, mentionPrefix } from "./mention-label"

describe("mentionPrefix", () => {
  it("is @ for people, agents and approvals, # for everything else", () => {
    expect(mentionPrefix("user:1")).toBe("@")
    expect(mentionPrefix("agent:1")).toBe("@")
    expect(mentionPrefix("kernel:user:1")).toBe("@")
    expect(mentionPrefix("kernel:approval_request:1")).toBe("@")
    expect(mentionPrefix("tickets:ticket:1")).toBe("#")
    expect(mentionPrefix("thread:1")).toBe("#")
    expect(mentionPrefix("projects:task:1")).toBe("#")
  })
})

describe("mentionChipLabel", () => {
  it("prefixes the label, keeps one that already carries the prefix, drops @ under #", () => {
    expect(mentionChipLabel("tickets:ticket:1", "ticket-1")).toBe("#ticket-1")
    expect(mentionChipLabel("tickets:ticket:1", "#ticket-1")).toBe("#ticket-1")
    expect(mentionChipLabel("projects:project:1", "@Launch")).toBe("#Launch")
    expect(mentionChipLabel("user:1", "Alice")).toBe("@Alice")
    expect(mentionChipLabel("user:1", "@Alice")).toBe("@Alice")
  })
})
