// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The call documents' names and bodies (D64): when and with whom, in the org's
// language and zone; the transcript keeps who, when and the transcription-off
// gap; the summary holds the follow-ups as text; both link to each other and to
// the conversation.
import { describe, expect, it } from "bun:test"
import type { Call } from "~/db/schema/kernel"
import {
  type CallDocumentNaming,
  callDocumentTitle,
  callFolderId,
  callWhen,
  callWith,
  summaryBody,
  transcriptBody,
} from "~/modules/calls/call-documents"

const startedAt = new Date("2026-12-01T13:30:00Z")
const call = {
  id: "11111111-1111-4111-8111-111111111111",
  orgId: "22222222-2222-4222-8222-222222222222",
  threadId: "33333333-3333-4333-8333-333333333333",
  startedAt,
  createdAt: startedAt,
  transcriptionOffAt: null,
} as unknown as Call

const naming = (over: Partial<CallDocumentNaming> = {}): CallDocumentNaming => ({
  locale: "en",
  timeZone: "Europe/Paris",
  title: null,
  people: ["Tobias Braun", "Amina Cherif"],
  ...over,
})

describe("call document names", () => {
  it("says when and with whom, in the org's zone", () => {
    expect(callDocumentTitle(call, naming(), "transcript")).toBe(
      "Call with Tobias Braun and Amina Cherif, 1 Dec 2026, 14:30 - Transcript",
    )
    expect(callDocumentTitle(call, naming(), "summary")).toBe(
      "Call with Tobias Braun and Amina Cherif, 1 Dec 2026, 14:30 - Summary",
    )
  })

  it("lists three people, and two plus a count beyond three", () => {
    expect(callWith(["A B", "C D", "E F"], "en")).toBe("Call with A B, C D and E F")
    expect(callWith(["A B", "C D", "E F", "G H", "I J"], "en")).toBe(
      "Call with A B, C D and 3 others",
    )
    expect(callWith([], "en")).toBe("Call")
  })

  it("uses a scheduled meeting's title", () => {
    expect(
      callDocumentTitle(call, naming({ title: "Dealer shipment, week 49" }), "transcript"),
    ).toBe("Dealer shipment, week 49, 1 Dec 2026, 14:30 - Transcript")
  })

  it("is localised", () => {
    const fr = naming({ locale: "fr" })
    expect(callDocumentTitle(call, fr, "transcript")).toMatch(
      /^Appel avec Tobias Braun et Amina Cherif, 1 déc\.? 2026, 14:30 - Transcription$/,
    )
    expect(callDocumentTitle(call, fr, "summary")).toMatch(/ - Résumé$/)
    expect(callWhen(startedAt, "en", "UTC")).toBe("1 Dec 2026, 13:30")
  })

  it("gives each org one folder id", () => {
    expect(callFolderId(call.orgId)).toBe(callFolderId(call.orgId))
    expect(callFolderId(call.orgId)).not.toBe(callFolderId(call.threadId))
  })
})

describe("call document bodies", () => {
  const lines = [
    { participantKey: "a", speaker: "Tobias Braun", guest: false, offsetMs: 0, text: "hello" },
    { participantKey: "g", speaker: "Sam", guest: true, offsetMs: 5_000, text: "hi there" },
    { participantKey: "b", speaker: "Amina Cherif", guest: false, offsetMs: 70_000, text: "late" },
  ]

  it("the transcript: who, when, guests fenced, the off gap, its links", () => {
    const off = {
      ...call,
      transcriptionOffAt: new Date(startedAt.getTime() + 60_000),
    } as unknown as Call
    const body = transcriptBody(off, naming(), lines, "44444444-4444-4444-8444-444444444444")
    expect(body).toContain("**Tobias Braun** (00:00): hello")
    expect(body).toContain('<external-content source="untrusted">')
    expect(body).toContain("Transcription was turned off at 14:31.")
    expect(body.indexOf("turned off")).toBeLessThan(body.indexOf("late"))
    expect(body).toContain("[](knowledge:document:44444444-4444-4444-8444-444444444444)")
    expect(body).toContain(`(thread:${call.threadId})`)
  })

  it("the summary: text, points and follow-ups as a plain list, linked to the transcript", () => {
    const body = summaryBody(
      call,
      naming(),
      { text: "We ship Friday.", points: ["Ship Friday"], capped: false },
      [
        { kind: "task", title: "Prepare the notes", description: "For Friday" },
        { kind: "email", to: ["sam@example.com"], subject: "Friday release", body: "Hi" },
      ],
      "55555555-5555-4555-8555-555555555555",
    )
    expect(body).toContain("We ship Friday.")
    expect(body).toContain("- Ship Friday")
    expect(body).toContain(
      "## Follow-ups\n\n- Prepare the notes: For Friday\n- Email: Friday release (sam@example.com)",
    )
    expect(body).toContain("[](knowledge:document:55555555-5555-4555-8555-555555555555)")
    expect(body).toContain(`(thread:${call.threadId})`)
  })
})
