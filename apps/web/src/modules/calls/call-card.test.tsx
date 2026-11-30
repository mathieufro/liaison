// SPDX-License-Identifier: FSL-1.1-ALv2
//
// T2.4 against CH-CALL-CARD (S11-S13, D13, D16, D25, D38, D39): who and how
// long for every thread member; the summary, follow-ups, Share and Transcript
// for the call's members only, read from the member routes; "Summary visible
// to the people in the call" for everyone else, who never asks for it; no
// summary for an untranscribed call; a follow-up made only on a click, a task
// in the project picked (the last one used first), a second click the same
// task; the transcript in its own tab.
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "~/lib/api-error"
import { projectsStore, resetProjectsStore } from "~/modules/projects/projects-store"
import { ApiContext } from "~/modules/shell/ApiContext"
import { makeTabId, resetTabStore, tabStore } from "~/modules/shell/tab-store"
import { addThread, resetThreadStore } from "~/modules/threads/thread-store"
import { CallCard } from "./CallCard"
import CallTranscriptView from "./CallTranscriptView"
import type { CallCardMeta, CallSummaryView } from "./types"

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

const SUMMARY: CallSummaryView = {
  callId: "c-1",
  threadId: "t-1",
  summary: { text: "We agreed on the Q4 price list.", points: ["Prices up 4%"], capped: false },
  followups: [
    { kind: "task", n: 0, title: "Send the new price list" },
    { kind: "email", n: 1, to: ["dealer@example.com"], subject: "New prices", body: "Hello" },
  ],
  documentId: "doc-1",
}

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
    ...over,
  }
}

function makeApi(
  handlers: {
    get?: (path: string) => unknown
    post?: (path: string, body: unknown) => unknown
  } = {},
) {
  return {
    get: vi.fn(async (path: string) => {
      if (handlers.get) return handlers.get(path)
      if (path === "/calls/c-1/summary") return structuredClone(SUMMARY)
      return {}
    }),
    post: vi.fn(async (path: string, body: unknown) => handlers.post?.(path, body) ?? {}),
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

const summaryCalls = (api: Api) =>
  api.get.mock.calls.filter(([p]) => String(p).includes("/summary")).length

beforeEach(() => {
  resetThreadStore()
  resetTabStore()
  resetProjectsStore()
  try {
    localStorage.clear()
  } catch {
    // no storage in this environment
  }
  addThread({ id: "t-1", type: "thread", title: "Pricing", participants: [me, ana, ben] })
})

afterEach(() => cleanup())

describe("call card, every thread member", () => {
  it("shows the duration and who was in the call", async () => {
    const api = makeApi()
    card(api)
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
  it("reads the members-only line and never asks for the summary", async () => {
    const api = makeApi()
    card(api, meta({ participantIds: ["ana", "ben"] }))
    expect(screen.getByTestId("call-card-members-only").textContent).toBe(
      "Summary visible to the people in the call",
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(summaryCalls(api)).toBe(0)
    expect(screen.queryByTestId("call-card-summary")).toBeNull()
    expect(screen.queryByTestId("call-card-followups")).toBeNull()
    expect(screen.queryByTestId("call-card-share")).toBeNull()
    expect(screen.queryByTestId("call-card-transcript")).toBeNull()
  })

  it("falls back to the members-only line when the server says 403", async () => {
    const api = makeApi({
      get: () => {
        throw new ApiError("not a call member", 403, "not_call_member")
      },
    })
    card(api)
    await screen.findByTestId("call-card-members-only")
    expect(screen.queryByTestId("call-card-summary")).toBeNull()
  })
})

describe("call card, a call member", () => {
  it("reads the summary, the follow-ups, Share and the transcript link", async () => {
    const api = makeApi()
    card(api)
    expect((await screen.findByTestId("call-card-summary-text")).textContent).toBe(
      "We agreed on the Q4 price list.",
    )
    expect(screen.getByTestId("call-card-summary-text").classList.contains("line-clamp-5")).toBe(
      true,
    )
    fireEvent.click(screen.getByTestId("call-card-summary-toggle"))
    expect(screen.getByTestId("call-card-summary-text").classList.contains("line-clamp-5")).toBe(
      false,
    )
    expect(screen.getByTestId("call-card-followup-0-apply").textContent).toBe(
      "Create task: Send the new price list",
    )
    expect(screen.getByTestId("call-card-followup-1-apply").textContent).toBe(
      "Draft email: New prices",
    )
    expect(screen.queryByTestId("call-card-members-only")).toBeNull()
    // Nothing was applied by rendering (D13).
    expect(api.post).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId("call-card-share"))
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith("/calls/c-1/summary/share", {}, expect.anything()),
    )

    fireEvent.click(screen.getByTestId("call-card-transcript"))
    expect(tabStore.activeTabId).toBe(makeTabId("kernel:call-transcript", "c-1"))
  })

  it("shows no summary and asks for none when transcription was off", async () => {
    const api = makeApi()
    card(
      api,
      meta({ hasSummary: false, transcript: "off", transcriptOffReason: "transcription_off" }),
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(summaryCalls(api)).toBe(0)
    expect(screen.queryByTestId("call-card-summary")).toBeNull()
    expect(screen.queryByTestId("call-card-members-only")).toBeNull()
    expect(screen.queryByTestId("call-card-transcript")).toBeNull()
  })

  it("a live call shows who is in it now and no summary yet", () => {
    const api = makeApi()
    card(api, meta({ status: "active", inCallIds: ["ana"], hasSummary: false, durationSec: null }))
    expect(screen.getByTestId("call-card-status").textContent).toBe("Call in progress")
    expect(screen.getByTestId("call-card-people").textContent).toBe("AL")
    expect(summaryCalls(api)).toBe(0)
  })

  it("a task follow-up asks for its project, the last one used first, and a second apply is the same task", async () => {
    projectsStore._setForTest({
      loaded: true,
      items: [
        { id: "p-1", name: "Sales", ownerId: "me", taskCount: 0, archivedAt: null } as never,
        { id: "p-2", name: "Ops", ownerId: "me", taskCount: 0, archivedAt: null } as never,
      ],
    })
    localStorage.setItem("liaison.calls.lastProjectId", "p-2")
    const api = makeApi({
      post: (path, body) =>
        path === "/calls/c-1/followups/0/apply"
          ? {
              kind: "task",
              taskId: "task-9",
              created: (body as { projectId?: string }).projectId === "p-2",
            }
          : {},
    })
    card(api)
    fireEvent.click(await screen.findByTestId("call-card-followup-0-apply"))
    const select = (await screen.findByTestId("call-card-followup-0-project")) as HTMLSelectElement
    await waitFor(() => expect(select.value).toBe("p-2"))
    expect(api.post).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("call-card-followup-0-confirm"))
    await screen.findByTestId("call-card-followup-0-open")
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(api.post).toHaveBeenCalledWith(
      "/calls/c-1/followups/0/apply",
      { projectId: "p-2" },
      expect.anything(),
    )
    // Applied: the button opens the task, it never applies again.
    fireEvent.click(screen.getByTestId("call-card-followup-0-open"))
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(tabStore.activeTabId).toBe(makeTabId("projects:task", "task-9"))
  })

  it("an already applied follow-up opens its task", async () => {
    const api = makeApi({
      get: () => ({
        ...SUMMARY,
        followups: [{ kind: "task", n: 0, title: "Send it", appliedTaskId: "task-1" }],
      }),
    })
    card(api)
    expect((await screen.findByTestId("call-card-followup-0-open")).textContent).toBe(
      "Task created: Send it",
    )
    expect(screen.queryByTestId("call-card-followup-0-apply")).toBeNull()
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
    expect(summaryCalls(api)).toBe(0)
  })

  it("a meeting further away shows its time and no Join yet", () => {
    card(makeApi(), scheduled(3 * 3600_000))
    expect(screen.getByTestId("call-card-status").textContent).toMatch(/^Meeting · /)
    expect(screen.queryByTestId("call-card-join")).toBeNull()
  })
})

describe("transcript tab (D38)", () => {
  function view(api: Api) {
    return render(() => (
      <ApiContext.Provider value={api as never}>
        <CallTranscriptView entityId="c-1" />
      </ApiContext.Provider>
    ))
  }

  it("reads the lines from the transcript route, a guest marked", async () => {
    const api = makeApi({
      get: (path) =>
        path === "/calls/c-1/transcript"
          ? {
              lines: [
                {
                  speaker: "Ana Lopez",
                  at: "2026-11-29T10:00:05.000Z",
                  text: "Hello",
                  guest: false,
                },
                { speaker: "Guest", at: "2026-11-29T10:00:09.000Z", text: "Hi all", guest: true },
              ],
            }
          : {},
    })
    view(api)
    const lines = await screen.findAllByTestId("call-transcript-line")
    expect(lines).toHaveLength(2)
    expect(lines[0]?.textContent).toContain("Hello")
    expect(lines[1]?.getAttribute("data-guest")).toBe("true")
    expect(screen.getAllByTestId("call-transcript-guest")).toHaveLength(1)
  })

  it("someone not in the call reads why there is nothing", async () => {
    const api = makeApi({
      get: () => {
        throw new ApiError("no", 403, "not_call_member")
      },
    })
    view(api)
    await screen.findByTestId("call-transcript-members-only")
    expect(screen.queryByTestId("call-transcript-line")).toBeNull()
  })
})
