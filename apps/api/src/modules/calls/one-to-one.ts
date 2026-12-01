// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A 1:1 CALL ENDS WHEN EITHER SIDE IS OUT (CH-CALL-PANEL, gestalt finding of
// the calls end-to-end run). "Last one out ends it" alone left the callee in a
// live call by themselves after the caller hung up. In a call whose thread has
// exactly two human members and no guest in it, the moment one of them has no
// identity left in the call (every device out), the call ends for both. A person
// removed from the thread is not one of the two: their going out never ends it.
//
// Two places apply it: `/leave` (and the closing beacon) in service.ts, at
// once; and the stale sweep (reconcile.ts) for a side the media server's
// webhook alone marked out (a closed tab whose beacon never came). The sweep
// waits `ONE_TO_ONE_GONE_GRACE_MS`: LiveKit reports a full reconnect as a
// participant_left followed by a participant_joined of the same identity, and
// that must not end the call.
//
// Ending goes through `endCallTx` like every end: participants still in are
// marked out, late chunks stay accepted inside D17's window, and the finaliser
// waits for every final seq or the 2-minute cap.
import { and, sql as drizzleSql, eq, isNotNull, isNull } from "drizzle-orm"
import type { PrivilegedDb } from "~/db"
import { callParticipants, threadParticipants } from "~/db/schema/kernel"

/** A side out this long by webhook only (no /leave) ends a 1:1 at the next sweep. */
export const ONE_TO_ONE_GONE_GRACE_MS = 30_000

interface OneToOneCall {
  id: string
  orgId: string
  threadId: string
  status: string
}

/** Exactly two human members in the thread, and no guest in the call now. */
async function isOneToOne(tx: PrivilegedDb, call: OneToOneCall): Promise<boolean> {
  const humans = await tx
    .select({ userId: threadParticipants.userId })
    .from(threadParticipants)
    .where(
      and(
        eq(threadParticipants.threadId, call.threadId),
        eq(threadParticipants.orgId, call.orgId),
        eq(threadParticipants.participantType, "user"),
        isNotNull(threadParticipants.userId),
      ),
    )
    .limit(3)
  if (humans.length !== 2) return false
  const [guest] = await tx
    .select({ id: callParticipants.id })
    .from(callParticipants)
    .where(
      and(
        eq(callParticipants.callId, call.id),
        isNotNull(callParticipants.clientActionId),
        isNotNull(callParticipants.joinedAt),
        isNull(callParticipants.leftAt),
      ),
    )
    .limit(1)
  return !guest
}

/**
 * In an active 1:1, `userId` just went out: true when none of their
 * identities is still in the call, so the other person would be left alone.
 */
export async function oneToOneLeftBehind(
  tx: PrivilegedDb,
  call: OneToOneCall,
  userId: string,
): Promise<boolean> {
  if (call.status !== "active") return false
  const [stillIn] = await tx
    .select({ id: callParticipants.id })
    .from(callParticipants)
    .where(
      and(
        eq(callParticipants.callId, call.id),
        eq(callParticipants.userId, userId),
        isNotNull(callParticipants.joinedAt),
        isNull(callParticipants.leftAt),
      ),
    )
    .limit(1)
  if (stillIn) return false
  // Only one of the two members going out ends it. Someone removed from the thread
  // is no longer one of its sides: a group call down to one person after a removal
  // goes on for that person (S26), like any group call.
  const [member] = await tx
    .select({ id: threadParticipants.id })
    .from(threadParticipants)
    .where(
      and(
        eq(threadParticipants.threadId, call.threadId),
        eq(threadParticipants.orgId, call.orgId),
        eq(threadParticipants.userId, userId),
      ),
    )
    .limit(1)
  if (!member) return false
  return isOneToOne(tx, call)
}

/**
 * The sweep's SQL condition on `c` (kernel.calls): an active 1:1 where one
 * member who joined has every identity out since before `cutoff`.
 */
export function oneToOneSideGoneSql(k: ReturnType<typeof drizzleSql.raw>, cutoff: string) {
  return drizzleSql`
    c.status = 'active'
    AND (SELECT count(*) FROM ${k}.thread_participants tp
         WHERE tp.thread_id = c.thread_id AND tp.org_id = c.org_id
           AND tp.participant_type = 'user' AND tp.user_id IS NOT NULL) = 2
    AND NOT EXISTS (
      SELECT 1 FROM ${k}.call_participants g
      WHERE g.call_id = c.id AND g.client_action_id IS NOT NULL
        AND g.joined_at IS NOT NULL AND g.left_at IS NULL)
    AND EXISTS (
      SELECT 1 FROM ${k}.call_participants p
      WHERE p.call_id = c.id AND p.user_id IS NOT NULL AND p.joined_at IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM ${k}.thread_participants m
          WHERE m.thread_id = c.thread_id AND m.org_id = c.org_id AND m.user_id = p.user_id)
      GROUP BY p.user_id
      HAVING bool_and(p.left_at IS NOT NULL) AND max(p.left_at) < ${cutoff}::timestamptz)`
}
