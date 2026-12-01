// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The call summary's model answer (spec C3 "Finaliser", D25): a JSON object of
// a fixed shape, checked; at most 5 follow-ups; an unusable answer still gives
// a summary; a long transcript is capped and the summary says so.
import { describe, expect, it } from "bun:test"
import {
  MAX_FOLLOWUPS,
  parseSummaryAnswer,
  SUMMARY_INPUT_MAX_CHARS,
  summariseTranscript,
  summaryInput,
} from "~/modules/calls/summary"

describe("parseSummaryAnswer", () => {
  it("reads the summary, the points and the follow-ups, fenced or not", () => {
    const answer = {
      summary: "We agreed on the launch date.",
      points: ["Launch on 3 March"],
      followups: [
        { kind: "task", title: "Book the venue", description: "Two rooms" },
        { kind: "email", to: ["sam@example.com"], subject: "Launch", body: "It is 3 March." },
      ],
    }
    for (const raw of [JSON.stringify(answer), `\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``]) {
      const out = parseSummaryAnswer(raw, false)
      expect(out?.summary).toEqual({
        text: "We agreed on the launch date.",
        points: ["Launch on 3 March"],
        capped: false,
      })
      expect(out?.followups.map((f) => f.kind)).toEqual(["task", "email"])
    }
  })

  it("keeps at most 5 follow-ups and drops the malformed ones", () => {
    const followups = [
      { kind: "meeting", title: "not a kind" },
      { kind: "task" },
      ...Array.from({ length: 8 }, (_, i) => ({ kind: "task", title: `T${i}` })),
    ]
    const out = parseSummaryAnswer(JSON.stringify({ summary: "S", followups }), false)
    expect(out?.followups).toHaveLength(MAX_FOLLOWUPS)
    expect(out?.followups[0]).toEqual({ kind: "task", title: "T0" })
  })

  it("an answer that is not the object is a bare summary of its text", () => {
    const out = parseSummaryAnswer("We talked about the budget.", true)
    expect(out).toEqual({
      summary: { text: "We talked about the budget.", points: [], capped: true },
      followups: [],
    })
    expect(parseSummaryAnswer("   ", false)).toBeNull()
  })
})

describe("summariseTranscript", () => {
  it("caps a long transcript and says so", async () => {
    const long = "x".repeat(SUMMARY_INPUT_MAX_CHARS + 10)
    expect(summaryInput(long).capped).toBe(true)
    let seen = ""
    const out = await summariseTranscript(
      { orgId: "o", userId: "u", threadId: "t", transcript: long },
      async ({ prompt }) => {
        seen = prompt
        return JSON.stringify({ summary: "Long call." })
      },
    )
    expect(seen.length).toBeLessThan(long.length + 100)
    expect(seen).toContain("only its start is shown")
    expect(out?.summary.capped).toBe(true)
  })

  it("no model answer after the retry: no summary, no throw", async () => {
    let asked = 0
    const out = await summariseTranscript(
      { orgId: "o", userId: "u", threadId: "t", transcript: "hi" },
      async () => {
        asked++
        throw new Error("provider down")
      },
      { retryDelayMs: 1 },
    )
    expect(out).toBeNull()
    expect(asked).toBe(2)
  })

  it("S11: one failed model call (a 429 when two calls end together) is retried once, not a missing summary", async () => {
    let asked = 0
    const out = await summariseTranscript(
      { orgId: "o", userId: "u", threadId: "t", transcript: "hi" },
      async () => {
        asked++
        if (asked === 1) throw new Error("HTTP 429: rate limited")
        return JSON.stringify({ summary: "We agreed." })
      },
      { retryDelayMs: 1 },
    )
    expect(asked).toBe(2)
    expect(out?.summary.text).toBe("We agreed.")
  })
})
