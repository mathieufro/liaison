// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The kernel client-action target `kernel/call` (D22): what a guest's `join`
// link shows and when it still admits. The link is a kernel target, declared
// in client-actions/targets.ts (no app manifest), and its view is read here.
//
// A guest sees the call alone: who invited them, from which organisation, and
// when a scheduled call starts. Never the thread, its title, its people, its
// files or a transcript.
//
// A join link admits while its call is scheduled or live. Once the call has
// ended the link page says so ("This call has ended") and the guest session,
// which lives until the end + GUEST_SESSION_GRACE_MS, stops at that bound.
import { createHash } from "node:crypto"
import { and, eq } from "drizzle-orm"
import type { PrivilegedDb, RlsClient } from "~/db"
import { withPrivilegedDb } from "~/db/privileged"
import { type Call, calls, organizations, users } from "~/db/schema/kernel"
import type { ClientActionView, ViewRefusal, ViewRequest } from "~/modules/client-actions/targets"
import { serverT } from "~/modules/i18n/server-i18n"

/** A guest session outlives its call's end by this much (D22: call end + 5 min). */
export const GUEST_SESSION_GRACE_MS = 5 * 60 * 1000

export type JoinLinkCallState = "scheduled" | "live" | "ended"

/** Where a call stands for its guest links. */
export function callStateForGuests(call: Pick<Call, "status" | "endedAt">): JoinLinkCallState {
  if (call.status === "scheduled") return "scheduled"
  if (call.status === "ringing" || call.status === "active") return "live"
  return "ended"
}

/** True while a guest session of this call still works: live, scheduled, or ended < 5 min ago. */
export function guestSessionOpen(call: Pick<Call, "status" | "endedAt">, nowMs: number): boolean {
  const state = callStateForGuests(call)
  if (state !== "ended") return true
  if (!call.endedAt) return false
  return nowMs < call.endedAt.getTime() + GUEST_SESSION_GRACE_MS
}

/** The link lifetimes a client link may take (client-actions/mint.ts EXPIRY_DAYS). */
const JOIN_LINK_DAYS = [7, 14, 30] as const

/**
 * The shortest link lifetime that still covers a scheduled call (its day + 1), or null when no
 * link lasts that long (a meeting more than 29 days away: invite closer to the date, m3). A
 * live call needs 7 days at most: its end ends the link sooner.
 */
export function joinLinkDaysNeeded(
  scheduledAt: Date | null,
  nowMs: number,
): (typeof JOIN_LINK_DAYS)[number] | null {
  if (!scheduledAt) return 7
  const days = (scheduledAt.getTime() - nowMs) / 86_400_000 + 1
  return JOIN_LINK_DAYS.find((d) => days <= d) ?? null
}

/**
 * Why a join link of `days` would not reach its meeting, else null (mint and preflight). The
 * agent's preflight reads as its caller (RLS: a call only its thread's members see).
 */
export async function joinLinkExpiryProblem(
  tx: PrivilegedDb | RlsClient,
  orgId: string,
  callId: string,
  days: number,
  nowMs: number = Date.now(),
): Promise<string | null> {
  const call = await readCallForGuests(tx, orgId, callId)
  if (call?.status !== "scheduled") return null
  const needed = joinLinkDaysNeeded(call.scheduledAt, nowMs)
  if (needed === null) {
    return "The meeting is more than 29 days away and a link lasts at most 30 days: send the invitation closer to the date"
  }
  return days < needed
    ? `A ${days}-day link expires before the meeting: give expires_in_days ${needed}`
    : null
}

/** How a guest is named in a transcript: the name they typed, marked as a guest. */
export function guestSpeakerName(name: string | null | undefined): string {
  const n = name?.trim()
  return n
    ? serverT("en", "calls.guestSpeakerNamed", { name: n })
    : serverT("en", "calls.guestSpeaker")
}

/** The fingerprint a join link holds: the call itself (nothing a guest reads can change). */
export function callTargetSha256(callId: string): string {
  return createHash("sha256").update(`kernel/call:${callId}`).digest("hex")
}

export async function readCallForGuests(
  tx: PrivilegedDb | RlsClient,
  orgId: string,
  callId: string,
): Promise<Call | null> {
  const [row] = await tx
    .select()
    .from(calls)
    .where(and(eq(calls.id, callId), eq(calls.orgId, orgId)))
    .limit(1)
  return row ?? null
}

/**
 * The view of `kernel/call`, read as the person who sends the link (M1): only an active human
 * member of the call's thread, not removed from this call, may invite to it. Anyone else gets
 * nothing (no call, no title), so `client_action_create`, the mint and the link page refuse
 * alike. Refused once the call has ended (the page says so).
 */
export async function callGuestView(
  req: ViewRequest,
): Promise<ClientActionView | ViewRefusal | null> {
  if (!req.actingUserId) return null
  const actingUserId = req.actingUserId
  const { isUserDeniedFromCall, loadThread } = await import("~/modules/calls/service")
  if (await isUserDeniedFromCall(req.targetId, actingUserId)) return null
  return withPrivilegedDb(req.orgId, "calls:guest-view", async (tx) => {
    const call = await readCallForGuests(tx, req.orgId, req.targetId)
    if (!call) return null
    const thread = await loadThread(tx, req.orgId, call.threadId)
    if (!thread?.humans.some((h) => h.userId === actingUserId && h.active)) return null
    if (callStateForGuests(call) === "ended") {
      return { refused: serverT("en", "calls.guestCallEnded") }
    }
    const [org] = await tx
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, req.orgId))
      .limit(1)
    const [inviter] = req.actingUserId
      ? await tx
          .select({ name: users.name })
          .from(users)
          .where(and(eq(users.id, req.actingUserId), eq(users.orgId, req.orgId)))
          .limit(1)
      : []
    const host = inviter?.name || org?.name || ""
    const summary =
      call.status === "scheduled" && call.scheduledAt
        ? [{ k: serverT("en", "calls.guestWhen"), v: call.scheduledAt.toISOString() }]
        : []
    return {
      title: serverT("en", "calls.guestLinkTitle", { host }),
      senderName: inviter?.name ?? null,
      summary,
      sourceBlocks: null,
      text: null,
      pdfFileId: null,
      pages: null,
      pagesSha256: null,
      sha256: callTargetSha256(call.id),
      wordsKey: null,
      wordsParams: {},
      copyStates: {},
    }
  })
}

/** A join link was withdrawn (any path: the call panel, the agent tool): the guest leaves now. */
export async function callGuestLinkRevoked(input: {
  orgId: string
  callId: string
  clientActionId: string
}): Promise<void> {
  const { withdrawGuestFromCall } = await import("~/modules/calls/removal")
  await withdrawGuestFromCall(input)
  // The call panels read the guests again (a withdrawn guest is no longer emailed, D66).
  const { announceGuestsChanged } = await import("~/modules/calls/guest")
  await withPrivilegedDb(input.orgId, "calls:guest-withdrawn-announce", async (tx) => {
    const call = await readCallForGuests(tx, input.orgId, input.callId)
    if (call) await announceGuestsChanged(tx, call, null)
  })
}

/** Where the call of a join link stands (its page: open, or "This call has ended"). */
export async function joinLinkCallState(orgId: string, callId: string): Promise<JoinLinkCallState> {
  const call = await withPrivilegedDb(orgId, "calls:guest-link-state", (tx) =>
    readCallForGuests(tx, orgId, callId),
  )
  return call ? callStateForGuests(call) : "ended"
}
