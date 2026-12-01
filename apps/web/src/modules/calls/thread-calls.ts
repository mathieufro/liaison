// SPDX-License-Identifier: FSL-1.1-ALv2
//
// WHICH THREADS CAN CALL, AND WHICH HAVE A CALL RUNNING (spec C4, D10, D24).
//
// Callable mirrors the server's rule (api modules/calls/service.ts
// `othersToCall`): a conversation (`thread` or `agent_chat`) with at least one
// other human member. An agent DM has none and a sub-run, routine or approval
// thread is not a conversation, so neither shows a Call button, and nor does
// a hidden anchor thread (a task's or an approval's discussion: the thread
// payload's `hiddenFromList`). The server re-checks and answers 422.
//
// A group is three or more humans: Call starts the call and rings nobody, the
// "Ring…" menu picks who to ring (D24). Two humans is 1:1: Call rings the other.
//
// The live call of a thread, for the "Call in progress, Join" bar, comes from
// two places: the `kernel:call` events this page saw (started, updated, ended:
// thread scoped, every member gets them), and, for a call that started before
// the page loaded, the call card in the thread's messages (`metadata.type ===
// "call"`, whose status and inCallIds the server refreshes on every join and
// leave). An event about a call always wins over the card it updates.

import { createStore, produce, reconcile } from "solid-js/store"
import { onSessionTeardown } from "~/lib/session-lifecycle"
import { getMessages } from "~/modules/threads/message-store"
import type { CallEventData, CallStatus } from "./types"

export interface CallableThread {
  type?: string
  /** An entity's or approval's anchor thread (the server answers 422). */
  hiddenFromList?: boolean
  participants: Array<{ id: string; participantType?: "user" | "agent" }>
}

const CALLABLE_TYPES = new Set(["thread", "agent_chat"])
const LIVE: ReadonlySet<CallStatus> = new Set<CallStatus>(["ringing", "active"])

/** The other human members of a thread (the people a call can ring). */
export function otherHumans<T extends CallableThread["participants"][number]>(
  participants: T[],
  currentUserId: string,
): T[] {
  return participants.filter((p) => p.participantType !== "agent" && p.id !== currentUserId)
}

/** The thread can hold a call (the server's rule, R1-P9). */
export function canCallThread(thread: CallableThread, currentUserId: string): boolean {
  if (!CALLABLE_TYPES.has(thread.type ?? "thread") || thread.hiddenFromList === true) return false
  return otherHumans(thread.participants, currentUserId).length > 0
}

/** Three or more humans: Call rings nobody, Ring… picks (D24). */
export function isGroupThread(thread: CallableThread, currentUserId: string): boolean {
  return otherHumans(thread.participants, currentUserId).length >= 2
}

export interface LiveCall {
  callId: string
  threadId: string
  status: CallStatus
  /** People in the call now (from the card), best effort. */
  participantIds: string[]
}

interface SeenCall {
  callId: string
  threadId: string
  status: CallStatus
  startedBy: string | null
}

const [seen, setSeen] = createStore<{
  byThread: Record<string, SeenCall>
  /** Threads this person was just removed from: no call UI there (S26). */
  removed: Record<string, true>
}>({ byThread: {}, removed: {} })

/** `kernel:call` events (bootstrap, beside the calls store's own handler). */
export function noteCallEvent(action: string, data: unknown): void {
  const d = data as CallEventData | null
  if (!d || typeof d.callId !== "string" || typeof d.threadId !== "string") return
  const status: CallStatus = action === "ended" ? "ended" : d.status
  // A call event of the thread reaches only its members: added back.
  if (seen.removed[d.threadId])
    setSeen(
      "removed",
      produce((removed) => {
        delete removed[d.threadId]
      }),
    )
  setSeen(
    "byThread",
    produce((byThread) => {
      byThread[d.threadId] = {
        callId: d.callId,
        threadId: d.threadId,
        status,
        startedBy: d.startedBy ?? null,
      }
    }),
  )
}

/**
 * This person was removed from the thread (their own `participant:remove`): its
 * call is no longer theirs to see or join, whatever the cached call card says.
 */
export function forgetThreadCalls(threadId: string): void {
  setSeen(
    produce((s) => {
      delete s.byThread[threadId]
      s.removed[threadId] = true
    }),
  )
}

/** Forget the calls this page saw: on sign-out, so the next person on this device starts clean. */
export function resetSeenCalls(): void {
  setSeen("byThread", reconcile({}))
  setSeen("removed", reconcile({}))
}
onSessionTeardown(resetSeenCalls)

interface CardMeta {
  type?: unknown
  callId?: unknown
  status?: unknown
  participantIds?: unknown
  inCallIds?: unknown
}

function latestCard(threadId: string): { meta: CardMeta } | null {
  const messages = getMessages(threadId)
  for (let i = messages.length - 1; i >= 0; i--) {
    const meta = messages[i]?.metadata as CardMeta | null | undefined
    if (meta?.type === "call" && typeof meta.callId === "string") return { meta }
  }
  return null
}

/** The call running on a thread right now, or null. */
export function liveCallOnThread(threadId: string): LiveCall | null {
  if (seen.removed[threadId]) return null
  const event = seen.byThread[threadId]
  const card = latestCard(threadId)
  // Who is in the call now: `inCallIds` (refreshed on every join and leave);
  // a card written before it existed falls back to everyone who joined.
  const cardIds = (meta: CardMeta | undefined) => {
    const ids = Array.isArray(meta?.inCallIds) ? meta.inCallIds : meta?.participantIds
    return Array.isArray(ids)
      ? (ids as unknown[]).filter((id): id is string => typeof id === "string")
      : []
  }
  if (event) {
    if (!LIVE.has(event.status)) return null
    const sameCard = card && card.meta.callId === event.callId ? card.meta : undefined
    const ids = cardIds(sameCard)
    return {
      callId: event.callId,
      threadId,
      status: event.status,
      participantIds: ids.length > 0 ? ids : event.startedBy ? [event.startedBy] : [],
    }
  }
  if (!card) return null
  const status = card.meta.status as CallStatus
  if (!LIVE.has(status)) return null
  return {
    callId: card.meta.callId as string,
    threadId,
    status,
    participantIds: cardIds(card.meta),
  }
}
