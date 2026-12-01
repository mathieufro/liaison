// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE CALL STAGE (S33-S36): the immersive view of the live call, filling the
// conversation's main panel (the conversation list folds away while it shows,
// call-view.ts). Dark in both themes (the dark theme's own palette), so faces
// and shared screens read the same everywhere.
//
// - The stage area: a grid that FILLS the space (gridDims: cells share the
//   box, video cropped to fill them), or a big stage sized to its content
//   (stageTileSize: a camera cropped within 4:3..16:9, a screen at its own
//   aspect, never letterboxed) beside a filmstrip (a pin, the latest share
//   of someone else, or the speaker in Auto with five people or more, or
//   Spotlight). Two people: my camera floats inside the other's tile; from
//   three people on I am an ordinary tile. Alone: my camera and a card to
//   invite someone. The speaking person's tile carries a ring and a glow
//   that follow their voice level, debounced (stepSpeaking); the stage
//   follows a new speaker after STAGE_SWITCH_MS of continuous speech.
// - One bottom row (design review S8): the conversation and the call time
//   (left); mic, camera, share, More (layout, transcription, Ring…, invite a
//   guest), Leave (centre); people, chat, fullscreen, minimise (right).
// - Fullscreen (the Fullscreen API on the stage and its side panel, else the
//   stage fills the window): the bar and the cursor hide after 3 s without
//   the mouse, never while a menu, a panel, the muted hint or keyboard focus
//   is in the bar, and the stage takes the bar's height meanwhile; Esc leaves.
//
// The chat side panel is the conversation itself (ThreadView keeps its
// message list and composer mounted beside the stage), so nothing is
// duplicated and the draft survives toggling it.

import {
  Check,
  Ellipsis,
  Link,
  Maximize,
  MessageSquare,
  Mic,
  MicOff,
  Minimize,
  MonitorUp,
  PanelRightClose,
  PhoneOff,
  PictureInPicture2,
  Pin,
  PinOff,
  SignalLow,
  Users,
  Video,
  VideoOff,
  X,
} from "lucide-solid"
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js"
import { useI18n } from "~/modules/i18n/i18n-context"
import { AvatarImage } from "~/ui/AvatarImage"
import { avatarColors } from "~/ui/avatar-palette"
import { FloatingPanelMount } from "~/ui/FloatingPanel"
import { Switch } from "~/ui/Switch"
import {
  callElapsedSeconds,
  createSecondClock,
  formatCallDuration,
  transcriptionBadge,
} from "./call-status"
import {
  callView,
  closeCallSide,
  noteCallShares,
  setCallFullscreen,
  setCallLayout,
  setCallMinimised,
  setCallPinned,
  setCallSelfCorner,
  setCallTilesHidden,
  toggleCallSide,
} from "./call-view"
import { emailedAfterCallNotice } from "./emailed-notice"
import { GuestInvite } from "./GuestInvite"
import { mutedMicMeter } from "./mic-check"
import { RingPicker } from "./RingPicker"
import {
  type AttachableTrack,
  type CallTile,
  createRoomView,
  guestTileName,
  type ParticipantLike,
  type RoomLike,
} from "./room-view"
import { screenShareSupport } from "./screen-share-support"
import {
  chooseLayout,
  FILM_TILE_MIN_H,
  filmstripSlots,
  filmstripWidth,
  gridDims,
  itemOfKey,
  type LayoutPreference,
  type MutedTalkState,
  nearestCorner,
  type Rect,
  type SpeakingState,
  type StageItem,
  type StageSpeakerState,
  selfViewRect,
  smoothLevel,
  stageTileSize,
  stepMutedTalk,
  stepSpeaking,
  stepStageSpeaker,
} from "./stage-layout"
import {
  EMPTY_STAGE_SWAP,
  layerOf,
  STAGE_FADE_MS,
  STAGE_HOLD_MAX_MS,
  type StageLayer,
  type StageSwapEvent,
  type StageSwapState,
  stageLayers,
  stageSwapReducer,
} from "./stage-swap"
import { activeCall, callRoom, callsStore } from "./store"
import { isGroupThread, otherHumans } from "./thread-calls"
import { rememberFrame, stillFor } from "./video-snapshot"

interface CallStageProps {
  threadId: string
  title: string
  threadType?: string
  participants: Array<{
    id: string
    name: string
    avatarUrl: string | null
    participantType?: "user" | "agent"
  }>
  currentUserId: string
}

/** How often voice levels are read for the glow and the debounce. */
const LEVEL_TICK_MS = 100
/** A level above this counts as speaking, beside LiveKit's own isSpeaking. */
const SPEAKING_LEVEL = 0.04
/** Fullscreen: controls hide after this long without the mouse or a key. */
const CONTROLS_IDLE_MS = 3000
/** The "You are muted" hint shows this long. */
const MUTED_HINT_MS = 4000
/** A video with no decoded frame this long after attaching shows the avatar, never black. */
const NO_FRAME_MS = 1000
const GAP = 8
/** The filmstrip under a stage on a narrow panel: tile height. */
const FILM_ROW_H = 112

const LAYOUTS: Array<{ id: LayoutPreference; key: string }> = [
  { id: "auto", key: "calls.ui.layoutAuto" },
  { id: "tiled", key: "calls.ui.layoutTiled" },
  { id: "spotlight", key: "calls.ui.layoutSpotlight" },
]

/** What a video element reports: its picture's aspect once a frame is decoded. */
interface VideoState {
  frame: boolean
  aspect: number | null
}

/**
 * Calls `done` once the element has put its first frame on screen:
 * requestVideoFrameCallback where the browser has it (a frame handed to the
 * compositor), else the first "playing" or "loadeddata" with a decoded size.
 */
function watchFirstFrame(video: HTMLVideoElement, done: () => void): () => void {
  let fired = false
  const fire = () => {
    if (fired) return
    fired = true
    done()
  }
  if (typeof video.requestVideoFrameCallback === "function") {
    const handle = video.requestVideoFrameCallback(() => fire())
    return () => video.cancelVideoFrameCallback?.(handle)
  }
  const onData = () => {
    if (video.videoWidth > 0 && video.videoHeight > 0) fire()
  }
  video.addEventListener("loadeddata", onData)
  video.addEventListener("playing", onData)
  return () => {
    video.removeEventListener("loadeddata", onData)
    video.removeEventListener("playing", onData)
  }
}

const AttachedVideo: Component<{
  track: AttachableTrack
  label: string
  mirror?: boolean
  cover?: boolean
  onState?: (s: VideoState) => void
  /** The first frame of this track is on screen in this element (stage hand-over). */
  onFirstFrame?: () => void
}> = (props) => {
  let el: HTMLVideoElement | undefined
  const [still, setStill] = createSignal<string | null>(null)
  const fitClasses = () => ({
    "object-cover": props.cover,
    "object-contain": !props.cover,
    "-scale-x-100": props.mirror,
  })
  const report = () => {
    if (!el) return
    const w = el.videoWidth
    const h = el.videoHeight
    props.onState?.({ frame: w > 0 && h > 0, aspect: w > 0 && h > 0 ? w / h : null })
  }
  createEffect(() => {
    const track = props.track
    if (!el) return
    const video = el
    // The track's last picture under this element until its own first frame.
    setStill(stillFor(track, video))
    track.attach(video)
    report()
    video.addEventListener("loadeddata", report)
    video.addEventListener("resize", report)
    video.addEventListener("playing", report)
    const stopFirstFrame = watchFirstFrame(video, () => {
      setStill(null)
      props.onFirstFrame?.()
    })
    onCleanup(() => {
      stopFirstFrame()
      rememberFrame(track, video)
      video.removeEventListener("loadeddata", report)
      video.removeEventListener("resize", report)
      video.removeEventListener("playing", report)
      track.detach(video)
      props.onState?.({ frame: false, aspect: null })
    })
  })
  return (
    <>
      <Show when={still()}>
        {(url) => (
          <img
            data-testid="call-stage-still"
            src={url()}
            alt=""
            aria-hidden="true"
            class="absolute inset-0 h-full w-full"
            classList={fitClasses()}
          />
        )}
      </Show>
      <video
        ref={el}
        data-testid="call-stage-video"
        autoplay
        playsinline
        muted
        aria-label={props.label}
        class="absolute inset-0 h-full w-full"
        classList={fitClasses()}
      />
    </>
  )
}

/** The three-bar voice meter on a speaking person's name chip. */
const LevelBars: Component<{ level: number }> = (props) => (
  <span data-testid="call-stage-level" aria-hidden="true" class="flex h-3 items-end gap-[2px]">
    <For each={[0.55, 1, 0.75]}>
      {(weight) => (
        <span
          class="call-level-bar w-[3px] rounded-full bg-[var(--stage-speaking)]"
          style={{ height: `${Math.round(25 + 75 * Math.min(1, props.level * 2.2 * weight))}%` }}
        />
      )}
    </For>
  </span>
)

export const CallStage: Component<CallStageProps> = (props) => {
  const i18n = useI18n()
  const call = () => (activeCall()?.threadId === props.threadId ? activeCall() : null)
  const roomOf = () => (callRoom()?.room as RoomLike | null | undefined) ?? null
  const view = createRoomView(roomOf)
  const clock = createSecondClock()
  // The shell layer notes shares too; noting here keeps the stage right on its own.
  createEffect(() => noteCallShares(view.tiles()))

  // ── Names ────────────────────────────────────────────────────────────────
  const member = (userId: string) => props.participants.find((p) => p.id === userId)
  const tiles = (): CallTile[] => view.tiles()
  const tileOf = (identity: string) => tiles().find((t) => t.identity === identity)
  const nameOf = (tile: CallTile) =>
    tile.isLocal
      ? i18n.t("calls.ui.you")
      : tile.guest
        ? guestTileName(tile.name, (name) => i18n.t("calls.ui.guestTileName", { name }))
        : member(tile.userId)?.name || tile.name || "?"
  const initialOf = (tile: CallTile) =>
    (tile.guest
      ? guestTileName(tile.name, (n) => n)
      : member(tile.userId)?.name || tile.name || "?"
    ).charAt(0)

  // ── Voice levels and the speaking highlight ─────────────────────────────
  const [levels, setLevels] = createSignal<Record<string, number>>({})
  const [speaking, setSpeaking] = createSignal<SpeakingState>({})
  const [stageSpeaker, setStageSpeaker] = createSignal<StageSpeakerState>({ current: null })
  createEffect(() => {
    const room = roomOf()
    if (!room) return
    let smoothed: Record<string, number> = {}
    let speakState: SpeakingState = {}
    let stage: StageSpeakerState = { current: null }
    const timer = setInterval(() => {
      const now = Date.now()
      const people: ParticipantLike[] = [room.localParticipant, ...room.remoteParticipants.values()]
      const nextLevels: Record<string, number> = {}
      const raw: Record<string, boolean> = {}
      for (const p of people) {
        const level = p.isMicrophoneEnabled ? (p.audioLevel ?? 0) : 0
        nextLevels[p.identity] = smoothLevel(smoothed[p.identity] ?? 0, level)
        raw[p.identity] = p.isMicrophoneEnabled && (p.isSpeaking || level > SPEAKING_LEVEL)
      }
      smoothed = nextLevels
      speakState = stepSpeaking(speakState, raw, now)
      const remotes = [...room.remoteParticipants.values()]
        .map((p) => p.identity)
        .sort((a, b) => (nextLevels[b] ?? 0) - (nextLevels[a] ?? 0))
      stage = stepStageSpeaker(stage, speakState, remotes, now)
      setLevels(nextLevels)
      setSpeaking(speakState)
      if (stage.current !== stageSpeaker().current) setStageSpeaker(stage)
    }, LEVEL_TICK_MS)
    onCleanup(() => clearInterval(timer))
  })
  const isSpeaking = (identity: string) => speaking()[identity]?.shown === true
  const levelOf = (identity: string) => (isSpeaking(identity) ? (levels()[identity] ?? 0) : 0)

  // ── "You are muted" (S33 polish): local level read off a clone of the muted mic ──
  const [mutedHint, setMutedHint] = createSignal(false)
  createEffect(() => {
    const c = call()
    if (!c || c.micEnabled) {
      setMutedHint(false)
      return
    }
    const source = callRoom()?.micTrack()
    if (!source || typeof source.clone !== "function") return
    const meter = mutedMicMeter(source)
    if (!meter) return
    let talk: MutedTalkState = { talkingSince: null, hint: false }
    let hideAt = 0
    const timer = setInterval(() => {
      const now = Date.now()
      const before = talk.hint
      talk = stepMutedTalk(talk, meter.rms(), now)
      if (talk.hint && !before) {
        hideAt = now + MUTED_HINT_MS
        setMutedHint(true)
      }
      if (talk.hint && now > hideAt && talk.talkingSince === null) {
        talk = { talkingSince: null, hint: false }
        setMutedHint(false)
      }
    }, 150)
    onCleanup(() => {
      clearInterval(timer)
      meter.stop()
    })
  })

  // ── Layout ───────────────────────────────────────────────────────────────
  const layout = createMemo(() =>
    chooseLayout({
      participants: tiles().map((t) => ({
        identity: t.identity,
        isLocal: t.isLocal,
        sharing: t.screen !== null,
      })),
      shareOrder: callView.shareOrder,
      pinned: callView.pinned,
      preference: callView.layout,
      stageSpeaker: stageSpeaker().current,
    }),
  )

  /** A box an element takes, kept current by a ResizeObserver. */
  const measured = (): [() => { w: number; h: number }, (el: HTMLElement) => void] => {
    const [size, setSize] = createSignal({ w: 0, h: 0 })
    let ro: ResizeObserver | undefined
    onCleanup(() => ro?.disconnect())
    const ref = (el: HTMLElement) => {
      ro?.disconnect()
      const read = () => setSize({ w: el.clientWidth, h: el.clientHeight })
      if (typeof ResizeObserver !== "undefined") {
        ro = new ResizeObserver(read)
        ro.observe(el)
      }
      queueMicrotask(read)
    }
    return [size, ref]
  }
  const [box, areaRef] = measured()
  const [mainBox, mainRef] = measured()

  // ── The stage hand-over (stage-swap.ts): the outgoing picture stays until
  // the incoming one has a frame on screen, then fades out above it. ──
  const [swap, setSwap] = createSignal<StageSwapState>(EMPTY_STAGE_SWAP)
  const dispatchSwap = (e: StageSwapEvent) => setSwap((s) => stageSwapReducer(s, e))
  createEffect(
    on(
      () => (layout().mode === "stage" ? (layout().stage?.key ?? null) : null),
      (key) => dispatchSwap({ type: "target", key }),
    ),
  )
  createEffect(
    on(
      () => swap().incoming,
      (key) => {
        if (key === null) return
        const timer = setTimeout(() => dispatchSwap({ type: "expire", key }), STAGE_HOLD_MAX_MS)
        onCleanup(() => clearTimeout(timer))
      },
    ),
  )
  createEffect(
    on(
      () => swap().leaving,
      (key) => {
        if (key === null) return
        const timer = setTimeout(() => dispatchSwap({ type: "faded", key }), STAGE_FADE_MS)
        onCleanup(() => clearTimeout(timer))
      },
    ),
  )

  const alone = () => tiles().filter((t) => !t.isLocal).length === 0
  const grid = createMemo(() => gridDims(layout().grid.length, box().w, box().h, { gap: GAP }))
  /** Each grid tile's place: rows top to bottom, the last row centred, the grid centred. */
  const gridRects = createMemo((): Rect[] => {
    const g = grid()
    const n = layout().grid.length
    if (g.cols === 0) return []
    const usedH = g.rows * g.tileH + (g.rows - 1) * GAP
    const top = Math.max(0, (box().h - usedH) / 2)
    const rects: Rect[] = []
    for (let i = 0; i < n; i++) {
      const row = Math.floor(i / g.cols)
      const inRow = row === g.rows - 1 ? n - row * g.cols : g.cols
      const rowW = inRow * g.tileW + (inRow - 1) * GAP
      const left = Math.max(0, (box().w - rowW) / 2)
      rects.push({
        x: Math.round(left + (i % g.cols) * (g.tileW + GAP)),
        y: Math.round(top + row * (g.tileH + GAP)),
        w: g.tileW,
        h: g.tileH,
      })
    }
    return rects
  })

  /** The filmstrip goes beside the stage on a wide panel, under it on a narrow one. */
  const filmBeside = () => box().w >= 760
  const filmW = () => filmstripWidth(box().w)
  const filmTileLength = () =>
    filmBeside()
      ? Math.max(FILM_TILE_MIN_H, Math.round((filmW() * 9) / 16))
      : Math.round((FILM_ROW_H * 16) / 9)
  /**
   * The filmstrip folds to one "+N" pill when asked (Hide tiles), and on its
   * own when a side panel opens beside a share: the shared screen keeps its
   * size before the people do (design review B4).
   */
  const filmFolded = () =>
    layout().filmstrip.length > 0 &&
    (callView.tilesHidden || (callView.side !== null && layout().stage?.kind === "screen"))
  const filmSlots = createMemo(() => {
    const count = layout().filmstrip.length
    const length = filmBeside() ? box().h : box().w
    // Not measured yet (first paint, no layout engine): everyone, no "+N".
    if (length <= 0) return { shown: count, overflow: 0 }
    return filmstripSlots(count, length, filmTileLength(), GAP)
  })

  // ── Fullscreen and the auto-hiding controls ──────────────────────────────
  let root: HTMLElement | undefined
  const target = (): HTMLElement | null =>
    (root?.closest("[data-call-immersive]") as HTMLElement | null) ?? root ?? null
  const fullscreen = () => callView.fullscreen !== "off"
  const toggleFullscreen = async () => {
    if (fullscreen()) {
      if (callView.fullscreen === "native" && document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {})
      }
      setCallFullscreen("off")
      return
    }
    const el = target()
    if (el && document.fullscreenEnabled && typeof el.requestFullscreen === "function") {
      try {
        await el.requestFullscreen({ navigationUI: "hide" })
        setCallFullscreen("native")
        return
      } catch {
        // Refused (a webview without element fullscreen): fill the window instead.
      }
    }
    setCallFullscreen("pseudo")
  }
  onMount(() => {
    const onChange = () => {
      if (!document.fullscreenElement && callView.fullscreen === "native") setCallFullscreen("off")
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      // A browser leaves native fullscreen on Esc before the page sees the key;
      // where it does not (a webview, a headless run), leave it here.
      if (callView.fullscreen === "native" && document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {})
      }
      if (callView.fullscreen !== "off") setCallFullscreen("off")
    }
    document.addEventListener("fullscreenchange", onChange)
    window.addEventListener("keydown", onKey)
    onCleanup(() => {
      document.removeEventListener("fullscreenchange", onChange)
      window.removeEventListener("keydown", onKey)
    })
  })
  onCleanup(() => {
    if (callView.fullscreen === "native" && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
    }
    if (callView.fullscreen !== "off") setCallFullscreen("off")
  })

  const [idle, setIdle] = createSignal(false)
  const [moreOpen, setMoreOpen] = createSignal(false)
  const [overControls, setOverControls] = createSignal(false)
  // Keyboard focus inside the bar (not a mouse click's focus) keeps it up.
  const [barKeyFocus, setBarKeyFocus] = createSignal(false)
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const wake = () => {
    setIdle(false)
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => setIdle(true), CONTROLS_IDLE_MS)
  }
  onMount(() => {
    wake()
    window.addEventListener("keydown", wake)
    onCleanup(() => {
      clearTimeout(idleTimer)
      window.removeEventListener("keydown", wake)
    })
  })
  const readBarFocus = () => {
    const a = document.activeElement
    setBarKeyFocus(
      Boolean(
        a && root?.contains(a) && a.closest("[data-call-bar]") && a.matches(":focus-visible"),
      ),
    )
  }
  const controlsHidden = () =>
    fullscreen() &&
    idle() &&
    !moreOpen() &&
    !overControls() &&
    !mutedHint() &&
    callView.side === null &&
    !barKeyFocus()

  // ── Status ───────────────────────────────────────────────────────────────
  const group = () =>
    isGroupThread({ type: props.threadType, participants: props.participants }, props.currentUserId)
  const otherName = () => otherHumans(props.participants, props.currentUserId)[0]?.name ?? ""
  const statusLine = () => {
    const c = call()
    if (!c) return ""
    if (c.phase === "connecting") return i18n.t("calls.ui.connecting")
    if (c.status === "ringing" && !group()) return i18n.t("calls.ui.calling", { name: otherName() })
    const elapsed = callElapsedSeconds(c, clock(), callsStore()?.clockOffset() ?? 0)
    return elapsed === null ? "" : formatCallDuration(elapsed)
  }
  const badge = () => {
    const c = call()
    return c ? transcriptionBadge(c) : null
  }
  const ringable = () => {
    const inCall = new Set(tiles().map((t) => t.userId))
    return otherHumans(props.participants, props.currentUserId)
      .filter((p) => !inCall.has(p.id))
      .map((p) => ({ id: p.id, name: p.name }))
  }
  const localSharing = () => tiles().some((t) => t.isLocal && t.screen !== null)

  // ── Tiles ────────────────────────────────────────────────────────────────
  type TileSize = "grid" | "stage" | "film" | "self"
  const Tile: Component<{
    item: StageItem
    size: TileSize
    style?: JSX.CSSProperties
    /** The stage: the box the tile is sized into (stageTileSize). */
    fit?: { w: number; h: number }
    /** The stage hand-over layer this tile is on (stage-swap.ts). */
    layer?: StageLayer
    /** The tile has a picture to show: a presented frame, its avatar, or the no-frame fallback. */
    onReady?: () => void
  }> = (tp) => {
    const tile = () => tileOf(tp.item.identity)
    const isScreen = () => tp.item.kind === "screen"
    const track = () => {
      const t = tile()
      if (!t) return null
      return isScreen() ? t.screen : t.camera
    }
    const [video, setVideo] = createSignal<VideoState>({ frame: false, aspect: null })
    // No decoded frame a second after attaching: the avatar, never a black tile (S2).
    const [late, setLate] = createSignal(false)
    const [presented, setPresented] = createSignal(false)
    createEffect(
      on(track, (t) => {
        setLate(false)
        setPresented(false)
        if (!t) return
        const timer = setTimeout(() => setLate(true), NO_FRAME_MS)
        onCleanup(() => clearTimeout(timer))
      }),
    )
    const noPicture = () => !track() || (!video().frame && (late() || isScreen()))
    // Ready for the stage hand-over: no video to wait for, its first frame is
    // on screen, or it gave up waiting and shows the avatar.
    const ready = () => !track() || presented() || late()
    createEffect(() => {
      if (ready()) tp.onReady?.()
    })
    const pinned = () => callView.pinned === tp.item.key
    const level = () => (isScreen() ? 0 : levelOf(tp.item.identity))
    const speakingNow = () => !isScreen() && isSpeaking(tp.item.identity)
    const label = () => {
      const t = tile()
      if (!t) return ""
      if (!isScreen()) return nameOf(t)
      if (t.isLocal) return i18n.t("calls.ui.yourScreen")
      return tp.size === "stage"
        ? i18n.t("calls.ui.presentingBy", { name: nameOf(t) })
        : i18n.t("calls.ui.screenOf", { name: nameOf(t) })
    }
    const fitted = () => {
      const f = tp.fit
      if (!f) return null
      return stageTileSize(f.w, f.h, {
        kind: isScreen() ? "screen" : track() ? "person" : "avatar",
        aspect: video().aspect,
      })
    }
    const tileH = () => fitted()?.h ?? Number.parseFloat(String(tp.style?.height ?? "0"))
    const avatarPx = () => {
      if (tp.size === "film") return 48
      if (tp.size === "self") return 40
      const h = tileH()
      return Math.round(Math.max(56, Math.min(tp.size === "stage" ? 128 : 104, h * 0.3 || 88)))
    }
    // A screen keeps all of its pixels where it is read (stage, grid); a
    // camera, and every filmstrip thumbnail, fills its tile (N6).
    const cover = () => !isScreen() || tp.size === "film" || tp.size === "self"
    const chipText = () =>
      tp.size === "stage" || tp.size === "grid" ? "text-[14px]" : "text-[12px]"
    const pinLabel = () =>
      pinned() ? i18n.t("calls.ui.unpin") : i18n.t("calls.ui.pin", { name: label() })
    return (
      <Show when={tile()}>
        {(t) => (
          // biome-ignore lint/a11y/noStaticElementInteractions: a click on a filmstrip tile is a shortcut; its Pin button is the keyboard path
          // biome-ignore lint/a11y/useKeyWithClickEvents: as above, the Pin button carries the keyboard action
          <div
            data-testid={
              tp.layer && tp.layer !== "shown"
                ? `call-stage-tile-${tp.size}-${tp.layer}`
                : `call-stage-tile-${tp.size}`
            }
            data-identity={tp.item.identity}
            data-kind={tp.item.kind}
            data-speaking={speakingNow() ? "true" : "false"}
            data-pinned={pinned() ? "true" : "false"}
            data-picture={noPicture() ? "none" : "video"}
            class="call-tile group relative shrink-0 overflow-hidden rounded-xl bg-[var(--stage-tile)]"
            classList={{ "cursor-pointer": tp.size === "film" }}
            style={{
              ...tp.style,
              ...(fitted() ? { width: `${fitted()?.w}px`, height: `${fitted()?.h}px` } : {}),
              "--lvl": String(level()),
            }}
            onClick={() => {
              if (tp.size === "film") setCallPinned(tp.item.key)
            }}
          >
            <Show when={track()}>
              {(v) => (
                <AttachedVideo
                  track={v()}
                  label={label()}
                  mirror={t().isLocal && !isScreen()}
                  cover={cover()}
                  onState={setVideo}
                  onFirstFrame={() => setPresented(true)}
                />
              )}
            </Show>
            <Show when={noPicture()}>
              <Show
                when={!isScreen()}
                fallback={
                  <div
                    data-testid="call-stage-screen-loading"
                    class="absolute inset-0 flex items-center justify-center bg-[var(--stage-tile)] px-4 text-center text-[13px] text-[var(--stage-text-dim)]"
                  >
                    {i18n.t("calls.ui.loadingScreen", {
                      name: t().isLocal ? i18n.t("calls.ui.you") : nameOf(t()),
                    })}
                  </div>
                }
              >
                <div class="absolute inset-0 flex items-center justify-center bg-[var(--stage-tile)]">
                  <span
                    class="call-avatar-ring absolute rounded-full"
                    classList={{ "opacity-0": !speakingNow() }}
                    style={{
                      width: `${avatarPx() + 14}px`,
                      height: `${avatarPx() + 14}px`,
                      "--ring-scale": String(1 + 0.18 * level()),
                    }}
                  />
                  <AvatarImage
                    url={member(t().userId)?.avatarUrl}
                    testId="call-stage-avatar"
                    class="relative rounded-full object-cover"
                    style={{ width: `${avatarPx()}px`, height: `${avatarPx()}px` }}
                    fallback={
                      <span
                        data-testid="call-stage-avatar"
                        class="relative flex items-center justify-center rounded-full font-medium"
                        style={{
                          width: `${avatarPx()}px`,
                          height: `${avatarPx()}px`,
                          "font-size": `${Math.round(avatarPx() * 0.4)}px`,
                          "background-color": avatarColors(t().userId).bg,
                          color: avatarColors(t().userId).text,
                        }}
                      >
                        {initialOf(t())}
                      </span>
                    }
                  />
                </div>
              </Show>
            </Show>
            <div
              data-testid={tp.size === "stage" && isScreen() ? "call-stage-presenter" : undefined}
              class={`pointer-events-none absolute bottom-2 left-2 flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-md bg-black/55 px-2 py-1 leading-none text-white ${chipText()}`}
            >
              <Show when={!isScreen() && !t().micEnabled}>
                <MicOff
                  size={tp.size === "film" || tp.size === "self" ? 12 : 14}
                  class="shrink-0 text-white/85"
                  data-testid="call-stage-muted"
                  aria-label={i18n.t("calls.ui.muted")}
                />
              </Show>
              <Show when={isScreen()}>
                <MonitorUp size={13} class="shrink-0 text-white/85" />
              </Show>
              <span class="min-w-0 truncate" classList={{ "sr-only": tp.size === "self" }}>
                {label()}
              </span>
              <Show when={speakingNow()}>
                <LevelBars level={level()} />
              </Show>
              <Show when={t().quality === "poor" || t().quality === "lost"}>
                <SignalLow
                  size={12}
                  class="shrink-0 text-[var(--color-warning)]"
                  data-testid="call-stage-weak"
                  aria-label={i18n.t("calls.ui.weakConnection")}
                />
              </Show>
            </div>
            <Show when={tp.size !== "self" && !(tp.size === "grid" && layout().grid.length < 2)}>
              <button
                type="button"
                data-testid="call-stage-pin"
                aria-pressed={pinned()}
                aria-label={pinLabel()}
                title={pinLabel()}
                class="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-md bg-black/55 text-white opacity-0 transition-opacity focus:outline-none focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[var(--stage-focus)] group-hover:opacity-100"
                classList={{ "opacity-100": pinned() }}
                onClick={(e) => {
                  e.stopPropagation()
                  setCallPinned(pinned() ? null : tp.item.key)
                }}
              >
                <Show when={pinned()} fallback={<Pin size={15} />}>
                  <PinOff size={15} />
                </Show>
              </button>
            </Show>
          </div>
        )}
      </Show>
    )
  }

  // ── The two-person self-view: inside the other's tile, dragged to a corner ──
  const [drag, setDrag] = createSignal<{ dx: number; dy: number } | null>(null)
  const selfRect = createMemo((): Rect | null => {
    const host = gridRects()[0]
    if (!layout().selfView || !host) return null
    return selfViewRect(host, box().w, callView.selfCorner)
  })
  const startSelfDrag = (e: PointerEvent) => {
    const el = e.currentTarget as HTMLElement
    const host = gridRects()[0]
    const r = selfRect()
    if (!host || !r) return
    el.setPointerCapture?.(e.pointerId)
    const x0 = e.clientX
    const y0 = e.clientY
    const move = (m: PointerEvent) => setDrag({ dx: m.clientX - x0, dy: m.clientY - y0 })
    const up = (u: PointerEvent) => {
      el.removeEventListener("pointermove", move)
      el.removeEventListener("pointerup", up)
      el.removeEventListener("pointercancel", up)
      const cx = r.x + r.w / 2 + (u.clientX - x0)
      const cy = r.y + r.h / 2 + (u.clientY - y0)
      setDrag(null)
      setCallSelfCorner(nearestCorner(cx, cy, host))
    }
    el.addEventListener("pointermove", move)
    el.addEventListener("pointerup", up)
    el.addEventListener("pointercancel", up)
  }

  // ── Alone: my camera and a card to bring people in (design review S6) ───
  const aloneTile = () => {
    const w = Math.max(0, Math.min(760, box().w * 0.62, ((box().h - 170) * 16) / 9))
    return { w: Math.floor(w), h: Math.floor((w * 9) / 16) }
  }
  const [copied, setCopied] = createSignal(false)
  const copyLink = async () => {
    const url = `${window.location.origin}/threads/${props.threadId}`
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard refused (insecure origin, denied): nothing to confirm.
    }
  }

  // ── Controls ─────────────────────────────────────────────────────────────
  const ring =
    "focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--stage-focus)]"
  const ctl = `flex h-11 w-11 items-center justify-center rounded-full bg-[var(--stage-control)] text-[var(--stage-text)] transition-colors hover:bg-[var(--stage-control-hover)] ${ring}`
  const sideBtn = `flex h-10 w-10 items-center justify-center rounded-full text-[var(--stage-text-dim)] transition-colors hover:bg-[var(--stage-control)] hover:text-[var(--stage-text)] ${ring}`
  const shareSupport = () => screenShareSupport()
  /** A mouse click leaves no focus ring behind (N4); the keyboard keeps it. */
  const clickOnly = (e: MouseEvent) => {
    if (e.detail > 0) (e.currentTarget as HTMLElement).blur()
  }

  let moreBox: HTMLDivElement | undefined
  createEffect(
    on(moreOpen, (open) => {
      if (!open) return
      const close = (e: Event) => {
        if (e instanceof KeyboardEvent && e.key !== "Escape") return
        if (e instanceof PointerEvent && moreBox?.contains(e.target as Node)) return
        // A Ring… or invite panel opened from the menu lives in a portal.
        if (e instanceof PointerEvent && (e.target as Element)?.closest?.(".popup-menu")) return
        setMoreOpen(false)
      }
      document.addEventListener("pointerdown", close, true)
      document.addEventListener("keydown", close)
      onCleanup(() => {
        document.removeEventListener("pointerdown", close, true)
        document.removeEventListener("keydown", close)
      })
    }),
  )

  const peopleCount = () => tiles().length
  const filmItems = () => layout().filmstrip.slice(0, filmSlots().shown)

  return (
    <Show when={call()}>
      {(c) => (
        <FloatingPanelMount.Provider
          value={() => (fullscreen() ? (target() ?? undefined) : undefined)}
        >
          <div class="call-stage flex min-h-0 min-w-0 flex-1">
            <section
              ref={(el) => {
                root = el
              }}
              data-testid="call-stage"
              data-call-phase={c().phase}
              data-layout={layout().mode}
              data-stage-reason={layout().reason ?? ""}
              data-fullscreen={callView.fullscreen}
              data-controls={controlsHidden() ? "hidden" : "shown"}
              aria-label={i18n.t("calls.ui.stageLabel", { name: props.title })}
              class="relative flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--stage-bg)] text-[var(--stage-text)]"
              classList={{ "cursor-none": controlsHidden() }}
              onPointerMove={wake}
              onPointerDown={wake}
              onFocusIn={wake}
            >
              {/* The stage area */}
              {/* With the bar hidden the stage keeps a bottom margin like its top one. */}
              <div
                class="relative flex min-h-0 flex-1 flex-col px-4 pt-4"
                classList={{ "pb-4": controlsHidden() }}
              >
                <Show when={localSharing()}>
                  <div
                    data-testid="call-stage-presenting-bar"
                    class="mx-auto mb-3 flex items-center gap-3 rounded-full bg-[var(--stage-control)] py-1.5 pl-4 pr-1.5 text-[13px]"
                  >
                    <MonitorUp size={15} class="text-[var(--stage-speaking)]" />
                    {i18n.t("calls.ui.youArePresenting")}
                    <button
                      type="button"
                      data-testid="call-stage-stop-presenting"
                      class={`call-stage-pill bg-[var(--stage-text)] text-[var(--stage-bg)] hover:opacity-90 ${ring}`}
                      onClick={() => void callsStore()?.setScreenShareEnabled(false)}
                    >
                      {i18n.t("calls.ui.stopPresenting")}
                    </button>
                  </div>
                </Show>
                <div ref={areaRef} data-testid="call-stage-area" class="relative min-h-0 flex-1">
                  <Show when={alone() && c().phase !== "connecting"}>
                    <div class="absolute inset-0 flex flex-col items-center justify-center gap-6">
                      <Show when={layout().grid[0]?.key} keyed>
                        {(key) => (
                          <Tile
                            item={itemOfKey(key)}
                            size="grid"
                            style={{ width: `${aloneTile().w}px`, height: `${aloneTile().h}px` }}
                          />
                        )}
                      </Show>
                      <div
                        data-testid="call-stage-alone"
                        class="flex max-w-[460px] flex-col items-center gap-2 text-center"
                      >
                        <p class="text-[17px] font-medium text-[var(--stage-text)]">
                          {c().status === "ringing" && !group()
                            ? i18n.t("calls.ui.calling", { name: otherName() })
                            : i18n.t("calls.ui.aloneTitle")}
                        </p>
                        <p class="text-[13px] text-[var(--stage-text-dim)]">
                          {i18n.t("calls.ui.waitingForOthers")}
                        </p>
                        <div class="call-stage-alone-actions mt-2 flex flex-wrap items-center justify-center gap-2">
                          <GuestInvite callId={c().callId} />
                          <Show when={group() && ringable().length > 0}>
                            <RingPicker
                              testid="call-stage-alone-ring"
                              variant="label"
                              candidates={ringable()}
                              actionLabel={i18n.t("calls.ui.ringSend")}
                              onRing={(ids) => callsStore()?.ring(ids)}
                            />
                          </Show>
                          <button
                            type="button"
                            data-testid="call-stage-copy-link"
                            class={`call-stage-pill gap-1.5 bg-[var(--stage-control)] text-[var(--stage-text)] hover:bg-[var(--stage-control-hover)] ${ring}`}
                            onClick={() => void copyLink()}
                          >
                            <Show when={copied()} fallback={<Link size={14} />}>
                              <Check size={14} class="text-[var(--stage-speaking)]" />
                            </Show>
                            {copied() ? i18n.t("calls.ui.linkCopied") : i18n.t("calls.ui.copyLink")}
                          </button>
                        </div>
                      </div>
                    </div>
                  </Show>
                  <Show when={layout().mode === "grid" && !(alone() && c().phase !== "connecting")}>
                    <div
                      data-testid="call-stage-grid"
                      data-cols={grid().cols}
                      data-rows={grid().rows}
                      class="absolute inset-0"
                    >
                      <For each={layout().grid.map((i) => i.key)}>
                        {(key, index) => (
                          <Tile
                            item={itemOfKey(key)}
                            size="grid"
                            style={{
                              position: "absolute",
                              left: `${gridRects()[index()]?.x ?? 0}px`,
                              top: `${gridRects()[index()]?.y ?? 0}px`,
                              width: `${gridRects()[index()]?.w ?? 0}px`,
                              height: `${gridRects()[index()]?.h ?? 0}px`,
                            }}
                          />
                        )}
                      </For>
                    </div>
                    <Show when={layout().selfView?.key} keyed>
                      {(key) => (
                        <div
                          data-testid="call-stage-self-view"
                          title={i18n.t("calls.ui.selfViewMove")}
                          class="call-self-view absolute z-10 cursor-grab touch-none rounded-xl shadow-[0_8px_24px_rgba(0,0,0,0.5)] active:cursor-grabbing"
                          classList={{ "call-self-view-dragging": drag() !== null }}
                          style={{
                            left: `${selfRect()?.x ?? 0}px`,
                            top: `${selfRect()?.y ?? 0}px`,
                            width: `${selfRect()?.w ?? 0}px`,
                            height: `${selfRect()?.h ?? 0}px`,
                            transform: drag()
                              ? `translate(${drag()?.dx}px, ${drag()?.dy}px)`
                              : undefined,
                          }}
                          onPointerDown={startSelfDrag}
                        >
                          <Tile
                            item={itemOfKey(key)}
                            size="self"
                            style={{ width: "100%", height: "100%" }}
                          />
                        </div>
                      )}
                    </Show>
                  </Show>
                  <Show when={layout().mode === "stage"}>
                    <div
                      class="absolute inset-0 flex"
                      classList={{ "flex-row": filmBeside(), "flex-col": !filmBeside() }}
                      style={{ gap: `${GAP * 1.5}px` }}
                    >
                      <div
                        ref={mainRef}
                        data-testid="call-stage-main"
                        class="relative flex min-h-0 min-w-0 flex-1 items-center justify-center"
                      >
                        <For each={stageLayers(swap()).map((l) => l.key)}>
                          {(key) => {
                            const layer = () => layerOf(swap(), key) ?? "shown"
                            return (
                              <div
                                data-testid="call-stage-layer"
                                data-layer={layer()}
                                aria-hidden={layer() === "shown" ? undefined : "true"}
                                class="absolute inset-0 flex items-center justify-center transition-opacity ease-out motion-reduce:transition-none"
                                classList={{ "pointer-events-none": layer() !== "shown" }}
                                style={{
                                  "z-index":
                                    layer() === "leaving" ? 2 : layer() === "shown" ? 1 : 0,
                                  opacity: layer() === "leaving" ? 0 : 1,
                                  "transition-duration": `${STAGE_FADE_MS}ms`,
                                }}
                              >
                                <Tile
                                  item={itemOfKey(key)}
                                  size="stage"
                                  fit={mainBox()}
                                  layer={layer()}
                                  onReady={() => dispatchSwap({ type: "ready", key })}
                                />
                              </div>
                            )
                          }}
                        </For>
                      </div>
                      <Show when={layout().filmstrip.length > 0 && !filmFolded()}>
                        <section
                          data-testid="call-stage-filmstrip"
                          aria-label={i18n.t("calls.ui.filmstrip")}
                          class="flex shrink-0 gap-2 overflow-hidden"
                          classList={{
                            "flex-col justify-center": filmBeside(),
                            "flex-row justify-center": !filmBeside(),
                          }}
                          style={
                            filmBeside() ? { width: `${filmW()}px` } : { height: `${FILM_ROW_H}px` }
                          }
                        >
                          <For each={filmItems().map((i) => i.key)}>
                            {(key) => (
                              <Tile
                                item={itemOfKey(key)}
                                size="film"
                                style={
                                  filmBeside()
                                    ? { width: "100%", height: `${filmTileLength()}px` }
                                    : { height: "100%", width: `${filmTileLength()}px` }
                                }
                              />
                            )}
                          </For>
                          <Show when={filmSlots().overflow > 0}>
                            <button
                              type="button"
                              data-testid="call-stage-film-more"
                              aria-label={i18n.t("calls.ui.moreTiles", {
                                count: filmSlots().overflow,
                              })}
                              title={i18n.t("calls.ui.moreTiles", { count: filmSlots().overflow })}
                              class={`flex shrink-0 items-center justify-center rounded-xl bg-[var(--stage-tile)] text-[18px] font-medium text-[var(--stage-text)] transition-colors hover:bg-[var(--stage-control)] ${ring}`}
                              style={
                                filmBeside()
                                  ? { width: "100%", height: `${filmTileLength()}px` }
                                  : { height: "100%", width: `${filmTileLength()}px` }
                              }
                              onClick={() => {
                                if (callView.side !== "people") toggleCallSide("people")
                              }}
                            >
                              +{filmSlots().overflow}
                            </button>
                          </Show>
                          <Show when={layout().stage?.kind === "screen"}>
                            <button
                              type="button"
                              data-testid="call-stage-hide-tiles"
                              class={`flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full text-[12px] text-[var(--stage-text-dim)] transition-colors hover:bg-[var(--stage-control)] hover:text-[var(--stage-text)] ${ring}`}
                              onClick={() => setCallTilesHidden(true)}
                            >
                              <PanelRightClose size={14} />
                              {i18n.t("calls.ui.hideTiles")}
                            </button>
                          </Show>
                        </section>
                      </Show>
                      <Show when={filmFolded()}>
                        <button
                          type="button"
                          data-testid="call-stage-show-tiles"
                          aria-label={i18n.t("calls.ui.showTiles", {
                            count: layout().filmstrip.length,
                          })}
                          title={i18n.t("calls.ui.showTiles", { count: layout().filmstrip.length })}
                          class={`absolute right-2 top-2 z-10 flex h-9 items-center gap-1.5 rounded-full bg-[var(--stage-control)] px-3 text-[13px] text-[var(--stage-text)] shadow-[0_6px_18px_rgba(0,0,0,0.4)] transition-colors hover:bg-[var(--stage-control-hover)] ${ring}`}
                          onClick={() => {
                            setCallTilesHidden(false)
                            if (callView.side !== null) closeCallSide()
                          }}
                        >
                          <Users size={14} />+{layout().filmstrip.length}
                        </button>
                      </Show>
                    </div>
                  </Show>
                  <Show when={c().phase === "reconnecting"}>
                    <div
                      data-testid="call-stage-reconnecting"
                      role="status"
                      class="absolute left-1/2 top-3 z-20 -translate-x-1/2 rounded-full bg-[var(--stage-control)] px-4 py-1.5 text-[13px] text-[var(--stage-text)]"
                    >
                      {i18n.t("calls.ui.reconnecting")}
                    </div>
                  </Show>
                  <Show when={mutedHint()}>
                    <div
                      data-testid="call-stage-muted-hint"
                      role="status"
                      class="call-stage-toast absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full bg-[var(--stage-control)] px-4 py-2 text-[13px] text-[var(--stage-text)] shadow-[0_8px_24px_rgba(0,0,0,0.4)]"
                    >
                      <MicOff size={14} class="text-[var(--stage-danger)]" />
                      {i18n.t("calls.ui.youAreMuted")}
                      <button
                        type="button"
                        data-testid="call-stage-muted-hint-unmute"
                        class="ml-1 font-medium text-[var(--stage-speaking)] hover:underline"
                        onClick={() => void callsStore()?.setMicrophoneEnabled(true)}
                      >
                        {i18n.t("calls.ui.unmute")}
                      </button>
                    </div>
                  </Show>
                </div>
              </div>

              {/* The one control row (design review S8). */}
              <footer
                data-call-bar
                data-testid="call-stage-bar"
                class="call-stage-bar grid h-20 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-4 px-5"
                classList={{ "call-stage-bar-hidden": controlsHidden() }}
                onPointerEnter={() => setOverControls(true)}
                onPointerLeave={() => setOverControls(false)}
                onFocusIn={readBarFocus}
                onFocusOut={() => queueMicrotask(readBarFocus)}
              >
                <div class="flex min-w-0 items-baseline gap-3">
                  <h2
                    data-testid="call-stage-title"
                    class="truncate text-[14px] font-medium text-[var(--stage-text)]"
                  >
                    {props.title}
                  </h2>
                  <span
                    data-testid="call-stage-status"
                    class="shrink-0 text-[13px] tabular-nums text-[var(--stage-text-dim)]"
                  >
                    {statusLine()}
                  </span>
                  <Show when={badge()?.kind === "on"}>
                    <span
                      data-testid="call-stage-transcribing"
                      class="shrink-0 rounded-full bg-white/8 px-2 py-0.5 text-[11.5px] text-[var(--stage-text-dim)]"
                    >
                      {i18n.t("calls.ui.transcribing")}
                    </span>
                  </Show>
                  <Show when={badge()?.kind === "on" && c().emailedAfterCall.length > 0}>
                    {(() => {
                      const notice = () => emailedAfterCallNotice(i18n, c().emailedAfterCall)
                      // Never at the title's expense: capped, the name first so it survives
                      // the cap, the whole sentence on hover.
                      return (
                        <span
                          data-testid="call-stage-emailed-after-call"
                          title={notice().full}
                          role="note"
                          aria-label={notice().full}
                          class="min-w-0 max-w-[280px] truncate text-[11.5px] text-[var(--stage-text-dim)]"
                        >
                          {notice().text}
                        </span>
                      )
                    })()}
                  </Show>
                </div>
                <div class="flex items-center gap-3">
                  <button
                    type="button"
                    data-testid="call-stage-mute"
                    aria-pressed={!c().micEnabled}
                    aria-label={
                      c().micEnabled ? i18n.t("calls.ui.mute") : i18n.t("calls.ui.unmute")
                    }
                    title={c().micEnabled ? i18n.t("calls.ui.mute") : i18n.t("calls.ui.unmute")}
                    class={ctl}
                    classList={{ "!bg-[var(--stage-danger)] !text-white": !c().micEnabled }}
                    onClick={(e) => {
                      clickOnly(e)
                      void callsStore()?.setMicrophoneEnabled(!c().micEnabled)
                    }}
                  >
                    <Show when={c().micEnabled} fallback={<MicOff size={19} />}>
                      <Mic size={19} />
                    </Show>
                  </button>
                  <button
                    type="button"
                    data-testid="call-stage-camera"
                    aria-pressed={c().cameraEnabled}
                    aria-label={
                      c().cameraEnabled ? i18n.t("calls.ui.cameraOff") : i18n.t("calls.ui.cameraOn")
                    }
                    title={
                      c().cameraEnabled ? i18n.t("calls.ui.cameraOff") : i18n.t("calls.ui.cameraOn")
                    }
                    class={ctl}
                    classList={{ "!bg-[var(--stage-danger)] !text-white": !c().cameraEnabled }}
                    onClick={(e) => {
                      clickOnly(e)
                      void callsStore()?.setCameraEnabled(!c().cameraEnabled)
                    }}
                  >
                    <Show when={c().cameraEnabled} fallback={<VideoOff size={19} />}>
                      <Video size={19} />
                    </Show>
                  </button>
                  <Show when={shareSupport() === "ok"}>
                    <button
                      type="button"
                      data-testid="call-stage-share"
                      aria-pressed={c().screenSharing}
                      aria-label={
                        c().screenSharing
                          ? i18n.t("calls.ui.stopPresenting")
                          : i18n.t("calls.ui.shareScreen")
                      }
                      title={
                        c().screenSharing
                          ? i18n.t("calls.ui.stopPresenting")
                          : i18n.t("calls.ui.shareScreen")
                      }
                      class={ctl}
                      classList={{
                        "!bg-[var(--stage-speaking-soft)] !text-[var(--stage-speaking)]":
                          c().screenSharing,
                      }}
                      onClick={(e) => {
                        clickOnly(e)
                        void callsStore()?.setScreenShareEnabled(!c().screenSharing)
                      }}
                    >
                      <MonitorUp size={19} />
                    </button>
                  </Show>
                  <Show when={shareSupport() === "use_web_app"}>
                    <button
                      type="button"
                      data-testid="call-stage-share-unavailable"
                      aria-disabled="true"
                      aria-label={i18n.t("calls.ui.shareFromWebApp")}
                      title={i18n.t("calls.ui.shareFromWebApp")}
                      class={`${ctl} cursor-not-allowed opacity-50`}
                    >
                      <MonitorUp size={19} />
                    </button>
                  </Show>
                  <div ref={moreBox} class="relative">
                    <button
                      type="button"
                      data-testid="call-stage-more"
                      aria-expanded={moreOpen()}
                      aria-haspopup="true"
                      aria-label={i18n.t("calls.ui.moreOptions")}
                      title={i18n.t("calls.ui.moreOptions")}
                      class={ctl}
                      classList={{ "!bg-[var(--stage-control-hover)]": moreOpen() }}
                      onClick={() => setMoreOpen(!moreOpen())}
                    >
                      <Ellipsis size={19} />
                    </button>
                    <Show when={moreOpen()}>
                      <div
                        data-testid="call-stage-more-menu"
                        class="call-stage-menu absolute bottom-[calc(100%+10px)] left-1/2 z-30 w-72 -translate-x-1/2 rounded-xl border border-[var(--stage-line)] bg-[var(--stage-raised)] p-2 text-[13px] text-[var(--stage-text)] shadow-[0_16px_40px_rgba(0,0,0,0.5)]"
                      >
                        <p class="px-2 pb-1.5 pt-1 text-[12px] text-[var(--stage-text-dim)]">
                          {i18n.t("calls.ui.layout")}
                        </p>
                        <div
                          role="radiogroup"
                          aria-label={i18n.t("calls.ui.layout")}
                          class="grid grid-cols-3 gap-1 px-1"
                        >
                          <For each={LAYOUTS}>
                            {(l) => (
                              // biome-ignore lint/a11y/useSemanticElements: a segmented control; native radios cannot take this look and keep the button's focus ring
                              <button
                                type="button"
                                role="radio"
                                data-testid={`call-stage-layout-${l.id}`}
                                aria-checked={callView.layout === l.id}
                                class={`rounded-md px-2 py-1.5 text-[12.5px] transition-colors ${ring}`}
                                classList={{
                                  "bg-[var(--stage-control-hover)] text-[var(--stage-text)]":
                                    callView.layout === l.id,
                                  "text-[var(--stage-text-dim)] hover:bg-[var(--stage-control)]":
                                    callView.layout !== l.id,
                                }}
                                onClick={() => setCallLayout(l.id)}
                              >
                                {i18n.t(l.key)}
                              </button>
                            )}
                          </For>
                        </div>
                        <div class="my-2 h-px bg-[var(--stage-line)]" />
                        <div
                          class="flex items-center justify-between gap-3 px-2 py-1"
                          title={i18n.t("calls.ui.transcriptionSwitchHelp")}
                        >
                          <span>{i18n.t("calls.ui.transcriptionSwitch")}</span>
                          <span data-testid="call-stage-transcription-switch">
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
                        <div class="call-stage-menu-actions flex flex-wrap items-center gap-1 px-1 pt-1">
                          <Show when={group()}>
                            <RingPicker
                              testid="call-stage-ring"
                              variant="label"
                              candidates={ringable()}
                              actionLabel={i18n.t("calls.ui.ringSend")}
                              onRing={(ids) => callsStore()?.ring(ids)}
                            />
                          </Show>
                          <GuestInvite callId={c().callId} />
                        </div>
                      </div>
                    </Show>
                  </div>
                  <button
                    type="button"
                    data-testid="call-stage-leave"
                    aria-label={i18n.t("calls.ui.leave")}
                    title={i18n.t("calls.ui.leave")}
                    class={`ml-2 flex h-11 items-center gap-2 rounded-full bg-[var(--stage-danger)] px-5 text-[13.5px] font-medium text-white transition-opacity hover:opacity-90 ${ring}`}
                    onClick={() => void callsStore()?.leave()}
                  >
                    <PhoneOff size={18} />
                    {i18n.t("calls.ui.leave")}
                  </button>
                </div>
                <div class="flex items-center justify-end gap-1">
                  <button
                    type="button"
                    data-testid="call-stage-people"
                    aria-pressed={callView.side === "people"}
                    aria-label={i18n.t("calls.ui.peopleCount", { count: peopleCount() })}
                    title={i18n.t("calls.ui.people")}
                    class={`${sideBtn} w-auto gap-1.5 px-3`}
                    classList={{
                      "bg-[var(--stage-control)] text-[var(--stage-text)]":
                        callView.side === "people",
                    }}
                    onClick={(e) => {
                      clickOnly(e)
                      toggleCallSide("people")
                    }}
                  >
                    <Users size={18} />
                    <span class="text-[13px] tabular-nums">{peopleCount()}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="call-stage-chat"
                    aria-pressed={callView.side === "chat"}
                    aria-label={i18n.t("calls.ui.chat")}
                    title={i18n.t("calls.ui.chat")}
                    class={sideBtn}
                    classList={{
                      "bg-[var(--stage-control)] text-[var(--stage-text)]":
                        callView.side === "chat",
                    }}
                    onClick={(e) => {
                      clickOnly(e)
                      toggleCallSide("chat")
                    }}
                  >
                    <MessageSquare size={18} />
                  </button>
                  <button
                    type="button"
                    data-testid="call-stage-fullscreen"
                    aria-pressed={fullscreen()}
                    aria-label={
                      fullscreen()
                        ? i18n.t("calls.ui.exitFullscreen")
                        : i18n.t("calls.ui.fullscreen")
                    }
                    title={
                      fullscreen()
                        ? i18n.t("calls.ui.exitFullscreen")
                        : i18n.t("calls.ui.fullscreen")
                    }
                    class={sideBtn}
                    onClick={(e) => {
                      clickOnly(e)
                      void toggleFullscreen()
                    }}
                  >
                    <Show when={fullscreen()} fallback={<Maximize size={18} />}>
                      <Minimize size={18} />
                    </Show>
                  </button>
                  <button
                    type="button"
                    data-testid="call-stage-minimise"
                    aria-label={i18n.t("calls.ui.minimise")}
                    title={i18n.t("calls.ui.minimise")}
                    class={sideBtn}
                    onClick={() => setCallMinimised(true)}
                  >
                    <PictureInPicture2 size={18} />
                  </button>
                </div>
              </footer>
            </section>

            {/* People side panel (the chat side panel is the conversation, beside this). */}
            <Show when={callView.side === "people"}>
              <aside
                data-testid="call-stage-people-panel"
                aria-label={i18n.t("calls.ui.people")}
                class="call-side-panel flex w-[320px] shrink-0 flex-col border-l border-border-subtle bg-bg text-text"
                style={{ "padding-bottom": "var(--shell-dock-strip, 0px)" }}
              >
                <div class="flex h-14 shrink-0 items-center justify-between px-4">
                  <h3 class="text-[14px] font-medium">
                    {i18n.t("calls.ui.peopleCount", { count: peopleCount() })}
                  </h3>
                  <button
                    type="button"
                    data-testid="call-stage-people-close"
                    aria-label={i18n.t("calls.ui.closePanel")}
                    title={i18n.t("calls.ui.closePanel")}
                    class="flex h-8 w-8 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover"
                    onClick={closeCallSide}
                  >
                    <X size={16} />
                  </button>
                </div>
                <ul class="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
                  <For each={tiles()}>
                    {(t) => (
                      <li
                        data-testid="call-stage-person"
                        data-identity={t.identity}
                        class="flex items-center gap-3 rounded-md px-2 py-2 hover:bg-surface-hover"
                      >
                        <span
                          class="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[13px] font-medium"
                          style={{
                            "background-color": avatarColors(t.userId).bg,
                            color: avatarColors(t.userId).text,
                          }}
                        >
                          {initialOf(t)}
                        </span>
                        <span class="min-w-0 flex-1 truncate text-[13.5px]">{nameOf(t)}</span>
                        <Show when={t.screen}>
                          <MonitorUp
                            size={14}
                            class="text-text-tertiary"
                            aria-label={i18n.t("calls.ui.presentingBy", { name: nameOf(t) })}
                          />
                        </Show>
                        <Show
                          when={t.micEnabled}
                          fallback={
                            <MicOff
                              size={14}
                              class="text-text-tertiary"
                              aria-label={i18n.t("calls.ui.muted")}
                            />
                          }
                        >
                          <Show
                            when={isSpeaking(t.identity)}
                            fallback={<Mic size={14} class="text-text-tertiary" />}
                          >
                            <span class="call-people-level">
                              <LevelBars level={levelOf(t.identity)} />
                            </span>
                          </Show>
                        </Show>
                      </li>
                    )}
                  </For>
                </ul>
              </aside>
            </Show>
          </div>
        </FloatingPanelMount.Provider>
      )}
    </Show>
  )
}
