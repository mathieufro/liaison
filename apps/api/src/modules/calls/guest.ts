// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Guests of a call (D22, S15, S26): people outside the org admitted by a
// client link (target `kernel/call`, kind `join`).
//
// INVITE (a member in the call panel): a thread member of a scheduled or live
// call mints a join link for an email address, or for the one contact whose
// name matches; the link mail leaves after the commit (client-actions/mint.ts).
// The agent path is the generic `kernel__client_action_create` (kind join),
// gated like every outside mail.
//
// ADMIT (the link page): the emailed code verified, the guest gets a
// room-bound session (guest-session.ts) for this call only.
//
// JOIN / LEAVE (the guest's session): a join re-reads the link (open, not
// withdrawn) and the call (scheduled or live), refuses a denied identity, and
// mints a 60 s LiveKit token for `guest:<linkId>` with microphone and camera
// only (tokens.ts). A guest never starts a scheduled call: until a member's
// first join makes it active, the guest's join answers 409 call_not_started
// (the page waits), and a guest's leave never ends a call a member is in.
//
// WITHDRAW: revoking the link (any path) runs the kernel target's step
// (client-actions/targets.ts -> guest-target.ts -> removal.ts): denied list,
// permissions off, removed from the room; /join never mints for it again.
import { and, sql as drizzleSql, eq } from "drizzle-orm"
import type { PrivilegedDb } from "~/db"
import { extractRows } from "~/db"
import { withPrivilegedDb } from "~/db/privileged"
import { withRlsContext } from "~/db/rls"
import { type Call, callParticipants, calls, clientActions } from "~/db/schema/kernel"
import { schemaRef } from "~/db/schema-ref"
import { env } from "~/lib/env"
import { redis } from "~/lib/redis"
import { checkRateLimit } from "~/middleware/rate-limiter"
import { type GuestSessionClaims, mintGuestSession } from "~/modules/calls/guest-session"
import {
  callStateForGuests,
  guestSessionOpen,
  guestSpeakerName,
  joinLinkDaysNeeded,
  readCallForGuests,
} from "~/modules/calls/guest-target"
import { markOutAndMaybeEnd } from "~/modules/calls/removal"
import {
  afterEnd,
  assertAvailable,
  CallError,
  type CallsDeps,
  type CallView,
  callsDeps,
  callView,
  isLive,
  loadThread,
  lockCall,
  memberOf,
  queueCallUpdated,
} from "~/modules/calls/service"
import { guestIdentity, mintCallToken } from "~/modules/calls/tokens"
import { maskEmail } from "~/modules/client-actions/mail"
import {
  ClientActionError,
  type EXPIRY_DAYS,
  mintClientAction,
  revokeClientAction,
} from "~/modules/client-actions/mint"
import { loadEffectivePermissions } from "~/modules/permissions/permissions"

const K = () => drizzleSql.raw(schemaRef("kernel"))

// ---------------------------------------------------------------------------
// Invite, list, withdraw (members).
// ---------------------------------------------------------------------------

export interface GuestLink {
  id: string
  name: string
  email: string
  state: "invited" | "admitted" | "in_call" | "left" | "withdrawn"
  /** The inviter asked that the guest be emailed the summary and transcript after the call (D66). */
  emailAfterCall: boolean
}

/**
 * Tell every device in the call that its guests changed (an invite, a withdrawal): the call
 * panel reads the list again, and with it who will be emailed the summary and transcript.
 */
export async function announceGuestsChanged(
  tx: PrivilegedDb,
  call: Call,
  actorUserId: string | null,
): Promise<void> {
  await queueCallUpdated(tx, call, actorUserId, { guestsChanged: true })
}

/** The call, held for a member of its thread; scheduled or live, else 409. */
async function memberCall(
  tx: PrivilegedDb,
  input: { orgId: string; userId: string; callId: string },
): Promise<Call> {
  const [call] = await tx
    .select()
    .from(calls)
    .where(and(eq(calls.id, input.callId), eq(calls.orgId, input.orgId)))
    .limit(1)
  if (!call) throw new CallError(404, "call_not_found", "Call not found")
  memberOf(await loadThread(tx, input.orgId, call.threadId), input.userId)
  return call
}

/** A link lives 7, 14 or 30 days, covering a scheduled call's day; the call's end ends it sooner. */
export function linkDaysFor(
  call: Pick<Call, "scheduledAt">,
  nowMs: number,
): (typeof EXPIRY_DAYS)[number] {
  const days = joinLinkDaysNeeded(call.scheduledAt, nowMs)
  if (days === null) {
    // No link would still work on the day (m3): say so rather than send a dead one.
    throw new CallError(
      422,
      "meeting_too_far",
      "The meeting is more than 29 days away and an invitation lasts at most 30 days: invite closer to the date",
    )
  }
  return days
}

/** The caller's own read of the org: their scopes, under RLS (never the privileged connection). */
async function asCaller<T>(
  orgId: string,
  userId: string,
  fn: (tx: Parameters<Parameters<typeof withRlsContext>[1]>[0]) => Promise<T>,
): Promise<T> {
  const perms = await withPrivilegedDb(orgId, "calls:guest-perms", (tx) =>
    loadEffectivePermissions(tx, userId, orgId),
  )
  return withRlsContext(
    {
      actorType: "user",
      userId,
      orgId,
      scopes: perms.scopes,
      dimensionGrants: perms.dimensionGrants,
    },
    fn,
  )
}

/**
 * The contact an Invite field's text names: an address as typed, or the one contact by name
 * that the CALLER can read (M3): the lookup runs under their RLS, so another person's private
 * contact is never found, and its address never comes back.
 */
async function resolveGuest(
  orgId: string,
  userId: string,
  query: string,
): Promise<{ email: string | null; contactId: string | null }> {
  const q = query.trim()
  if (q.includes("@")) return { email: q.toLowerCase(), contactId: null }
  const rows = await asCaller(orgId, userId, async (tx) =>
    extractRows<{ id: string }>(
      await tx.execute(drizzleSql`
        SELECT id FROM ${K()}.contacts
         WHERE org_id = ${orgId} AND email IS NOT NULL AND lower(name) = lower(${q})
         LIMIT 2
      `),
    ),
  )
  if (rows.length !== 1) {
    throw new CallError(
      422,
      rows.length === 0 ? "guest_not_found" : "guest_ambiguous",
      rows.length === 0
        ? "No contact with that name has an email address: type their email"
        : "Several contacts have that name: type their email",
    )
  }
  return { email: null, contactId: rows[0]?.id ?? null }
}

/** Outside mail from the call panel, per member (m6): a click is the approval, not a volume. */
export const GUEST_INVITE_LIMIT = { limit: 20, windowSeconds: 60 * 60 } as const

export async function inviteGuest(
  input: {
    orgId: string
    userId: string
    callId: string
    query: string
    name?: string | null
    /** D66: email them the summary and transcript after the call (off unless ticked). */
    emailAfterCall?: boolean
  },
  deps: CallsDeps = callsDeps(),
): Promise<{
  id: string
  deduped: boolean
  mailed: boolean
  name: string
  email: string
  emailAfterCall: boolean
}> {
  await assertAvailable(deps, input.orgId)
  const call = await withPrivilegedDb(input.orgId, "calls:guest-invite", async (tx) => {
    const call = await memberCall(tx, input)
    if (callStateForGuests(call) === "ended") {
      throw new CallError(409, "call_ended", "This call has ended")
    }
    return call
  })
  const who = await resolveGuest(input.orgId, input.userId, input.query)
  const limited = await checkRateLimit(redis, [
    {
      identifier: `call-guest-invite:${input.orgId}:${input.userId}`,
      limit: GUEST_INVITE_LIMIT.limit,
      windowSeconds: GUEST_INVITE_LIMIT.windowSeconds,
    },
  ])
  if (!limited.allowed) {
    throw new CallError(429, "rate_limited", "Too many invitations from you: try again later")
  }
  try {
    const made = await mintClientAction({
      orgId: input.orgId,
      kind: "join",
      targetApp: "kernel",
      targetType: "call",
      targetId: call.id,
      contactId: who.contactId,
      invitedEmail: who.email,
      invitedName: input.name ?? null,
      expiresInDays: linkDaysFor(call, deps.now()),
      createdByUserId: input.userId,
      // The member's own click in the call panel is the approval (D45).
      approvedByUserId: input.userId,
    })
    // The option is kept on the link. Ticked again on an open link, it is asked from then on;
    // an invite again without it leaves an earlier ask as it was.
    const emailAfterCall = await withPrivilegedDb(
      input.orgId,
      "calls:guest-invite-mail-option",
      async (tx) => {
        const [link] = input.emailAfterCall
          ? await tx
              .update(clientActions)
              .set({
                afterCallMailRequestedAt: drizzleSql`coalesce(${clientActions.afterCallMailRequestedAt}, now())`,
              })
              .where(and(eq(clientActions.id, made.id), eq(clientActions.orgId, input.orgId)))
              .returning({ at: clientActions.afterCallMailRequestedAt })
          : await tx
              .select({ at: clientActions.afterCallMailRequestedAt })
              .from(clientActions)
              .where(and(eq(clientActions.id, made.id), eq(clientActions.orgId, input.orgId)))
              .limit(1)
        await announceGuestsChanged(tx, call, input.userId)
        return link?.at != null
      },
    )
    return {
      id: made.id,
      deduped: made.deduped,
      mailed: made.mailQueued,
      name: made.invitedName,
      email: made.invitedEmail,
      emailAfterCall,
    }
  } catch (err) {
    if (err instanceof ClientActionError) {
      throw new CallError(
        err.status === 503 ? 503 : err.status === 404 ? 404 : 409,
        err.code.toLowerCase(),
        err.message,
      )
    }
    throw err
  }
}

export async function listGuests(input: {
  orgId: string
  userId: string
  callId: string
}): Promise<GuestLink[]> {
  const rows = await withPrivilegedDb(input.orgId, "calls:guest-list", async (tx) => {
    await memberCall(tx, input)
    return extractRows<{
      id: string
      name: string
      typed_name: string | null
      email: string
      contact_id: string | null
      created_by_user_id: string | null
      revoked: boolean
      verified: boolean
      joined: boolean
      in_call: boolean
      email_after_call: boolean
    }>(
      await tx.execute(drizzleSql`
        SELECT a.id, a.invited_name AS name, a.typed_name, a.invited_email AS email,
               a.contact_id, a.created_by_user_id,
               (a.revoked_at IS NOT NULL) AS revoked,
               (a.code_verified_at IS NOT NULL) AS verified,
               (p.joined_at IS NOT NULL) AS joined,
               (p.joined_at IS NOT NULL AND p.left_at IS NULL) AS in_call,
               (a.after_call_mail_requested_at IS NOT NULL) AS email_after_call
          FROM ${K()}.client_actions a
          LEFT JOIN ${K()}.call_participants p
            ON p.client_action_id = a.id AND p.call_id = a.target_id
         WHERE a.org_id = ${input.orgId} AND a.target_app = 'kernel' AND a.target_type = 'call'
           AND a.target_id = ${input.callId} AND a.kind = 'join'
         ORDER BY a.created_at
      `),
    )
  })
  // A guest invited from a contact shows its address only to whoever can read that contact
  // (M3): the inviter, or a member the contact is shared with. Anyone else sees it masked.
  const theirs = [
    ...new Set(
      rows
        .filter((r) => r.contact_id && r.created_by_user_id !== input.userId)
        .map((r) => r.contact_id as string),
    ),
  ]
  const readable = new Set(
    theirs.length === 0
      ? []
      : await asCaller(input.orgId, input.userId, async (tx) =>
          extractRows<{ id: string }>(
            await tx.execute(drizzleSql`
              SELECT id FROM ${K()}.contacts
               WHERE org_id = ${input.orgId}
                 AND id IN (${drizzleSql.join(
                   theirs.map((id) => drizzleSql`${id}::uuid`),
                   drizzleSql`, `,
                 )})
            `),
          ).map((r) => r.id),
        ),
  )
  return rows.map((r) => ({
    id: r.id,
    name: r.typed_name || r.name,
    email:
      r.contact_id && r.created_by_user_id !== input.userId && !readable.has(r.contact_id)
        ? maskEmail(r.email)
        : r.email,
    state: r.revoked
      ? "withdrawn"
      : r.in_call
        ? "in_call"
        : r.joined
          ? "left"
          : r.verified
            ? "admitted"
            : "invited",
    emailAfterCall: r.email_after_call,
  }))
}

/** A member withdraws a guest's link: it dies, and the guest is out of the room (S26). */
export async function withdrawGuest(input: {
  orgId: string
  userId: string
  callId: string
  actionId: string
}): Promise<{ withdrawn: boolean }> {
  await withPrivilegedDb(input.orgId, "calls:guest-withdraw-check", async (tx) => {
    await memberCall(tx, input)
    const [link] = await tx
      .select({ id: clientActions.id })
      .from(clientActions)
      .where(
        and(
          eq(clientActions.id, input.actionId),
          eq(clientActions.orgId, input.orgId),
          eq(clientActions.targetApp, "kernel"),
          eq(clientActions.targetType, "call"),
          eq(clientActions.targetId, input.callId),
        ),
      )
      .limit(1)
    if (!link) throw new CallError(404, "guest_not_found", "No such guest in this call")
  })
  // The revoke's own after-step (targets.ts) takes the guest out of the room.
  const r = await revokeClientAction({
    orgId: input.orgId,
    id: input.actionId,
    reason: "withdrawn",
    byUserId: input.userId,
  })
  return { withdrawn: r.revoked }
}

// ---------------------------------------------------------------------------
// Admit (the link page) and the guest's own session.
// ---------------------------------------------------------------------------

/** After a good code: the room-bound session for this link's call, or why not. */
export async function admitGuest(row: {
  id: string
  org_id: string
  target_id: string
}): Promise<
  { ok: true; session: string; callId: string; scheduled: boolean } | { ok: false; ended: true }
> {
  const call = await withPrivilegedDb(row.org_id, "calls:guest-admit", async (tx) => {
    const [c] = await tx
      .select()
      .from(calls)
      .where(and(eq(calls.id, row.target_id), eq(calls.orgId, row.org_id)))
      .limit(1)
    return c ?? null
  })
  if (!call || callStateForGuests(call) === "ended") return { ok: false, ended: true }
  return {
    ok: true,
    callId: call.id,
    scheduled: call.status === "scheduled",
    session: mintGuestSession(env.JWT_SECRET, {
      orgId: row.org_id,
      callId: call.id,
      actionId: row.id,
    }),
  }
}

interface GuestLinkRow {
  id: string
  revokedAt: Date | null
  expiresAt: Date
  typedName: string | null
  invitedName: string
  createdByUserId: string | null
}

/**
 * The guest session still holds: its link is the call's own, not withdrawn, not expired, and
 * the call is scheduled, live or ended less than 5 minutes ago. Else 403 / 410.
 */
async function heldSession(
  tx: PrivilegedDb,
  claims: GuestSessionClaims,
  nowMs: number,
  lock = true,
): Promise<{ call: Call; link: GuestLinkRow }> {
  const [link] = await tx
    .select({
      id: clientActions.id,
      revokedAt: clientActions.revokedAt,
      expiresAt: clientActions.expiresAt,
      typedName: clientActions.typedName,
      invitedName: clientActions.invitedName,
      createdByUserId: clientActions.createdByUserId,
    })
    .from(clientActions)
    .where(
      and(
        eq(clientActions.id, claims.actionId),
        eq(clientActions.orgId, claims.orgId),
        eq(clientActions.kind, "join"),
        eq(clientActions.targetApp, "kernel"),
        eq(clientActions.targetType, "call"),
        eq(clientActions.targetId, claims.callId),
      ),
    )
    .limit(1)
  if (!link || link.revokedAt || link.expiresAt.getTime() <= nowMs) {
    throw new CallError(403, "guest_link_closed", "This invitation was withdrawn")
  }
  const call = lock
    ? await lockCall(tx, claims.orgId, claims.callId)
    : await readCallForGuests(tx, claims.orgId, claims.callId)
  if (!call || !guestSessionOpen(call, nowMs)) {
    throw new CallError(410, "call_ended", "This call has ended")
  }
  return { call, link }
}

/** A guest's chunk is taken only while the session holds: the link not withdrawn (m7). */
export async function assertGuestSessionHeld(
  claims: GuestSessionClaims,
  nowMs: number = Date.now(),
): Promise<void> {
  await withPrivilegedDb(claims.orgId, "calls:guest-held", (tx) =>
    heldSession(tx, claims, nowMs, false),
  )
}

export interface GuestJoinGrant {
  call: Pick<CallView, "id" | "status" | "transcription" | "transcriptionOffAt">
  token: string
  url: string
  identity: string
  name: string
  serverNowMs: number
}

export async function guestJoin(
  claims: GuestSessionClaims,
  deps: CallsDeps = callsDeps(),
): Promise<GuestJoinGrant> {
  await assertAvailable(deps, claims.orgId)
  const identity = guestIdentity(claims.actionId)
  if (await deps.isDenied(claims.callId, identity)) {
    throw new CallError(403, "removed_from_call", "You were removed from this call")
  }
  const outcome = await withPrivilegedDb(claims.orgId, "calls:guest-join", async (tx) => {
    const { call, link } = await heldSession(tx, claims, deps.now())
    if (callStateForGuests(call) === "ended") {
      throw new CallError(410, "call_ended", "This call has ended")
    }
    // A guest never starts a meeting (M2): until a member's first join makes it active, the
    // guest waits ("the meeting has not started"), and nothing about the call moves.
    if (call.status === "scheduled") {
      throw new CallError(409, "call_not_started", "The meeting has not started yet")
    }
    await tx
      .insert(callParticipants)
      .values({
        orgId: call.orgId,
        callId: call.id,
        clientActionId: link.id,
        identity,
        deviceId: "guest",
        // Joined once the media server says so (webhook.ts), as for members.
        joinedAt: null,
      })
      .onConflictDoUpdate({
        target: [callParticipants.callId, callParticipants.identity],
        set: { joinedAt: null, leftAt: null, finalSeq: null },
      })
    // guestsChanged: the panels read the guests again (the name they typed, D66).
    await queueCallUpdated(tx, call, null, { joinedGuestId: link.id, guestsChanged: true })
    return { call, name: link.typedName || link.invitedName }
  })
  const config = deps.config()
  if (!config)
    throw new CallError(503, "calls_unavailable", "Calls are unavailable (not_configured)")
  const token = await mintCallToken(config, {
    callId: outcome.call.id,
    identity,
    userId: null,
    // Every member's tile shows a guest as one, whatever name they typed (M4): native clients
    // read this name as it is.
    name: guestSpeakerName(outcome.name),
    guest: true,
  })
  const v = callView(outcome.call)
  return {
    call: {
      id: v.id,
      status: v.status,
      transcription: v.transcription,
      transcriptionOffAt: v.transcriptionOffAt,
    },
    token,
    url: config.publicUrl,
    identity,
    name: outcome.name,
    serverNowMs: deps.now(),
  }
}

export async function guestLeave(
  claims: GuestSessionClaims,
  finalSeq: number | null,
  deps: CallsDeps = callsDeps(),
): Promise<{ left: boolean; callEnded: boolean }> {
  const identity = guestIdentity(claims.actionId)
  const out = await withPrivilegedDb(claims.orgId, "calls:guest-leave", async (tx) => {
    // A leave works after a withdrawal or the call's end too: it only marks the guest out.
    const left = await tx
      .update(callParticipants)
      .set({
        leftAt: drizzleSql`COALESCE(${callParticipants.leftAt}, now())`,
        ...(typeof finalSeq === "number"
          ? { finalSeq: drizzleSql`COALESCE(${callParticipants.finalSeq}, ${finalSeq})` }
          : {}),
      })
      .where(
        and(
          eq(callParticipants.callId, claims.callId),
          eq(callParticipants.orgId, claims.orgId),
          eq(callParticipants.identity, identity),
          eq(callParticipants.clientActionId, claims.actionId),
        ),
      )
      .returning({ id: callParticipants.id })
    if (left.length === 0) return { left: false, ended: false, cancelled: [] as string[] }
    // A guest's leave ends the call only when no member is left in it, not even one whose
    // connection is still on its way (M2; the 10-minute idle sweep ends an empty call).
    const ended = await markOutAndMaybeEnd(tx, claims.orgId, claims.callId, [identity], {
      byGuest: true,
    })
    if (!ended.ended) {
      const call = await lockCall(tx, claims.orgId, claims.callId)
      if (call && isLive(call))
        await queueCallUpdated(tx, call, null, { leftGuestId: claims.actionId })
    }
    return { left: true, ...ended }
  })
  if (out.ended) await afterEnd(deps, claims.orgId, claims.callId, out.cancelled)
  return { left: out.left, callEnded: out.ended }
}
