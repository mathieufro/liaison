// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A CALL GUEST'S PAGE (D22, S15): what a person outside the organisation sees
// when their invitation link is a call link (kind `join`). The call alone:
// who invited them and from where, never the conversation, its people, files
// or transcript.
//
// Steps: their name and a microphone test, then the emailed code, then Join.
// The right code gives this browser a session for this call only (a cookie the
// page never reads); Join asks for the media token with it and connects. The
// microphone is recorded for the transcript as a member's is (30 s pieces, the
// call recorder), through the guest's own chunk route. Leaving sends the last
// seq; closing the page sends it as a beacon. A call that ended shows "This
// call has ended"; a withdrawn invitation shows that it was withdrawn.

import { type Component, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js"
import { createStore } from "solid-js/store"
import { ApiError } from "~/lib/api-error"
import { transcriptionOffIn } from "~/modules/calls/room-metadata"
import { useI18n } from "~/modules/i18n/i18n-context"
import { guestChunkApi, guestJoin, guestLeave, guestLeaveBeacon } from "./call-guest-api"
import { postPublic } from "./public-api"

export interface CallGuestOpen {
  title: string
  sender: { name: string; org: string }
  invited_email_masked: string
  call_id: string
  summary: Array<{ k: string; v: string }>
}

type Step = "intro" | "code" | "waiting" | "connecting" | "in_call" | "left" | "ended" | "withdrawn"

/** How often a guest waiting for the meeting to start tries again. */
export const GUEST_WAIT_POLL_MS = 10_000

interface GuestState {
  step: Step
  name: string
  code: string
  codeTo: string | null
  note: string | null
  busy: boolean
  micLevel: number
  micTesting: boolean
  muted: boolean
  cameraOn: boolean
  others: string[]
}

/** The narrow part of the call room the page uses (a test passes a stand-in). */
export interface GuestRoom {
  setMicrophoneEnabled: (on: boolean) => Promise<void>
  setCameraEnabled: (on: boolean) => Promise<void>
  disconnect: () => Promise<void>
  micTrack: () => MediaStreamTrack | null
  onMicTrack: (fn: (t: MediaStreamTrack | null) => void) => () => void
  onDisconnected: (fn: (reason: string | null) => void) => () => void
  /** The room's metadata now and on each change (the transcription state, S8). */
  onRoomMetadata: (fn: (metadata: string) => void) => () => void
  /** Remote people by name, and remote media elements to show or play. */
  onRemote: (fn: (names: string[]) => void) => () => void
  mountMedia: (el: HTMLElement) => void
}

export interface CallGuestDeps {
  connect: (grant: { url: string; token: string }) => Promise<GuestRoom>
}

/** The real room: livekit-client, loaded only when a guest joins. */
export const defaultGuestDeps: CallGuestDeps = {
  connect: async (grant) => {
    const [{ connectCallRoom }, { RoomEvent, Track }] = await Promise.all([
      import("~/modules/calls/livekit-room"),
      import("livekit-client"),
    ])
    const handle = await connectCallRoom(grant)
    const room = handle.room
    let mediaRoot: HTMLElement | null = null
    const remoteListeners = new Set<(names: string[]) => void>()
    const names = () =>
      room ? [...room.remoteParticipants.values()].map((p) => p.name || p.identity) : []
    const tell = () => {
      for (const fn of remoteListeners) fn(names())
    }
    room
      ?.on(RoomEvent.ParticipantConnected, tell)
      .on(RoomEvent.ParticipantDisconnected, tell)
      .on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind !== Track.Kind.Audio && track.kind !== Track.Kind.Video) return
        const el = track.attach()
        el.dataset.testid = `call-guest-remote-${track.kind}`
        if (track.kind === Track.Kind.Video) el.className = "w-full rounded-lg bg-black"
        mediaRoot?.append(el)
      })
      .on(RoomEvent.TrackUnsubscribed, (track) => {
        for (const el of track.detach()) el.remove()
      })
    return {
      setMicrophoneEnabled: handle.setMicrophoneEnabled,
      setCameraEnabled: handle.setCameraEnabled,
      disconnect: handle.disconnect,
      micTrack: handle.micTrack,
      onMicTrack: handle.onMicTrack,
      onDisconnected: handle.onDisconnected,
      onRoomMetadata: handle.onRoomMetadata,
      onRemote: (fn) => {
        remoteListeners.add(fn)
        fn(names())
        return () => remoteListeners.delete(fn)
      },
      mountMedia: (el) => {
        mediaRoot = el
      },
    }
  },
}

export interface CallGuestPageProps {
  token: string
  open: CallGuestOpen
  deps?: CallGuestDeps
}

const CallGuestPage: Component<CallGuestPageProps> = (props) => {
  const i18n = useI18n()
  const deps = props.deps ?? defaultGuestDeps
  const [s, set] = createStore<GuestState>({
    step: "intro",
    name: "",
    code: "",
    codeTo: null,
    note: null,
    busy: false,
    micLevel: 0,
    micTesting: false,
    muted: false,
    cameraOn: false,
    others: [],
  })
  const [mediaEl, setMediaEl] = createSignal<HTMLElement | null>(null)
  const callId = () => props.open.call_id
  let room: GuestRoom | null = null
  let recorder: import("~/modules/calls/chunk-recorder").CallRecorder | null = null
  let stopTest: (() => void) | null = null
  const unsubs: Array<() => void> = []

  const stopMicTest = () => {
    stopTest?.()
    stopTest = null
    set({ micTesting: false, micLevel: 0 })
  }

  async function testMic() {
    if (s.micTesting) {
      stopMicTest()
      return
    }
    try {
      const { startMicCheck } = await import("~/modules/calls/mic-check")
      stopTest = await startMicCheck((level) => set("micLevel", level))
      set("micTesting", true)
    } catch {
      set("note", i18n.t("calls.guest.micBlocked"))
    }
  }

  const ended = (err: unknown) =>
    err instanceof ApiError && (err.status === 410 || err.code === "call_ended")
  const withdrawn = (err: unknown) =>
    err instanceof ApiError &&
    (err.code === "guest_link_closed" || err.code === "removed_from_call")
  // A guest never starts a meeting (M2): until a member opens it, the page waits and retries.
  const notStarted = (err: unknown) => err instanceof ApiError && err.code === "call_not_started"
  let waitTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(waitTimer))

  /** Join now, or wait for the meeting to start and join then. */
  async function joinOrWait(): Promise<void> {
    try {
      await connect()
    } catch (err) {
      if (!notStarted(err)) throw err
      set({ step: "waiting", busy: false })
      clearTimeout(waitTimer)
      waitTimer = setTimeout(() => {
        joinOrWait().catch((later) => {
          if (ended(later) || withdrawn(later)) {
            set({ busy: false, step: ended(later) ? "ended" : "withdrawn" })
            return
          }
          // A blip: keep waiting, try again at the next tick.
          set({ step: "waiting", busy: false })
          waitTimer = setTimeout(() => void joinOrWait().catch(() => {}), GUEST_WAIT_POLL_MS)
        })
      }, GUEST_WAIT_POLL_MS)
    }
  }

  /** The emailed code; a browser already admitted to this call joins at once. */
  async function sendCode() {
    if (!s.name.trim()) {
      set("note", i18n.t("calls.guest.nameNeeded"))
      return
    }
    set({ busy: true, note: null })
    try {
      await joinOrWait()
      return
    } catch (err) {
      if (ended(err) || withdrawn(err)) {
        set({ busy: false, step: ended(err) ? "ended" : "withdrawn" })
        return
      }
      // No session yet (401): the code makes one.
    }
    const a = await postPublic("code", { t: props.token })
    set("busy", false)
    if (a.status === 202) {
      set({
        step: "code",
        codeTo: typeof a.body?.sent_to === "string" ? a.body.sent_to : null,
      })
      return
    }
    if (a.status === 503 || a.status === 410) {
      set("step", "ended")
      return
    }
    set("note", i18n.t("calls.guest.codeFailed"))
  }

  async function verifyAndJoin() {
    set({ busy: true, note: null })
    // The answer sets this call's guest session cookie: it must be kept (credentials).
    const a = await postPublic(
      "verify",
      { t: props.token, code: s.code.trim(), name: s.name.trim(), lang: i18n.locale() },
      null,
      "include",
    )
    if (a.status === 200 && a.body?.state === "admitted") {
      try {
        await joinOrWait()
      } catch (err) {
        set({ busy: false, step: ended(err) ? "ended" : withdrawn(err) ? "withdrawn" : "code" })
        if (!ended(err) && !withdrawn(err)) set("note", i18n.t("calls.guest.joinFailed"))
      }
      return
    }
    set("busy", false)
    if (a.status === 410) {
      set("step", a.body?.call_ended === true ? "ended" : "withdrawn")
      return
    }
    set("note", i18n.t("calls.guest.codeWrong"))
  }

  async function connect() {
    const grant = await guestJoin(callId())
    stopMicTest()
    set("step", "connecting")
    const offset = grant.serverNowMs - Date.now()
    room = await deps.connect({ url: grant.url, token: grant.token })
    const el = mediaEl()
    if (el) room.mountMedia(el)
    unsubs.push(room.onRemote((names) => set("others", names)))
    unsubs.push(
      room.onDisconnected(() => {
        void finish("left", false)
      }),
    )
    await room.setMicrophoneEnabled(true)
    if (grant.call.transcription && !grant.call.transcriptionOffAt) {
      const { createCallRecorder } = await import("~/modules/calls/chunk-recorder")
      recorder = createCallRecorder({
        api: guestChunkApi(callId()),
        callId: callId(),
        deviceId: "guest",
        serverNow: (local) => local + offset,
      })
      recorder.bind(room.micTrack())
      unsubs.push(room.onMicTrack((t) => recorder?.bind(t)))
      // A guest has no app socket: the room's metadata is how a switch-off
      // (by a member, or a spent reservation) reaches this recorder (S8).
      unsubs.push(
        room.onRoomMetadata((metadata) => {
          if (transcriptionOffIn(metadata)) void recorder?.stop("transcription_off")
        }),
      )
    }
    set({ step: "in_call", busy: false, muted: false })
  }

  async function finish(step: Step, tellServer: boolean) {
    const r = room
    room = null
    for (const u of unsubs.splice(0)) u()
    const { finalSeq } = (await recorder?.stop()) ?? { finalSeq: -1 }
    recorder = null
    await r?.disconnect().catch(() => {})
    if (tellServer) await guestLeave(callId(), finalSeq).catch(() => {})
    set({ step, others: [], busy: false })
  }

  const onPageHide = () => {
    if (!room) return
    guestLeaveBeacon(callId(), recorder?.lastSeq() ?? -1)
  }
  window.addEventListener("pagehide", onPageHide)
  onCleanup(() => {
    window.removeEventListener("pagehide", onPageHide)
    stopMicTest()
    void finish("left", true)
  })

  async function toggleMute() {
    if (!room) return
    await room.setMicrophoneEnabled(s.muted)
    set("muted", !s.muted)
  }

  async function toggleCamera() {
    if (!room) return
    await room.setCameraEnabled(!s.cameraOn)
    set("cameraOn", !s.cameraOn)
  }

  const button =
    "min-h-[44px] rounded-lg bg-accent px-4 text-[15px] font-medium text-accent-foreground disabled:opacity-50"
  const quiet =
    "min-h-[44px] rounded-lg border border-border px-4 text-[15px] text-text disabled:opacity-50"

  return (
    <main data-testid="call-guest-page" class="mx-auto w-full max-w-[560px] px-4 py-10">
      <h1 data-testid="call-guest-title" class="text-[22px] font-semibold">
        {props.open.title}
      </h1>
      <p class="mt-1 text-text-secondary">
        {i18n.t("calls.guest.invitedBy", {
          name: props.open.sender.name,
          org: props.open.sender.org,
        })}
      </p>
      <For each={props.open.summary}>
        {(row) => (
          <p class="mt-1 text-text-secondary">
            {row.k}: {i18n.fmtDate(new Date(row.v), { dateStyle: "long", timeStyle: "short" })}
          </p>
        )}
      </For>

      <Switch>
        <Match when={s.step === "intro"}>
          <div class="mt-8 flex flex-col gap-4">
            <label class="flex flex-col gap-1">
              <span class="text-[14px] font-medium">{i18n.t("calls.guest.yourName")}</span>
              <input
                data-testid="call-guest-name"
                class="min-h-[44px] rounded-lg border border-border bg-bg px-3"
                value={s.name}
                maxLength={200}
                autocomplete="name"
                onInput={(e) => set("name", e.currentTarget.value)}
              />
            </label>
            <div class="flex items-center gap-3">
              <button
                type="button"
                data-testid="call-guest-mic-test"
                class={quiet}
                onClick={() => void testMic()}
              >
                {s.micTesting ? i18n.t("calls.guest.micTestStop") : i18n.t("calls.guest.micTest")}
              </button>
              <meter
                data-testid="call-guest-mic-level"
                aria-label={i18n.t("calls.guest.micLevel")}
                min={0}
                max={100}
                value={Math.round(s.micLevel * 100)}
                class="h-2 flex-1"
              />
            </div>
            <button
              type="button"
              data-testid="call-guest-send-code"
              class={button}
              disabled={s.busy}
              onClick={() => void sendCode()}
            >
              {i18n.t("calls.guest.continue")}
            </button>
            <p class="text-[13px] text-text-secondary">
              {i18n.t("calls.guest.codeExplained", { email: props.open.invited_email_masked })}
            </p>
          </div>
        </Match>
        <Match when={s.step === "code"}>
          <div class="mt-8 flex flex-col gap-4">
            <p data-testid="call-guest-code-sent">
              {i18n.t("calls.guest.codeSent", {
                email: s.codeTo ?? props.open.invited_email_masked,
              })}
            </p>
            <input
              data-testid="call-guest-code"
              class="min-h-[44px] rounded-lg border border-border bg-bg px-3 tracking-widest"
              inputmode="numeric"
              autocomplete="one-time-code"
              maxLength={12}
              value={s.code}
              aria-label={i18n.t("calls.guest.code")}
              onInput={(e) => set("code", e.currentTarget.value)}
            />
            <button
              type="button"
              data-testid="call-guest-join"
              class={button}
              disabled={s.busy || s.code.trim().length < 6}
              onClick={() => void verifyAndJoin()}
            >
              {i18n.t("calls.guest.join")}
            </button>
          </div>
        </Match>
        <Match when={s.step === "connecting"}>
          <p data-testid="call-guest-connecting" class="mt-8 text-text-secondary">
            {i18n.t("calls.ui.connecting")}
          </p>
        </Match>
        <Match when={s.step === "in_call"}>
          <div data-testid="call-guest-in-call" class="mt-8 flex flex-col gap-4">
            <p>
              {s.others.length === 0
                ? i18n.t("calls.guest.waiting")
                : i18n.t("calls.ui.inCallWith", { names: s.others.join(", ") })}
            </p>
            <div class="flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="call-guest-mute"
                class={quiet}
                aria-pressed={s.muted}
                onClick={() => void toggleMute()}
              >
                {s.muted ? i18n.t("calls.ui.unmute") : i18n.t("calls.ui.mute")}
              </button>
              <button
                type="button"
                data-testid="call-guest-camera"
                class={quiet}
                aria-pressed={s.cameraOn}
                onClick={() => void toggleCamera()}
              >
                {s.cameraOn ? i18n.t("calls.ui.cameraOff") : i18n.t("calls.ui.cameraOn")}
              </button>
              <button
                type="button"
                data-testid="call-guest-leave"
                class={quiet}
                onClick={() => void finish("left", true)}
              >
                {i18n.t("calls.ui.leave")}
              </button>
            </div>
          </div>
        </Match>
        <Match when={s.step === "left"}>
          <div class="mt-8 flex flex-col gap-4">
            <p data-testid="call-guest-left">{i18n.t("calls.guest.left")}</p>
            <button
              type="button"
              data-testid="call-guest-rejoin"
              class={button}
              disabled={s.busy}
              onClick={() => {
                set({ busy: true, note: null })
                joinOrWait().catch((err) => {
                  set({
                    busy: false,
                    step: ended(err) ? "ended" : withdrawn(err) ? "withdrawn" : "left",
                  })
                })
              }}
            >
              {i18n.t("calls.guest.rejoin")}
            </button>
          </div>
        </Match>
        <Match when={s.step === "waiting"}>
          <p
            data-testid="call-guest-not-started"
            role="status"
            class="mt-8 text-[17px] font-medium"
          >
            {i18n.t("calls.guest.notStarted", { org: props.open.sender.org })}
          </p>
        </Match>
        <Match when={s.step === "ended"}>
          <p data-testid="call-guest-ended" class="mt-8 text-[17px] font-medium">
            {i18n.t("calls.guestCallEnded")}
          </p>
        </Match>
        <Match when={s.step === "withdrawn"}>
          <p data-testid="call-guest-withdrawn" class="mt-8 text-[17px] font-medium">
            {i18n.t("calls.guest.withdrawn")}
          </p>
        </Match>
      </Switch>
      <Show when={s.note}>
        <p data-testid="call-guest-note" role="alert" class="mt-4 text-[14px] text-danger">
          {s.note}
        </p>
      </Show>
      <div ref={setMediaEl} data-testid="call-guest-media" class="mt-6 grid gap-2" />
    </main>
  )
}

export default CallGuestPage

/** The page of a call link whose call has ended (no token step at all). */
export const CallGuestEnded: Component = () => {
  const i18n = useI18n()
  return (
    <main data-testid="call-guest-page" class="mx-auto w-full max-w-[560px] px-4 py-16">
      <p data-testid="call-guest-ended" class="text-[17px] font-medium">
        {i18n.t("calls.guestCallEnded")}
      </p>
    </main>
  )
}
