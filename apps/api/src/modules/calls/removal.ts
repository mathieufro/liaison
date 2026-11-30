// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Taking someone out of a live call (D19, spec C3 "Removal", S26).
//
// Self-hosted LiveKit does not revoke a token it already accepted, so removal
// is three steps, in this order:
//   1. the identities go on the call's denied list (service.ts `denyIdentities`):
//      /join never mints for them again, and the participant_joined webhook
//      (webhook.ts) removes them again if they reconnect with a token they held;
//   2. UpdateParticipant takes every permission away (no publish, no
//      subscribe), so the person hears and sends nothing even before
//   3. RemoveParticipant drops the connection.
//
// Two triggers: a thread member removed from the thread (`kernel/participant/remove`,
// threads/participant.ts) while a call of that thread is live, and a guest's
// join link withdrawn (`withdrawGuestFromCall`, the hook the guest flow calls, D22).
import { and, sql as drizzleSql, eq, inArray } from "drizzle-orm"
import { withPrivilegedDb } from "~/db/privileged"
import { callParticipants, calls } from "~/db/schema/kernel"
import type { DurableEventContext } from "~/infra/events/durable-consumers"
import { registerDurableEventConsumer } from "~/infra/events/durable-consumers"
import { rootLogger } from "~/lib/logger"
import { UUID_RE } from "~/lib/uuid"
import {
  type CallsDeps,
  callsDeps,
  denyIdentities,
  endCallTx,
  afterEnd as finishEnd,
  lockCall,
} from "~/modules/calls/service"
import { guestIdentity } from "~/modules/calls/tokens"

const log = rootLogger.child({ module: "calls-removal" })

/**
 * Steps 2 and 3 for identities already on the denied list. Each identity is
 * tried on its own: one that is not in the room (it left, or never connected)
 * makes the media server answer "not found", which is fine.
 */
export async function kickFromRoom(
  deps: CallsDeps,
  callId: string,
  identities: string[],
): Promise<void> {
  const api = deps.liveKit()
  if (!api) return
  for (const identity of identities) {
    try {
      await api.revokeParticipant(callId, identity)
    } catch (err) {
      log.info({ err, callId, identity }, "permissions not revoked (not in the room?)")
    }
    try {
      await api.removeParticipant(callId, identity)
    } catch (err) {
      log.info({ err, callId, identity }, "participant not removed (not in the room?)")
    }
  }
}

interface Removed {
  callId: string
  identities: string[]
  ended: boolean
  cancelled: string[]
}

/**
 * Mark the given rows of one locked live call out (left now), and end the call
 * when nobody is left in it. Runs inside the caller's transaction.
 */
export async function markOutAndMaybeEnd(
  tx: Parameters<Parameters<typeof withPrivilegedDb>[2]>[0],
  orgId: string,
  callId: string,
  identities: string[],
  opts: { byGuest?: boolean } = {},
): Promise<{ ended: boolean; cancelled: string[] }> {
  const call = await lockCall(tx, orgId, callId)
  if (!call) return { ended: false, cancelled: [] }
  if (identities.length > 0) {
    await tx
      .update(callParticipants)
      .set({ leftAt: drizzleSql`COALESCE(${callParticipants.leftAt}, now())` })
      .where(
        and(eq(callParticipants.callId, callId), inArray(callParticipants.identity, identities)),
      )
  }
  if (call.status !== "active" && call.status !== "ringing") return { ended: false, cancelled: [] }
  const [someoneIn] = await tx
    .select({ id: callParticipants.id })
    .from(callParticipants)
    .where(
      and(
        eq(callParticipants.callId, callId),
        drizzleSql`${callParticipants.leftAt} IS NULL`,
        // A guest going out (a leave, a withdrawal) also counts a member whose connection is
        // still on its way: a guest never ends a call a member was let into (M2).
        opts.byGuest
          ? drizzleSql`(${callParticipants.joinedAt} IS NOT NULL OR ${callParticipants.userId} IS NOT NULL)`
          : drizzleSql`${callParticipants.joinedAt} IS NOT NULL`,
      ),
    )
    .limit(1)
  if (someoneIn) return { ended: false, cancelled: [] }
  return endCallTx(tx, call, { actorUserId: null })
}

/**
 * A person removed from a thread leaves every live call of that thread: all
 * the identities they joined from (each device) are denied, stripped of their
 * permissions and removed. Idempotent (the durable consumer may run twice).
 */
export async function removeMemberFromThreadCalls(
  input: { orgId: string; threadId: string; userId: string },
  deps: CallsDeps = callsDeps(),
): Promise<Removed[]> {
  const found = await withPrivilegedDb(input.orgId, "calls:remove-member", async (tx) => {
    const rows = await tx
      .select({ callId: calls.id, identity: callParticipants.identity })
      .from(calls)
      .innerJoin(callParticipants, eq(callParticipants.callId, calls.id))
      .where(
        and(
          eq(calls.orgId, input.orgId),
          eq(calls.threadId, input.threadId),
          inArray(calls.status, ["ringing", "active"]),
          eq(callParticipants.userId, input.userId),
        ),
      )
    const byCall = new Map<string, string[]>()
    for (const r of rows) byCall.set(r.callId, [...(byCall.get(r.callId) ?? []), r.identity])
    return byCall
  })
  const out: Removed[] = []
  for (const [callId, identities] of found) {
    // Denied before anything else: a /join racing this removal is refused.
    await denyIdentities(callId, identities)
    await kickFromRoom(deps, callId, identities)
    const ended = await withPrivilegedDb(input.orgId, "calls:remove-member-out", (tx) =>
      markOutAndMaybeEnd(tx, input.orgId, callId, identities),
    )
    if (ended.ended) await finishEnd(deps, input.orgId, callId, ended.cancelled)
    out.push({ callId, identities, ...ended })
  }
  if (out.length > 0)
    log.info(
      { orgId: input.orgId, threadId: input.threadId, calls: out.length },
      "removed member taken out of live calls",
    )
  return out
}

/**
 * The guest join link of `clientActionId` was withdrawn (D22): the guest is
 * denied and taken out of the call. The guest flow calls this when a link is
 * withdrawn; the call's end (+5 min) ends the guest session on its own.
 */
export async function withdrawGuestFromCall(
  input: { orgId: string; callId: string; clientActionId: string },
  deps: CallsDeps = callsDeps(),
): Promise<Removed> {
  const identity = guestIdentity(input.clientActionId)
  await denyIdentities(input.callId, [identity])
  await kickFromRoom(deps, input.callId, [identity])
  const ended = await withPrivilegedDb(input.orgId, "calls:withdraw-guest", (tx) =>
    markOutAndMaybeEnd(tx, input.orgId, input.callId, [identity], { byGuest: true }),
  )
  if (ended.ended) await finishEnd(deps, input.orgId, input.callId, ended.cancelled)
  return { callId: input.callId, identities: [identity], ...ended }
}

export const CALL_REMOVAL_CONSUMER = "calls-participant-removal"

/** The durable consumer body: `kernel/participant/remove` with `{threadId, userId}`. */
export async function handleParticipantRemoved(
  ctx: Pick<DurableEventContext, "event">,
  deps: CallsDeps = callsDeps(),
): Promise<void> {
  const { event } = ctx
  if (event.app !== "kernel" || event.entity !== "participant" || event.action !== "remove") return
  const data = (event.data ?? {}) as { threadId?: unknown; userId?: unknown }
  const orgId = event.orgId
  if (!orgId || !UUID_RE.test(orgId)) return
  if (typeof data.threadId !== "string" || !UUID_RE.test(data.threadId)) return
  if (typeof data.userId !== "string" || !UUID_RE.test(data.userId)) return
  await removeMemberFromThreadCalls({ orgId, threadId: data.threadId, userId: data.userId }, deps)
  // D23: the thread's call documents stop being theirs to read.
  const { revokeCallDocumentGrants } = await import("~/modules/calls/finalise")
  await revokeCallDocumentGrants({ orgId, threadId: data.threadId, userId: data.userId })
}

export function registerCallRemovalConsumer(): void {
  registerDurableEventConsumer(CALL_REMOVAL_CONSUMER, (ctx) => handleParticipantRemoved(ctx))
}
