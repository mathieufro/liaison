// SPDX-License-Identifier: FSL-1.1-ALv2
// A refused decision says why in words: the deciding scope, what a tainted request also demands,
// or that it is one person's to decide. Never a bare "forbidden".
import { describe, expect, it } from "bun:test"
import { notYoursToDecide } from "./decide"

describe("notYoursToDecide", () => {
  it("names the row's deciding scope, else the app's approve scope", () => {
    expect(
      notYoursToDecide({
        tool_name: "invoicing:invoice_issue",
        approve_scope: null,
        resource_owner_id: null,
      }),
    ).toContain("needs invoicing:approve")
    expect(
      notYoursToDecide({
        tool_name: "kernel:memory_create",
        approve_scope: "tickets:tickets:read",
        resource_owner_id: null,
        metadata: { taintAudienceMustHold: ["tickets:tickets:read", "contacts:contacts:read"] },
      }),
    ).toMatch(/needs tickets:tickets:read, and also contacts:contacts:read/)
  })

  it("an owner-routed request is said to be one person's", () => {
    const m = notYoursToDecide({
      tool_name: "mail:compose",
      approve_scope: "mail:approve",
      resource_owner_id: "00000000-0000-0000-0000-000000000001",
    })
    expect(m).toContain("routed to one person")
    expect(m).not.toBe("forbidden")
  })
})
