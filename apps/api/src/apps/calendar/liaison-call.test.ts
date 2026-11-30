// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A meeting with a Liaison call (D12, D26): the create_event result tells the
// agent that outside attendees are not invited yet and how to invite each one
// (the gated client_action_create, kind join, target kernel.call), and the
// manifest's instruction says the same.
import { describe, expect, it } from "bun:test"
import manifest from "~/apps/calendar/app.manifest.json"
import { liaisonCallNotice } from "~/apps/calendar/handlers"

describe("Liaison call guidance", () => {
  it("names the outside attendees and the exact join-link call", () => {
    const n = liaisonCallNotice({ callId: "c-1", outsideAttendees: ["eli@outside.example"] })
    expect(n).toContain("eli@outside.example")
    expect(n).toContain("kernel__client_action_create")
    expect(n).toContain('kind "join"')
    expect(n).toContain('target_id "c-1"')
    expect(n).toContain("approval")
    expect(liaisonCallNotice({ callId: "c-1", outsideAttendees: [] })).not.toContain(
      "client_action_create",
    )
  })

  it("create_event offers liaison_call, and the agent instruction explains the invite path", () => {
    const tool = (manifest.tools as Record<string, unknown>).create_event
    expect(JSON.stringify(tool)).toContain("liaison_call")
    const text = JSON.stringify(manifest)
    expect(text).toContain("LIAISON CALLS")
    expect(text).toContain('kind \\"join\\"')
  })
})
