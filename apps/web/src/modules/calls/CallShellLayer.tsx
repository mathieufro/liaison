// SPDX-License-Identifier: FSL-1.1-ALv2
//
// WHAT A CALL NEEDS AT SHELL LEVEL, WHEREVER THE PERSON IS (D27, S2, S29):
//
// - The incoming ring toasts (CH-CALL-RING): caller and avatar, the thread's
//   name for a group, "in another call", Answer (audio) and Decline. Every
//   tab of every device rung shows one (each tab has its own socket); a
//   cancel frame (answered elsewhere, declined, hung up, expired) removes it.
//   The only way to answer is from a ring. Never auto-answered.
// - The ring tone while a ring shows and the caller's ringback while a 1:1
//   call rings, both only once a gesture unlocked audio (ring-sound.ts).
// - The remote audio of the live call, attached here and not in the thread
//   view, so it keeps playing on another thread, tab or app view.

import { RoomEvent } from "livekit-client"
import { Phone, PhoneOff } from "lucide-solid"
import { type Component, createEffect, For, onCleanup, Show } from "solid-js"
import { useI18n } from "~/modules/i18n/i18n-context"
import { openTab } from "~/modules/shell/tab-store"
import { conversationDisplayName } from "~/modules/threads/conversation-display"
import { getThread } from "~/modules/threads/thread-store"
import { avatarColors } from "~/ui/avatar-palette"
import { noteCallShares } from "./call-view"
import { audioUnlocked, installAudioUnlock, startTone } from "./ring-sound"
import { createRoomView, type RoomLike } from "./room-view"
import { activeCall, callRoom, callsStore, type IncomingRing, incomingRings } from "./store"

/** Open the call's thread as a tab (Answer, Back to call). */
export function openCallThread(threadId: string, fallbackLabel: string): void {
  const thread = getThread(threadId)
  openTab({ type: "thread", entityId: threadId, label: thread?.title ?? fallbackLabel })
}

interface AudioTrackLike {
  kind: string
  attach: () => HTMLMediaElement
  detach: () => HTMLMediaElement[]
}

interface AudioRoomLike {
  on: (event: string, listener: (...args: unknown[]) => void) => unknown
  off: (event: string, listener: (...args: unknown[]) => void) => unknown
  remoteParticipants: Map<
    string,
    { trackPublications: Map<string, { track?: AudioTrackLike | undefined }> }
  >
  canPlaybackAudio?: boolean
  startAudio?: () => Promise<void>
}

/** Plays every remote microphone of the live call (hidden audio elements). */
const CallAudio: Component = () => {
  let host: HTMLDivElement | undefined
  createEffect(() => {
    const room = callRoom()?.room as unknown as AudioRoomLike | null | undefined
    if (!room || !host) return
    const box = host
    const attached = new Set<AudioTrackLike>()
    const add = (track: AudioTrackLike | undefined) => {
      if (track?.kind !== "audio" || attached.has(track)) return
      attached.add(track)
      box.append(track.attach())
    }
    const remove = (track: AudioTrackLike | undefined) => {
      if (!track || !attached.has(track)) return
      attached.delete(track)
      for (const el of track.detach()) el.remove()
    }
    for (const p of room.remoteParticipants.values()) {
      for (const pub of p.trackPublications.values()) add(pub.track)
    }
    const onSubscribed = (track: unknown) => add(track as AudioTrackLike)
    const onUnsubscribed = (track: unknown) => remove(track as AudioTrackLike)
    // A page that never had a gesture cannot start audio: the next one does.
    const resume = () => {
      if (room.canPlaybackAudio === false) void room.startAudio?.().catch(() => {})
    }
    room.on(RoomEvent.TrackSubscribed, onSubscribed)
    room.on(RoomEvent.TrackUnsubscribed, onUnsubscribed)
    globalThis.addEventListener?.("pointerdown", resume, { capture: true })
    onCleanup(() => {
      room.off(RoomEvent.TrackSubscribed, onSubscribed)
      room.off(RoomEvent.TrackUnsubscribed, onUnsubscribed)
      globalThis.removeEventListener?.("pointerdown", resume, { capture: true })
      for (const track of [...attached]) remove(track)
    })
  })
  return <div ref={host} data-testid="call-audio" class="hidden" aria-hidden="true" />
}

const RingToast: Component<{ ring: IncomingRing; currentUserId: string }> = (props) => {
  const i18n = useI18n()
  const thread = () => getThread(props.ring.threadId)
  const groupName = () => {
    const t = thread()
    if (!t) return null
    const humans = t.participants.filter((p) => p.participantType !== "agent")
    return humans.length >= 3 ? conversationDisplayName(t, props.currentUserId) : null
  }
  const callerAvatar = () =>
    thread()?.participants.find((p) => p.id === props.ring.callerId)?.avatarUrl ?? null
  const busy = () => props.ring.inCallId !== null || activeCall() !== null

  const answer = async () => {
    const store = callsStore()
    if (!store) return
    await store.answer(props.ring.callId)
    if (store.state.active?.callId === props.ring.callId) {
      openCallThread(props.ring.threadId, props.ring.callerName)
    }
  }

  return (
    <div
      role="alertdialog"
      aria-label={i18n.t("calls.ui.incomingFrom", { name: props.ring.callerName })}
      data-testid="call-ring-toast"
      data-call-id={props.ring.callId}
      class="pointer-events-auto flex w-80 items-center gap-3 rounded-lg border border-border-subtle bg-surface p-3 shadow-popover"
    >
      <Show
        when={callerAvatar()}
        fallback={
          <span
            class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[13px] font-medium"
            style={{
              "background-color": avatarColors(props.ring.callerId).bg,
              color: avatarColors(props.ring.callerId).text,
            }}
          >
            {props.ring.callerName.charAt(0)}
          </span>
        }
      >
        {(url) => <img src={url()} alt="" class="h-9 w-9 shrink-0 rounded-full object-cover" />}
      </Show>
      <div class="min-w-0 flex-1">
        <p data-testid="call-ring-caller" class="truncate text-[13px] font-medium text-text">
          {i18n.t("calls.ui.incomingFrom", { name: props.ring.callerName })}
        </p>
        <Show when={groupName()}>
          {(name) => (
            <p data-testid="call-ring-thread" class="truncate text-[11.5px] text-text-secondary">
              {i18n.t("calls.ui.incomingIn", { thread: name() })}
            </p>
          )}
        </Show>
        <Show when={busy()}>
          <p data-testid="call-ring-busy" class="text-[11px] text-text-tertiary">
            {i18n.t("calls.ui.inAnotherCall")}
          </p>
        </Show>
      </div>
      <div class="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          data-testid="call-ring-decline"
          aria-label={i18n.t("calls.ui.decline")}
          title={i18n.t("calls.ui.decline")}
          class="flex h-8 w-8 items-center justify-center rounded-full bg-danger text-white"
          onClick={() => void callsStore()?.decline(props.ring.callId)}
        >
          <PhoneOff size={14} />
        </button>
        <button
          type="button"
          data-testid="call-ring-answer"
          aria-label={i18n.t("calls.ui.answer")}
          title={i18n.t("calls.ui.answer")}
          class="flex h-8 w-8 items-center justify-center rounded-full bg-success text-white"
          onClick={() => void answer()}
        >
          <Phone size={14} />
        </button>
      </div>
    </div>
  )
}

export const CallShellLayer: Component<{ currentUserId: string }> = (props) => {
  onCleanup(installAudioUnlock())

  // Screen shares, wherever the person is: one that starts takes the stage
  // and brings a minimised call back to it (S33, S36).
  const room = createRoomView(() => (callRoom()?.room as RoomLike | null | undefined) ?? null)
  createEffect(() => noteCallShares(room.tiles()))

  // The ring tone: while any ring shows, once audio is unlocked.
  createEffect(() => {
    if (incomingRings().length === 0 || !audioUnlocked()) return
    onCleanup(startTone("ring"))
  })
  // The caller's ringback: a 1:1 call ringing the other person (a group call
  // is active from the start and rings with no ringback).
  createEffect(() => {
    const call = activeCall()
    if (call?.status !== "ringing" || call.phase !== "connected" || !audioUnlocked()) return
    onCleanup(startTone("ringback"))
  })

  return (
    <>
      <CallAudio />
      <div
        data-testid="call-ring-stack"
        class="pointer-events-none fixed right-4 top-[calc(env(safe-area-inset-top)+3.5rem)] z-50 flex flex-col gap-2"
      >
        <For each={incomingRings()}>
          {(ring) => <RingToast ring={ring} currentUserId={props.currentUserId} />}
        </For>
      </div>
    </>
  )
}
