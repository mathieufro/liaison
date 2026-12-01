// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE CALL PANEL (CH-CALL-PANEL, S4, S8, D9, D27), docked at the top of the
// thread view while this device is in the thread's call: one tile per
// participant (the camera when on, else the avatar), who is speaking, each
// connection's quality, and the controls (mute, camera, screen share, Ring…
// in a group, leave) with the Transcribing badge and its switch. It sits
// under the header, so the chat dock never covers it. It reads the shell's
// calls store: closing this view or going elsewhere keeps the call (the mini
// call bar takes over), and it is gone the moment the call is.

import {
  Maximize2,
  Mic,
  MicOff,
  MonitorUp,
  PhoneOff,
  Signal,
  SignalLow,
  SignalMedium,
  Video,
  VideoOff,
} from "lucide-solid"
import {
  type Component,
  createEffect,
  createSignal,
  Index,
  type JSX,
  onCleanup,
  Show,
} from "solid-js"
import { Dynamic } from "solid-js/web"
import { useI18n } from "~/modules/i18n/i18n-context"
import { avatarColors } from "~/ui/avatar-palette"
import { Switch } from "~/ui/Switch"
import { Tooltip } from "~/ui/Tooltip"
import {
  callElapsedSeconds,
  createSecondClock,
  formatCallDuration,
  transcriptionBadge,
} from "./call-status"
import { emailedAfterCallNotice } from "./emailed-notice"
import { GuestInvite } from "./GuestInvite"
import { RingPicker } from "./RingPicker"
import {
  type AttachableTrack,
  type CallTile,
  createRoomView,
  guestTileName,
  type RoomLike,
} from "./room-view"
import { screenShareSupport } from "./screen-share-support"
import { activeCall, callRoom, callsStore } from "./store"
import { isGroupThread, otherHumans } from "./thread-calls"

interface CallPanelProps {
  threadId: string
  threadType?: string
  participants: Array<{
    id: string
    name: string
    avatarUrl: string | null
    participantType?: "user" | "agent"
  }>
  currentUserId: string
  /** Opens the call's stage view (S33); absent where no stage can show (dock window, phone). */
  onExpand?: () => void
}

const QUALITY_KEY: Record<CallTile["quality"], string> = {
  excellent: "calls.ui.qualityExcellent",
  good: "calls.ui.qualityGood",
  poor: "calls.ui.qualityPoor",
  lost: "calls.ui.qualityLost",
  unknown: "calls.ui.qualityUnknown",
}

/** A video with no decoded frame this long after attaching shows the avatar, never black. */
const NO_FRAME_MS = 1000

const AttachedVideo: Component<{
  track: AttachableTrack
  label: string
  contain?: boolean
  /** Shown over the element while it has no picture (design review S2). */
  fallback?: JSX.Element
}> = (props) => {
  let el: HTMLVideoElement | undefined
  const [frame, setFrame] = createSignal(false)
  const [late, setLate] = createSignal(false)
  createEffect(() => {
    const track = props.track
    if (!el) return
    const video = el
    const read = () => setFrame(video.videoWidth > 0 && video.videoHeight > 0)
    setFrame(false)
    setLate(false)
    track.attach(video)
    read()
    video.addEventListener("loadeddata", read)
    video.addEventListener("resize", read)
    const timer = setTimeout(() => setLate(true), NO_FRAME_MS)
    onCleanup(() => {
      clearTimeout(timer)
      video.removeEventListener("loadeddata", read)
      video.removeEventListener("resize", read)
      track.detach(video)
    })
  })
  return (
    <>
      <video
        ref={el}
        data-testid="call-tile-video"
        data-picture={!frame() && late() ? "none" : "video"}
        autoplay
        playsinline
        muted
        aria-label={props.label}
        class="h-full w-full rounded-md bg-black"
        classList={{ "object-contain": props.contain, "object-cover": !props.contain }}
      />
      <Show when={!frame() && late() && props.fallback}>
        <span class="absolute inset-0 flex items-center justify-center bg-bg">
          {props.fallback}
        </span>
      </Show>
    </>
  )
}

export const CallPanel: Component<CallPanelProps> = (props) => {
  const i18n = useI18n()
  const call = () => (activeCall()?.threadId === props.threadId ? activeCall() : null)
  const view = createRoomView(() => (callRoom()?.room as RoomLike | null | undefined) ?? null)
  const clock = createSecondClock()

  const nameOf = (userId: string) => props.participants.find((p) => p.id === userId)?.name ?? ""
  const tiles = (): CallTile[] => {
    const fromRoom = view.tiles()
    const c = call()
    if (fromRoom.length > 0) {
      // Reconnecting (S7): this device's link is down and nobody's quality is
      // current; the tiles say so instead of the last good reading.
      if (c?.phase !== "reconnecting") return fromRoom
      return fromRoom.map((t): CallTile => ({ ...t, quality: t.isLocal ? "lost" : "unknown" }))
    }
    if (!c) return []
    return [
      {
        identity: c.identity,
        userId: props.currentUserId,
        name: "",
        isLocal: true,
        speaking: false,
        micEnabled: c.micEnabled,
        quality: "unknown",
        camera: null,
        screen: null,
      },
    ]
  }
  const tileName = (tile: CallTile) =>
    tile.isLocal
      ? i18n.t("calls.ui.you")
      : tile.guest
        ? guestTileName(tile.name, (name) => i18n.t("calls.ui.guestTileName", { name }))
        : nameOf(tile.userId) || tile.name
  const avatarOf = (tile: CallTile) => (
    <span
      data-testid="call-tile-avatar"
      class="flex h-10 w-10 items-center justify-center rounded-full text-[14px] font-medium"
      style={{
        "background-color": avatarColors(tile.userId).bg,
        color: avatarColors(tile.userId).text,
      }}
    >
      {(tile.guest
        ? guestTileName(tile.name, (n) => n)
        : nameOf(tile.userId) || tile.name || "?"
      ).charAt(0)}
    </span>
  )

  const group = () =>
    isGroupThread({ type: props.threadType, participants: props.participants }, props.currentUserId)
  const ringable = () => {
    const inCall = new Set(view.tiles().map((t) => t.userId))
    return otherHumans(props.participants, props.currentUserId)
      .filter((p) => !inCall.has(p.id))
      .map((p) => ({ id: p.id, name: p.name }))
  }
  const otherName = () => otherHumans(props.participants, props.currentUserId)[0]?.name ?? ""

  const statusLine = () => {
    const c = call()
    if (!c) return ""
    if (c.phase === "connecting") return i18n.t("calls.ui.connecting")
    if (c.phase === "reconnecting") return i18n.t("calls.ui.reconnecting")
    if (c.status === "ringing" && !group()) return i18n.t("calls.ui.calling", { name: otherName() })
    const elapsed = callElapsedSeconds(c, clock(), callsStore()?.clockOffset() ?? 0)
    return elapsed === null ? "" : formatCallDuration(elapsed)
  }
  const badge = () => {
    const c = call()
    return c ? transcriptionBadge(c) : null
  }
  const shareSupport = () => screenShareSupport()

  const iconButton =
    "flex h-8 w-8 items-center justify-center rounded-full border border-border-subtle text-text-secondary transition-colors hover:bg-surface-hover hover:text-text"

  return (
    <Show when={call()}>
      {(c) => (
        <section
          data-testid="call-panel"
          data-call-phase={c().phase}
          data-call-status={c().status}
          aria-label={i18n.t("calls.ui.panelLabel")}
          class="flex shrink-0 flex-col gap-2 border-b border-border-subtle bg-surface px-4 py-2.5"
        >
          <div class="flex items-center gap-2">
            <span
              data-testid="call-panel-status"
              class="text-[12px] tabular-nums text-text-secondary"
            >
              {statusLine()}
            </span>
            <Show when={badge()}>
              {(b) => (
                <>
                  <Show when={b().kind === "on"}>
                    <span
                      data-testid="call-transcribing-badge"
                      class="rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent"
                    >
                      {i18n.t("calls.ui.transcribing")}
                    </span>
                  </Show>
                  <Show when={b().kind !== "off" && c().emailedAfterCall.length > 0}>
                    {(() => {
                      const notice = () => emailedAfterCallNotice(i18n, c().emailedAfterCall)
                      return (
                        <span
                          data-testid="call-emailed-after-call"
                          title={notice().full}
                          role="note"
                          aria-label={notice().full}
                          class="text-[11px] text-text-secondary"
                        >
                          {notice().text}
                        </span>
                      )
                    })()}
                  </Show>
                  <Show when={b().kind === "other_device"}>
                    <span
                      data-testid="call-transcribing-other-device"
                      class="rounded-full bg-surface-hover px-2 py-0.5 text-[11px] text-text-secondary"
                    >
                      {i18n.t("calls.ui.transcribingOtherDevice")}
                    </span>
                  </Show>
                  <Show when={b().kind === "off"}>
                    <span
                      data-testid="call-transcription-off"
                      class="text-[11px] text-text-tertiary"
                    >
                      {i18n.t("calls.ui.transcriptionOff")}
                    </span>
                  </Show>
                  <Show
                    when={(() => {
                      const v = b()
                      return v.kind === "on" ? v.noteKey : null
                    })()}
                  >
                    {(key) => <span class="text-[11px] text-text-tertiary">{i18n.t(key())}</span>}
                  </Show>
                </>
              )}
            </Show>
            <div
              class="ml-auto flex items-center gap-1.5 text-[11.5px] text-text-secondary"
              title={i18n.t("calls.ui.transcriptionSwitchHelp")}
            >
              {i18n.t("calls.ui.transcriptionSwitch")}
              <span data-testid="call-transcription-switch">
                <Switch
                  checked={c().transcription}
                  disabled={!c().transcription}
                  label={i18n.t("calls.ui.transcriptionSwitch")}
                  onChange={(next) => {
                    if (!next) void callsStore()?.switchTranscriptionOff()
                  }}
                />
              </span>
            </div>
          </div>

          <div data-testid="call-tiles" class="flex flex-wrap gap-2">
            <Index each={tiles()}>
              {(tile) => (
                <div
                  data-testid="call-tile"
                  data-identity={tile().identity}
                  data-speaking={tile().speaking ? "true" : "false"}
                  data-local={tile().isLocal ? "true" : "false"}
                  data-guest={tile().guest ? "true" : "false"}
                  class="relative flex h-24 w-32 items-center justify-center overflow-hidden rounded-md border-2 bg-bg"
                  classList={{
                    "border-success": tile().speaking,
                    "border-transparent": !tile().speaking,
                  }}
                >
                  <Show when={tile().screen ?? tile().camera} fallback={avatarOf(tile())}>
                    {(track) => (
                      <AttachedVideo
                        track={track()}
                        contain={tile().screen !== null}
                        fallback={avatarOf(tile())}
                        label={
                          tile().screen
                            ? i18n.t("calls.ui.screenOf", { name: tileName(tile()) })
                            : tileName(tile())
                        }
                      />
                    )}
                  </Show>
                  <div class="absolute inset-x-1 bottom-1 flex items-center gap-1 rounded bg-bg/80 px-1 text-[10.5px] text-text">
                    <Show when={!tile().micEnabled}>
                      <MicOff size={10} class="shrink-0 text-text-tertiary" />
                    </Show>
                    <span class="min-w-0 flex-1 truncate">{tileName(tile())}</span>
                    <Show when={tile().guest && !tile().isLocal}>
                      <span
                        data-testid="call-tile-guest"
                        class="shrink-0 rounded bg-surface-hover px-1 text-[10px] text-text-secondary"
                      >
                        {i18n.t("calls.ui.guestBadge")}
                      </span>
                    </Show>
                    <span
                      role="img"
                      data-testid="call-tile-quality"
                      data-quality={tile().quality}
                      title={i18n.t(QUALITY_KEY[tile().quality])}
                      aria-label={i18n.t(QUALITY_KEY[tile().quality])}
                    >
                      <Dynamic
                        component={
                          tile().quality === "excellent"
                            ? Signal
                            : tile().quality === "good"
                              ? SignalMedium
                              : SignalLow
                        }
                        size={10}
                        class={
                          tile().quality === "poor" || tile().quality === "lost"
                            ? "text-warning"
                            : "text-text-tertiary"
                        }
                      />
                    </span>
                  </div>
                </div>
              )}
            </Index>
          </div>

          <div class="flex items-center gap-2">
            <button
              type="button"
              data-testid="call-mute"
              aria-pressed={!c().micEnabled}
              aria-label={c().micEnabled ? i18n.t("calls.ui.mute") : i18n.t("calls.ui.unmute")}
              title={c().micEnabled ? i18n.t("calls.ui.mute") : i18n.t("calls.ui.unmute")}
              class={iconButton}
              onClick={() => void callsStore()?.setMicrophoneEnabled(!c().micEnabled)}
            >
              <Show when={c().micEnabled} fallback={<MicOff size={15} />}>
                <Mic size={15} />
              </Show>
            </button>
            <button
              type="button"
              data-testid="call-camera"
              aria-pressed={c().cameraEnabled}
              aria-label={
                c().cameraEnabled ? i18n.t("calls.ui.cameraOff") : i18n.t("calls.ui.cameraOn")
              }
              title={c().cameraEnabled ? i18n.t("calls.ui.cameraOff") : i18n.t("calls.ui.cameraOn")}
              class={iconButton}
              onClick={() => void callsStore()?.setCameraEnabled(!c().cameraEnabled)}
            >
              <Show when={c().cameraEnabled} fallback={<VideoOff size={15} />}>
                <Video size={15} />
              </Show>
            </button>
            <Show when={shareSupport() === "use_web_app"}>
              <Tooltip content={i18n.t("calls.ui.shareFromWebApp")}>
                <button
                  type="button"
                  data-testid="call-screen-share-unavailable"
                  aria-label={i18n.t("calls.ui.shareFromWebApp")}
                  aria-disabled="true"
                  class={`${iconButton} cursor-not-allowed opacity-50`}
                >
                  <MonitorUp size={15} />
                </button>
              </Tooltip>
            </Show>
            <Show when={shareSupport() === "ok"}>
              <button
                type="button"
                data-testid="call-screen-share"
                aria-pressed={c().screenSharing}
                aria-label={
                  c().screenSharing ? i18n.t("calls.ui.stopShare") : i18n.t("calls.ui.shareScreen")
                }
                title={
                  c().screenSharing ? i18n.t("calls.ui.stopShare") : i18n.t("calls.ui.shareScreen")
                }
                class={iconButton}
                classList={{ "bg-accent/10 text-accent": c().screenSharing }}
                onClick={() => void callsStore()?.setScreenShareEnabled(!c().screenSharing)}
              >
                <MonitorUp size={15} />
              </button>
            </Show>
            <Show when={group()}>
              <RingPicker
                testid="call-panel-ring"
                variant="label"
                candidates={ringable()}
                actionLabel={i18n.t("calls.ui.ringSend")}
                onRing={(ids) => callsStore()?.ring(ids)}
              />
            </Show>
            <GuestInvite callId={c().callId} />
            <Show when={props.onExpand}>
              {(expand) => (
                <button
                  type="button"
                  data-testid="call-expand"
                  aria-label={i18n.t("calls.ui.expand")}
                  title={i18n.t("calls.ui.expand")}
                  class="flex h-7 items-center gap-1 rounded-md px-2 text-[12px] text-text-secondary transition-colors hover:bg-surface-hover"
                  onClick={() => expand()()}
                >
                  <Maximize2 size={13} />
                  {i18n.t("calls.ui.expand")}
                </button>
              )}
            </Show>
            <button
              type="button"
              data-testid="call-leave"
              aria-label={i18n.t("calls.ui.leave")}
              title={i18n.t("calls.ui.leave")}
              class="ml-auto flex h-8 items-center gap-1.5 rounded-full bg-danger px-3 text-[12px] font-medium text-white"
              onClick={() => void callsStore()?.leave()}
            >
              <PhoneOff size={14} />
              {i18n.t("calls.ui.leave")}
            </button>
          </div>
        </section>
      )}
    </Show>
  )
}
