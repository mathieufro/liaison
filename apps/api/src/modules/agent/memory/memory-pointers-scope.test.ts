// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A TURN WITHOUT THE MEMORY TOOLS IS POINTED AT NO MEMORY. The charter's memory paragraphs, the
// recalled hits' thread handles, message ids and file paths, and the resume line's transcript
// search all name reads whose tools (`kernel:agent:memory`) are locked to such a turn: a weak
// model announced "Let me read one past episode, e.g. thread-28." and stopped. Without the scope
// they are left out; the facts recalled stay.
import { describe, expect, it } from "bun:test"
import { renderAgentCharter, resumeLine } from "~/modules/agent/context/context"
import type { MemorySearchHit } from "~/modules/agent/memory/memory-search"
import { renderRecalledBlock, turnHoldsMemory } from "./memory-recall"

const charterParams = {
  displayName: "Sam's agent",
  handle: "sam",
  purpose: "Helps Sam.",
  orgName: "Acme",
}

const transcriptHit = {
  kind: "transcript",
  key: "m:1",
  snippet: "the visit moved to Thursday",
  threadHandle: "thread-28",
  messageId: "00000000-0000-0000-0000-0000000cafe1",
  author: "Sam",
  date: "2026-11-10",
  requiredScopes: [],
  fusedScore: 0.5,
} as unknown as MemorySearchHit

const fileHit = {
  kind: "file",
  key: "f:1",
  path: "episodes/thread-28/2026-11-10.md",
  description: "the visit plan",
  snippet: "Thursday at ten",
  requiredScopes: [],
  fusedScore: 0.4,
} as unknown as MemorySearchHit

describe("memory pointers follow the memory scope", () => {
  it("the scope is held through a grant, a wildcard or the bare scope", () => {
    expect(turnHoldsMemory(["kernel:agent:memory"])).toBe(true)
    expect(turnHoldsMemory(["*"])).toBe(true)
    expect(turnHoldsMemory(["kernel:*"])).toBe(true)
    expect(turnHoldsMemory(["kernel:threads:read", "mail:conversations:read"])).toBe(false)
    expect(turnHoldsMemory([])).toBe(false)
  })

  it("the charter names the memory tools only when the turn holds them", async () => {
    const withMemory = await renderAgentCharter(charterParams)
    expect(withMemory).toContain("kernel__memory_view")
    expect(withMemory).toContain("episodes/")
    expect(withMemory).toContain("Write memory only")

    const without = await renderAgentCharter({ ...charterParams, memory: false })
    for (const pointer of [
      "kernel__memory",
      "episodes/",
      "MEMORY.md",
      "Write memory only",
      "memory calls",
    ]) {
      expect(without).not.toContain(pointer)
    }
    expect(without.startsWith("<agent-charter>")).toBe(true)
    expect(without.endsWith("</agent-charter>")).toBe(true)
    expect(without).toContain("You are Sam's agent (sam)")
    expect(without).toContain("How the company works is company knowledge")
  })

  it("recalled hits keep their facts but lose their handles, ids and paths without the scope", () => {
    const pointed = renderRecalledBlock([transcriptHit, fileHit], true)
    expect(pointed).toContain("thread-28")
    expect(pointed).toContain("00000000-0000-0000-0000-0000000cafe1")

    const plain = renderRecalledBlock([transcriptHit, fileHit], false)
    expect(plain).not.toContain("thread-28")
    expect(plain).not.toContain("cafe1")
    expect(plain).not.toContain("episodes/")
    expect(plain).toContain("the visit moved to Thursday")
    expect(plain).toContain("2026-11-10, Sam")
    expect(plain).toContain("the visit plan Thursday at ten")
  })

  it("the resume line points at the transcript search only when the turn can search", () => {
    const hour = 3_600_000
    expect(resumeLine(3 * hour)).toContain("search the transcript")
    expect(resumeLine(3 * hour, false)).toBe(
      "Resumed after 3 hours. Earlier messages are summarized above.",
    )
  })
})
