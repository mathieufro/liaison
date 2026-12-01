// SPDX-License-Identifier: FSL-1.1-ALv2
//
// T2.4 against CH-CALL-CARD (S11-S13, D16): who and how long for every thread
// member; once the call is over, links to the transcript and summary
// Knowledge documents for the call's members only, opening the Knowledge
// document viewer; "Summary visible to the people in the call" for everyone
// else; nothing else on the card (no summary text, follow-ups or Share).
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiContext } from "~/modules/shell/ApiContext"
import { makeTabId, resetTabStore, tabStore } from "~/modules/shell/tab-store"
import { addThread, resetThreadStore } from "~/modules/threads/thread-store"
import { CallCard, callCardMeta } from "./CallCard"
import type { CallCardMeta } from "./types"

vi.mock("~/modules/auth/auth-store", () => ({
  hasScope: () => true,
  userFromToken: () => ({ userId: "me", name: "Me", scopes: ["*"] }),
  onAuthCleared: () => () => {},
}))

const startCall = vi.hoisted(() => vi.fn())
vi.mock("./store", async (orig) => ({
  ...((await orig()) as object),
  callsStore: () => ({ startCall }),
  callsCapability: () => ({ available: true, reason: null, transcription: true }),
  isInCallOnThread: () => false,
}))

const me = { id: "me", name: "Me", avatarUrl: null, participantType: "user" as const }
const ana = { id: "ana", name: "Ana Lopez", avatarUrl: null, participantType: "user" as const }
const ben = { id: "ben", name: "Ben Ito", avatarUrl: null, participantType: "user" as const }

function meta(over: Partial<CallCardMeta> = {}): CallCardMeta {
  return {
    type: "call",
    callId: "c-1",
    status: "ended",
    startedBy: "me",
    startedAt: "2026-11-29T10:00:00.000Z",
    endedAt: "2026-11-29T10:12:34.000Z",
    durationSec: 754,
    participantIds: ["me", "ana"],
    inCallIds: [],
    transcriptionOffAt: null,
    hasSummary: true,
    transcript: "available",
    transcriptDocumentId: "doc-transcript",
    summaryDocumentId: "doc-summary",
    ...over,
  }
}

function makeApi() {
  return {
    get: vi.fn(async () => ({})),
    post: vi.fn(async () => ({})),
    patch: vi.fn(async () => ({})),
    delete: vi.fn(async () => ({})),
  }
}

type Api = ReturnType<typeof makeApi>

function card(api: Api, m: CallCardMeta = meta()) {
  return render(() => (
    <ApiContext.Provider value={api as never}>
      <CallCard messageId="m-1" threadId="t-1" metadata={m} />
    </ApiContext.Provider>
  ))
}

/** The card shows nothing beyond its links: no summary text, follow-ups or Share. */
function expectNoExtras() {
  for (const id of [
    "call-card-summary-text",
    "call-card-summary-toggle",
    "call-card-followups",
    "call-card-share",
  ]) {
    expect(screen.queryByTestId(id)).toBeNull()
  }
}

beforeEach(() => {
  resetThreadStore()
  resetTabStore()
  addThread({ id: "t-1", type: "thread", title: "Pricing", participants: [me, ana, ben] })
})

afterEach(() => cleanup())

describe("call card metadata", () => {
  it("reads the document ids defensively", () => {
    const m = callCardMeta({
      type: "call",
      callId: "c-1",
      transcriptDocumentId: 42,
      summaryDocumentId: "doc-summary",
    })
    expect(m?.transcriptDocumentId).toBeNull()
    expect(m?.summaryDocumentId).toBe("doc-summary")
    expect(callCardMeta({ type: "call", callId: "c-1" })?.transcriptDocumentId).toBeNull()
  })
})

describe("call card, every thread member", () => {
  it("shows the duration and who was in the call", () => {
    card(makeApi())
    expect(screen.getByTestId("call-card-status").textContent).toBe("Call · 12:34")
    const people = screen.getByTestId("call-card-people")
    expect(people.textContent).toContain("M")
    expect(people.textContent).toContain("A")
    expect(people.textContent).not.toContain("B")
  })

  it("says until when it was transcribed when switched off mid-call", () => {
    card(makeApi(), meta({ transcriptionOffAt: "2026-11-29T10:05:00.000Z" }))
    expect(screen.getByTestId("call-card-transcribed-until").textContent).toMatch(
      /^Transcribed until \d{1,2}:05/,
    )
  })
})

describe("call card, someone who was not in the call (D16)", () => {
  it("reads the members-only line and gets no links", () => {
    const api = makeApi()
    card(api, meta({ participantIds: ["ana", "ben"] }))
    expect(screen.getByTestId("call-card-members-only").textContent).toBe(
      "Summary visible to the people in the call",
    )
    expect(screen.queryByTestId("call-card-transcript")).toBeNull()
    expect(screen.queryByTestId("call-card-summary")).toBeNull()
    expectNoExtras()
    expect(api.get).not.toHaveBeenCalled()
  })
})

describe("call card, a call member", () => {
  it("opens the transcript and the summary in the Knowledge document viewer", () => {
    const api = makeApi()
    card(api)
    expect(screen.queryByTestId("call-card-members-only")).toBeNull()
    expectNoExtras()
    expect(screen.getByTestId("call-card-transcript").textContent).toBe("Transcript")
    expect(screen.getByTestId("call-card-summary").textContent).toBe("Summary")

    fireEvent.click(screen.getByTestId("call-card-transcript"))
    expect(tabStore.activeTabId).toBe(makeTabId("knowledge:document", "doc-transcript"))
    fireEvent.click(screen.getByTestId("call-card-summary"))
    expect(tabStore.activeTabId).toBe(makeTabId("knowledge:document", "doc-summary"))
    // The card reads nothing from the server itself.
    expect(api.get).not.toHaveBeenCalled()
    expect(api.post).not.toHaveBeenCalled()
  })

  it("leaves out a link whose document is not there", () => {
    card(makeApi(), meta({ summaryDocumentId: null, hasSummary: false }))
    expect(screen.getByTestId("call-card-transcript")).toBeTruthy()
    expect(screen.queryByTestId("call-card-summary")).toBeNull()
    cleanup()
    card(makeApi(), meta({ transcriptDocumentId: null }))
    expect(screen.queryByTestId("call-card-transcript")).toBeNull()
    expect(screen.getByTestId("call-card-summary")).toBeTruthy()
  })

  it("shows no links when transcription was off", () => {
    card(
      makeApi(),
      meta({
        hasSummary: false,
        transcript: "off",
        transcriptOffReason: "transcription_off",
        transcriptDocumentId: null,
        summaryDocumentId: null,
      }),
    )
    expect(screen.queryByTestId("call-card-transcript")).toBeNull()
    expect(screen.queryByTestId("call-card-summary")).toBeNull()
    expect(screen.queryByTestId("call-card-members-only")).toBeNull()
  })

  it("a live call shows who is in it now and no links", () => {
    card(makeApi(), meta({ status: "active", inCallIds: ["ana"], durationSec: null }))
    expect(screen.getByTestId("call-card-status").textContent).toBe("Call in progress")
    expect(screen.getByTestId("call-card-people").textContent).toBe("AL")
    expect(screen.queryByTestId("call-card-transcript")).toBeNull()
    expect(screen.queryByTestId("call-card-summary")).toBeNull()
    expect(screen.queryByTestId("call-card-members-only")).toBeNull()
  })
})

describe("call card, a scheduled meeting (S16)", () => {
  const scheduled = (inMs: number) =>
    meta({
      status: "scheduled",
      scheduledAt: new Date(Date.now() + inMs).toISOString(),
      startedAt: null,
      endedAt: null,
      durationSec: null,
      participantIds: [],
      hasSummary: false,
      transcript: "pending",
    })

  it("says when it is and offers Join from 15 minutes before; Join presses Call", () => {
    startCall.mockClear()
    const api = makeApi()
    card(api, scheduled(10 * 60_000))
    expect(screen.getByTestId("call-card-status").textContent).toMatch(/^Meeting · /)
    fireEvent.click(screen.getByTestId("call-card-join"))
    expect(startCall).toHaveBeenCalledWith("t-1")
    expect(api.get).not.toHaveBeenCalled()
  })

  it("a meeting further away shows its time and no Join yet", () => {
    card(makeApi(), scheduled(3 * 3600_000))
    expect(screen.getByTestId("call-card-status").textContent).toMatch(/^Meeting · /)
    expect(screen.queryByTestId("call-card-join")).toBeNull()
  })
})
