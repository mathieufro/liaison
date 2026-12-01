// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for calls (routes.ts, chunk-routes.ts): the phone
// call engines start, join, ring, leave and upload transcript chunks through
// these routes. The request schemas live here and the route files validate
// with them, so the contract and the validation are one definition
// (lib/native-contract.ts). Under NODE_ENV=test every answer of these routes
// is checked against the response declared here.
import { z } from "zod"
import { CALL_RING_STATES, CALL_STATUSES } from "~/db/schema/kernel"
import { registerNativeRoute } from "~/lib/native-contract"
import { DEVICE_ID_PATTERN } from "~/modules/calls/tokens"
import type { CALL_CHUNK_AUDIO_TYPES } from "~/modules/voice/transcribe-service"

/** The largest transcript chunk a device uploads (the generic /api body cap is 1 MiB). */
export const CALL_CHUNK_MAX_BYTES = 2 * 1024 * 1024

export const CALLS_UNAVAILABLE_REASONS = [
  "not_configured",
  "needs_tls",
  "media_server_unhealthy",
  "health_unknown",
  "disabled_by_admin",
] as const

export const TRANSCRIPTION_UNAVAILABLE_REASONS = [
  "off_by_default",
  "no_transcription_model",
  "knowledge_app_off",
] as const

const CHUNK_CONTENT_TYPES = [
  "audio/webm",
  "audio/mp4",
] as const satisfies readonly (typeof CALL_CHUNK_AUDIO_TYPES)[number][]

// ---------------------------------------------------------------------------
// Requests.
// ---------------------------------------------------------------------------

const deviceId = z.string().regex(DEVICE_ID_PATTERN)
const uuid = z.string().uuid()

export const callStartSchema = z.object({ deviceId, ring: z.array(uuid).max(50).optional() })
export const callJoinSchema = z.object({ deviceId })
export const callLeaveSchema = z.object({
  deviceId,
  finalSeq: z.number().int().min(-1).optional(),
})
export const callRingSchema = z.object({ userIds: z.array(uuid).min(1).max(50) })
export const callPatchSchema = z.object({ transcription: z.literal(false) })
/** The call panel's Invite field: an address, or the name of a contact with one. */
export const guestInviteSchema = z.object({
  query: z.string().trim().min(1).max(320),
  name: z.string().trim().min(1).max(200).optional(),
})
export const followupApplySchema = z.object({ projectId: uuid.optional() }).strict()
export const callBeaconSchema = z.object({
  leaveToken: z.string().min(10).max(2048),
  finalSeq: z.number().int().min(-1).optional(),
})
export const callSettingsSchema = z
  .object({ enabled: z.boolean().optional(), transcriptionDefault: z.boolean().optional() })
  .refine((b) => b.enabled !== undefined || b.transcriptionDefault !== undefined, {
    message: "Nothing to change",
  })

const callIdParam = z.object({ id: z.guid() })

// ---------------------------------------------------------------------------
// Answers.
// ---------------------------------------------------------------------------

const isoTime = z.string().min(1)

const callView = z.object({
  id: z.guid(),
  threadId: z.guid(),
  status: z.enum(CALL_STATUSES),
  startedBy: z.guid().nullable(),
  startedAt: isoTime.nullable(),
  endedAt: isoTime.nullable(),
  transcription: z.boolean(),
  transcriptionOffAt: isoTime.nullable(),
})

const joinGrant = z.object({
  call: callView,
  /** The media server's room token; it admits a first connect for 60 s. */
  token: z.string().min(1),
  /** The media server's signalling URL. */
  url: z.string().min(1),
  /** This device's identity in the room (`<userId>:<deviceId>`). */
  identity: z.string().min(1),
  /** The server's clock, for the chunks' x-call-captured-at. */
  serverNowMs: z.number().int(),
  /** Authenticates POST /api/call-beacon/leave, which carries no bearer. */
  leaveToken: z.string().min(1),
})

const leftAnswer = z.object({ left: z.boolean(), callEnded: z.boolean() })

const capabilityView = z.object({
  available: z.boolean(),
  reason: z.enum(CALLS_UNAVAILABLE_REASONS).nullable(),
  /** The media server probe's own reason when it failed. */
  healthReason: z.string().nullable(),
  transcription: z.object({
    available: z.boolean(),
    reasons: z.array(z.enum(TRANSCRIPTION_UNAVAILABLE_REASONS)),
  }),
  ringing: z.object({ apns: z.boolean(), fcm: z.boolean() }),
  settings: z.object({ enabled: z.boolean(), transcriptionDefault: z.boolean() }),
})

const followupView = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("task"),
    n: z.number().int().min(0),
    title: z.string(),
    description: z.string().optional(),
    /** The task a click made from it, once. */
    appliedTaskId: z.string().optional(),
  }),
  z.object({
    kind: z.literal("email"),
    n: z.number().int().min(0),
    to: z.array(z.string()).optional(),
    subject: z.string(),
    body: z.string(),
    appliedTaskId: z.string().optional(),
  }),
])

// ---------------------------------------------------------------------------
// Routes.
// ---------------------------------------------------------------------------

registerNativeRoute({
  method: "POST",
  path: "/api/threads/:threadId/calls",
  operationId: "startCall",
  summary:
    "Start a call in a conversation, or join the one already live there (200). Rings the other member, or the listed members of a group.",
  auth: "bearer",
  pathParams: z.object({ threadId: z.guid() }),
  requestBody: callStartSchema,
  status: [201, 200],
  response: joinGrant.extend({ created: z.boolean() }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/calls/capability",
  operationId: "getCallsCapability",
  summary: "Whether this organisation can call right now, and whether calls are transcribed.",
  auth: "bearer",
  response: z.object({
    available: z.boolean(),
    reason: z.enum(CALLS_UNAVAILABLE_REASONS).nullable(),
    transcription: z.boolean(),
  }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/calls/:id",
  operationId: "getCall",
  summary: "A call of a conversation the caller is a member of.",
  auth: "bearer",
  pathParams: callIdParam,
  response: callView,
})

registerNativeRoute({
  method: "PATCH",
  path: "/api/calls/:id",
  operationId: "stopCallTranscription",
  summary: "Switch the call's transcription off for everyone (it cannot be switched back on).",
  auth: "bearer",
  pathParams: callIdParam,
  requestBody: callPatchSchema,
  response: callView,
})

registerNativeRoute({
  method: "POST",
  path: "/api/calls/:id/join",
  operationId: "joinCall",
  summary:
    "Join a call from this device; answers the caller's ring, and stops it on their other devices.",
  auth: "bearer",
  pathParams: callIdParam,
  requestBody: callJoinSchema,
  response: joinGrant,
})

registerNativeRoute({
  method: "POST",
  path: "/api/calls/:id/decline",
  operationId: "declineCall",
  summary: "Decline the caller's ring. A 1:1 call nobody else answers ends as declined.",
  auth: "bearer",
  pathParams: callIdParam,
  response: z.object({ declined: z.boolean(), callEnded: z.boolean() }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/calls/:id/leave",
  operationId: "leaveCall",
  summary:
    "Leave the call from this device. finalSeq is the last transcript chunk it sent (-1: none). The last one out ends the call.",
  auth: "bearer",
  pathParams: callIdParam,
  requestBody: callLeaveSchema,
  response: leftAnswer,
})

registerNativeRoute({
  method: "POST",
  path: "/api/calls/:id/end",
  operationId: "endCall",
  summary: "End the call for everyone (only the person who started it).",
  auth: "bearer",
  pathParams: callIdParam,
  response: z.object({ ended: z.boolean() }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/calls/:id/ring",
  operationId: "ringCallMembers",
  summary: "Ring members of the conversation into the call; people already in it are skipped.",
  auth: "bearer",
  pathParams: callIdParam,
  requestBody: callRingSchema,
  response: z.object({ rung: z.array(z.guid()) }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/calls/:id/ring",
  operationId: "getMyCallRing",
  summary:
    "The caller's own ring of the call (the phone polls it while it rings); 404 when not rung.",
  auth: "bearer",
  pathParams: callIdParam,
  response: z.object({
    state: z.enum(CALL_RING_STATES),
    expiresAt: isoTime,
    callStatus: z.enum(CALL_STATUSES),
  }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/calls/:id/chunks",
  operationId: "uploadCallChunk",
  summary:
    "Upload one transcript audio chunk of this device's microphone. A repeated seq answers 200 and stores nothing.",
  auth: "bearer",
  pathParams: callIdParam,
  headers: z.object({
    "x-call-device": deviceId,
    "x-call-seq": z.string().regex(/^\d{1,10}$/),
    "x-call-captured-at": z.string().regex(/^\d{1,15}$/),
    "x-call-duration-ms": z.string().regex(/^\d{1,15}$/),
    "x-call-final": z.enum(["1", "0", "true", "false"]).optional(),
  }),
  requestBody: { contentType: CHUNK_CONTENT_TYPES, maxBytes: CALL_CHUNK_MAX_BYTES },
  status: [201, 200],
  response: z.object({ seq: z.number().int().min(0), stored: z.boolean() }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/calls/:id/summary",
  operationId: "getCallSummary",
  summary: "The call's summary and suggested follow-ups, for the people who were in it.",
  auth: "bearer",
  pathParams: callIdParam,
  response: z.object({
    callId: z.guid(),
    threadId: z.guid(),
    summary: z.object({ text: z.string(), points: z.array(z.string()), capped: z.boolean() }),
    followups: z.array(followupView),
    /** The call document; a member without Knowledge read cannot open it. */
    documentId: z.guid().nullable(),
  }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/calls/:id/transcript",
  operationId: "getCallTranscript",
  summary: "The call's transcript lines, for the people who were in it.",
  auth: "bearer",
  pathParams: callIdParam,
  response: z.object({
    callId: z.guid(),
    threadId: z.guid(),
    startedAt: isoTime.nullable(),
    lines: z.array(
      z.object({
        /** Null for a guest. */
        userId: z.guid().nullable(),
        speaker: z.string(),
        guest: z.boolean(),
        offsetMs: z.number().int(),
        at: isoTime,
        text: z.string(),
      }),
    ),
  }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/calls/:id/followups/:n/apply",
  operationId: "applyCallFollowup",
  summary:
    "Make the n-th follow-up real: a task is created as the caller (201; a second click answers the first task, 200), an email answers its draft.",
  auth: "bearer",
  pathParams: callIdParam.extend({ n: z.number().int().min(0).max(19) }),
  requestBody: followupApplySchema,
  status: [201, 200],
  response: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("task"), taskId: z.string().min(1), created: z.boolean() }),
    z.object({
      kind: z.literal("email"),
      draft: z.object({ to: z.array(z.string()), subject: z.string(), body: z.string() }),
    }),
  ]),
})

registerNativeRoute({
  method: "POST",
  path: "/api/calls/:id/summary/share",
  operationId: "shareCallSummary",
  summary: "Post the call's summary in its conversation as the caller's own message.",
  auth: "bearer",
  pathParams: callIdParam,
  status: 201,
  response: z.object({ messageId: z.guid() }),
})

const guestLinkView = z.object({
  /** The join link's id (the path's :linkId to withdraw it). */
  id: z.guid(),
  name: z.string(),
  /** Masked when the guest came from a contact the caller cannot read. */
  email: z.string(),
  state: z.enum(["invited", "admitted", "in_call", "left", "withdrawn"]),
})

registerNativeRoute({
  method: "POST",
  path: "/api/calls/:id/guests",
  operationId: "inviteCallGuest",
  summary:
    "Invite an outside person into a scheduled or live call by address or contact name: a join link is mailed (201); an open link for that address answers 200.",
  auth: "bearer",
  pathParams: callIdParam,
  requestBody: guestInviteSchema,
  status: [201, 200],
  response: z.object({
    id: z.guid(),
    deduped: z.boolean(),
    mailed: z.boolean(),
    name: z.string(),
    email: z.string(),
  }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/calls/:id/guests",
  operationId: "listCallGuests",
  summary:
    "The call's invited guests and where each one is (invited, admitted, in the call, left, withdrawn).",
  auth: "bearer",
  pathParams: callIdParam,
  response: z.array(guestLinkView),
})

registerNativeRoute({
  method: "DELETE",
  path: "/api/calls/:id/guests/:linkId",
  operationId: "withdrawCallGuest",
  summary: "Withdraw a guest's join link: it stops opening and the guest is taken out of the call.",
  auth: "bearer",
  pathParams: callIdParam.extend({ linkId: z.guid() }),
  response: z.object({ withdrawn: z.boolean() }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/call-beacon/leave",
  operationId: "leaveCallByBeacon",
  summary:
    "Leave a call with the leave token start or join answered, when no bearer can be sent (a closing page, an app being killed). The body may be sent as text/plain.",
  auth: "none",
  requestBody: callBeaconSchema,
  response: leftAnswer,
})

registerNativeRoute({
  method: "GET",
  path: "/api/settings/calls",
  operationId: "getCallSettings",
  summary:
    "Settings > Calls (admins): whether calls work, why not, transcription, phone ringing and the settings.",
  auth: "bearer",
  response: capabilityView,
})

registerNativeRoute({
  method: "PATCH",
  path: "/api/settings/calls",
  operationId: "updateCallSettings",
  summary: "Change the organisation's call settings (admins).",
  auth: "bearer",
  requestBody: callSettingsSchema,
  response: capabilityView,
})
