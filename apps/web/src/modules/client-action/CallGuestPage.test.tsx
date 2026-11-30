// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A call guest's page (D22, S15) against stubs of the public routes and of the
// media room: a call link opens the guest page (never the document steps);
// name, code, then Join asks /api/public/calls/:id/join with the cookie (no
// Authorization) and connects with the token it got; Leave sends the last
// seq; an ended call says "This call has ended"; a withdrawn invitation says
// so on Join.
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import CallGuestPage, {
  type CallGuestDeps,
  GUEST_WAIT_POLL_MS,
  type GuestRoom,
} from "~/modules/client-action/CallGuestPage"
import ClientActionPage from "~/modules/client-action/ClientActionPage"
import { I18nProvider } from "~/modules/i18n/i18n-context"

const recorderStop = vi.hoisted(() => ({ calls: [] as Array<string | undefined> }))
vi.mock("~/modules/calls/chunk-recorder", () => ({
  createCallRecorder: () => ({
    bind: () => {},
    stop: async (reason?: string) => {
      recorderStop.calls.push(reason)
      return { finalSeq: -1 }
    },
    lastSeq: () => -1,
    stopReason: () => null,
    idle: async () => {},
  }),
}))

const TOKEN = "tok_".padEnd(43, "x")
const CALL = "11111111-1111-4111-8111-111111111111"

const OPEN = {
  state: "open",
  kind: "join",
  sender: { name: "Léa Roux", org: "Maison Alpha" },
  title: "Call with Léa Roux",
  ref: "ab12cd34",
  valid_until: "2030-01-20",
  summary: [],
  invited_email_masked: "a•••@outside.example",
  phrase: null,
  steps: ["review", "identity", "join"],
  call_id: CALL,
}

type Reply = { status: number; body?: unknown }
let calls: Array<{ url: string; init?: RequestInit; body: Record<string, unknown> }>
let replies: Record<string, (body: Record<string, unknown>) => Reply>

function serve(over: Record<string, (body: Record<string, unknown>) => Reply> = {}) {
  replies = {
    open: () => ({ status: 200, body: OPEN }),
    code: () => ({ status: 202, body: { sent_to: "a•••@outside.example" } }),
    verify: () => ({ status: 200, body: { state: "admitted", call_id: CALL, name: "Ana" } }),
    join: () => ({ status: 401, body: { error: { code: "guest_session_required" } } }),
    leave: () => ({ status: 200, body: { data: { left: true, callEnded: false } } }),
    ...over,
  }
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const route = url.split("/").pop() ?? ""
    let body: Record<string, unknown> = {}
    try {
      body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
    } catch {
      body = {}
    }
    calls.push({ url, init, body })
    const r = (replies[route] ?? (() => ({ status: 404 })))(body)
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), {
      status: r.status,
      headers: { "content-type": "application/json" },
    })
  })
}

function fakeRoom(metadata = ""): {
  deps: CallGuestDeps
  room: GuestRoom
  connectedWith: unknown[]
} {
  const connectedWith: unknown[] = []
  const room: GuestRoom = {
    setMicrophoneEnabled: vi.fn(async () => {}),
    setCameraEnabled: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
    micTrack: () => null,
    onMicTrack: () => () => {},
    onDisconnected: () => () => {},
    onRoomMetadata: (fn) => {
      if (metadata) fn(metadata)
      return () => {}
    },
    onRemote: (fn) => {
      fn(["Léa Roux"])
      return () => {}
    },
    mountMedia: () => {},
  }
  return {
    room,
    connectedWith,
    deps: {
      connect: async (grant) => {
        connectedWith.push(grant)
        return room
      },
    },
  }
}

const grant = {
  data: {
    call: { id: CALL, status: "active", transcription: false, transcriptionOffAt: null },
    token: "lk-token",
    url: "wss://rtc.example.test",
    identity: "guest:x",
    name: "Ana",
    serverNowMs: Date.now(),
  },
}

beforeEach(() => {
  calls = []
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe("call guest page", () => {
  it("a call link opens the guest page, never the document steps", async () => {
    serve()
    render(() => (
      <I18nProvider>
        <ClientActionPage token={TOKEN} />
      </I18nProvider>
    ))
    expect(await screen.findByTestId("call-guest-page")).toBeTruthy()
    expect(screen.getByTestId("call-guest-title").textContent).toBe("Call with Léa Roux")
    expect(screen.queryByTestId("client-action-doc")).toBeNull()
    expect(calls.some((c) => c.url.endsWith("/document"))).toBe(false)
  })

  it("an ended call's link says so", async () => {
    serve({
      open: () => ({
        status: 200,
        body: { state: "ended", sender: { name: "Léa", org: "Maison Alpha" }, call_ended: true },
      }),
    })
    render(() => (
      <I18nProvider>
        <ClientActionPage token={TOKEN} />
      </I18nProvider>
    ))
    expect((await screen.findByTestId("call-guest-ended")).textContent).toBe("This call has ended")
  })

  it("name -> code -> Join: the cookie session joins this call, with no Authorization, and Leave sends the last seq", async () => {
    let admitted = false
    serve({
      verify: () => {
        admitted = true
        return { status: 200, body: { state: "admitted", call_id: CALL, name: "Ana" } }
      },
      join: () =>
        admitted
          ? { status: 200, body: grant }
          : { status: 401, body: { error: { code: "guest_session_required" } } },
    })
    const { deps, room, connectedWith } = fakeRoom()
    render(() => (
      <I18nProvider>
        <CallGuestPage token={TOKEN} open={OPEN} deps={deps} />
      </I18nProvider>
    ))
    fireEvent.input(screen.getByTestId("call-guest-name"), { target: { value: "Ana" } })
    fireEvent.click(screen.getByTestId("call-guest-send-code"))
    expect(await screen.findByTestId("call-guest-code-sent")).toBeTruthy()
    fireEvent.input(screen.getByTestId("call-guest-code"), { target: { value: "123456" } })
    fireEvent.click(screen.getByTestId("call-guest-join"))
    expect(await screen.findByTestId("call-guest-in-call")).toBeTruthy()
    expect(connectedWith).toEqual([{ url: "wss://rtc.example.test", token: "lk-token" }])
    expect(room.setMicrophoneEnabled).toHaveBeenCalledWith(true)
    const verify = calls.find((c) => c.url.endsWith("/client-actions/verify"))
    expect(verify?.body).toMatchObject({ t: TOKEN, code: "123456", name: "Ana" })
    // The answer sets the guest session cookie: a fetch that omits credentials drops it.
    expect(verify?.init?.credentials).toBe("include")
    const joins = calls.filter((c) => c.url.endsWith(`/public/calls/${CALL}/join`))
    expect(joins.length).toBe(2)
    for (const j of joins) {
      expect(j.init?.credentials).toBe("include")
      expect(new Headers(j.init?.headers).has("authorization")).toBe(false)
    }
    fireEvent.click(screen.getByTestId("call-guest-leave"))
    expect(await screen.findByTestId("call-guest-left")).toBeTruthy()
    expect(room.disconnect).toHaveBeenCalled()
    expect(calls.some((c) => c.url.endsWith(`/public/calls/${CALL}/leave`))).toBe(true)
  })

  it("the room's metadata saying transcription is off stops the guest's recorder (S8)", async () => {
    recorderStop.calls = []
    let admitted = false
    serve({
      verify: () => {
        admitted = true
        return { status: 200, body: { state: "admitted", call_id: CALL, name: "Ana" } }
      },
      join: () =>
        admitted
          ? {
              status: 200,
              body: { data: { ...grant.data, call: { ...grant.data.call, transcription: true } } },
            }
          : { status: 401, body: { error: { code: "guest_session_required" } } },
    })
    const { deps } = fakeRoom(
      '{"v":1,"transcription":false,"transcriptionOffAt":"2026-11-29T10:01:00.000Z"}',
    )
    render(() => (
      <I18nProvider>
        <CallGuestPage token={TOKEN} open={OPEN} deps={deps} />
      </I18nProvider>
    ))
    fireEvent.input(screen.getByTestId("call-guest-name"), { target: { value: "Ana" } })
    fireEvent.click(screen.getByTestId("call-guest-send-code"))
    expect(await screen.findByTestId("call-guest-code-sent")).toBeTruthy()
    fireEvent.input(screen.getByTestId("call-guest-code"), { target: { value: "123456" } })
    fireEvent.click(screen.getByTestId("call-guest-join"))
    expect(await screen.findByTestId("call-guest-in-call")).toBeTruthy()
    expect(recorderStop.calls).toEqual(["transcription_off"])
  })

  it("a withdrawn invitation says so when the guest tries to join", async () => {
    serve({
      join: () => ({ status: 403, body: { error: { code: "guest_link_closed" } } }),
    })
    render(() => (
      <I18nProvider>
        <CallGuestPage token={TOKEN} open={OPEN} deps={fakeRoom().deps} />
      </I18nProvider>
    ))
    fireEvent.input(screen.getByTestId("call-guest-name"), { target: { value: "Ana" } })
    fireEvent.click(screen.getByTestId("call-guest-send-code"))
    await waitFor(() => expect(screen.getByTestId("call-guest-withdrawn")).toBeTruthy())
    expect(calls.some((c) => c.url.endsWith("/client-actions/code"))).toBe(false)
  })

  it("M2: a guest before the meeting starts waits on 'not started', then joins once a member opened it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      let started = false
      serve({
        join: () =>
          started
            ? { status: 200, body: grant }
            : { status: 409, body: { error: { code: "call_not_started" } } },
      })
      const r = fakeRoom()
      render(() => (
        <I18nProvider>
          <CallGuestPage token={TOKEN} open={OPEN} deps={r.deps} />
        </I18nProvider>
      ))
      fireEvent.input(screen.getByTestId("call-guest-name"), { target: { value: "Ana" } })
      fireEvent.click(screen.getByTestId("call-guest-send-code"))
      await waitFor(() => expect(screen.getByTestId("call-guest-not-started")).toBeTruthy())
      // No code is asked while the session already holds, and no media yet.
      expect(calls.some((c) => c.url.endsWith("/client-actions/code"))).toBe(false)
      expect(r.connectedWith).toHaveLength(0)
      started = true
      await vi.advanceTimersByTimeAsync(GUEST_WAIT_POLL_MS + 50)
      await waitFor(() => expect(r.connectedWith).toHaveLength(1))
      expect(screen.queryByTestId("call-guest-not-started")).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
