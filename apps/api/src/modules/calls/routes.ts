// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Calls REST (spec C3, session auth; each route re-checks thread membership
// and that the caller is active in the service):
//
//   POST  /api/threads/:threadId/calls   {deviceId, ring?}  start (or join the live call)
//   GET   /api/calls/capability                             may this org call right now
//   GET   /api/calls/:id                                    the call (thread members)
//   POST  /api/calls/:id/join            {deviceId}         token; answers the caller's ring
//   POST  /api/calls/:id/decline                            declines the caller's ring
//   POST  /api/calls/:id/leave           {deviceId, finalSeq?}
//   POST  /api/calls/:id/end                                the starter ends it for everyone
//   POST  /api/calls/:id/ring            {userIds}          "Ring…" (people in the call)
//   GET   /api/calls/:id/ring                               the caller's own ring (phone poll, D18)
//   PATCH /api/calls/:id                 {transcription: false}
//   GET   /api/calls/:id/summary                            summary + follow-ups (call members, D16)
//   GET   /api/calls/:id/transcript                         the transcript's lines (call members, D38)
//   POST  /api/calls/:id/followups/:n/apply {projectId?}    make a follow-up real (call members, D25)
//   POST  /api/calls/:id/summary/share                      post the summary as my message
//   POST  /api/calls/:id/guests          {query, name?}     invite a guest by email or contact name (D22)
//   GET   /api/calls/:id/guests                             the call's guest links and where each stands
//   DELETE /api/calls/:id/guests/:linkId                    withdraw: link dead, guest out of the room (S26)
//   POST  /api/call-beacon/leave         {leaveToken, finalSeq?}  sendBeacon at page close, no bearer
//   GET   /api/settings/calls                               capability, reasons, settings  (kernel:org:admin)
//   PATCH /api/settings/calls            {enabled?, transcriptionDefault?}  (kernel:org:admin)
import { Hono } from "hono"
import { z } from "zod"
import type { AppEnv } from "~/app"
import { env } from "~/lib/env"
import { withRequestRls } from "~/lib/request-rls"
import { success } from "~/lib/response"
import { zValidator } from "~/lib/validate"
import { requireScope } from "~/middleware/require-scope"
import { restToolCall } from "~/modules/apps/rest-tool-call"
import { callsCapability } from "~/modules/calls/capability"
import {
  applyFollowup,
  readCallSummary,
  readCallTranscript,
  sharedSummaryText,
} from "~/modules/calls/content"
import { inviteGuest, listGuests, withdrawGuest } from "~/modules/calls/guest"
import {
  callBeaconSchema,
  callJoinSchema,
  callLeaveSchema,
  callPatchSchema,
  callRingSchema,
  callSettingsSchema,
  callStartSchema,
  followupApplySchema,
  guestInviteSchema,
} from "~/modules/calls/native-contract"
import {
  CallError,
  declineCall,
  endCall,
  getMyRing,
  joinCall,
  leaveCall,
  readCallForMember,
  ringUsers,
  startCall,
  switchTranscriptionOff,
} from "~/modules/calls/service"
import { writeCallSettings } from "~/modules/calls/settings"
import { memberIdentity, verifyLeaveToken } from "~/modules/calls/tokens"
import { sendMessage } from "~/modules/threads/message"

const uuid = z.string().uuid()
const followupIndex = z.coerce.number().int().min(0).max(19)

const actor = (c: { get: (k: "orgId" | "userId") => string }, callId: string) => ({
  orgId: c.get("orgId"),
  userId: c.get("userId"),
  callId,
})

/** Mounted on /api/threads beside the thread routes. */
export const threadCallRoutes = new Hono<AppEnv>().post(
  "/:threadId/calls",
  requireScope("kernel:threads:write"),
  zValidator("json", callStartSchema),
  async (c) => {
    const threadId = uuid.safeParse(c.req.param("threadId"))
    if (!threadId.success) throw new CallError(404, "thread_not_found", "Conversation not found")
    const body = c.req.valid("json")
    const result = await startCall({
      orgId: c.get("orgId"),
      userId: c.get("userId"),
      threadId: threadId.data,
      deviceId: body.deviceId,
      ring: body.ring,
    })
    return success(c, result, undefined, result.created ? 201 : 200)
  },
)

function callIdOf(raw: string): string {
  const parsed = uuid.safeParse(raw)
  if (!parsed.success) throw new CallError(404, "call_not_found", "Call not found")
  return parsed.data
}

/** Mounted on /api/calls. */
export const callRoutes = new Hono<AppEnv>()
  .get("/capability", async (c) => {
    const cap = await callsCapability(c.get("orgId"))
    return success(c, {
      available: cap.available,
      reason: cap.reason,
      transcription: cap.transcription.available,
    })
  })
  .get("/:id", requireScope("kernel:threads:read"), async (c) =>
    success(c, await readCallForMember(actor(c, callIdOf(c.req.param("id"))))),
  )
  .post(
    "/:id/join",
    requireScope("kernel:threads:write"),
    zValidator("json", callJoinSchema),
    async (c) =>
      success(
        c,
        await joinCall({
          ...actor(c, callIdOf(c.req.param("id"))),
          deviceId: c.req.valid("json").deviceId,
        }),
      ),
  )
  .post("/:id/decline", requireScope("kernel:threads:write"), async (c) =>
    success(c, await declineCall(actor(c, callIdOf(c.req.param("id"))))),
  )
  .post(
    "/:id/leave",
    requireScope("kernel:threads:write"),
    zValidator("json", callLeaveSchema),
    async (c) => {
      const body = c.req.valid("json")
      return success(
        c,
        await leaveCall({
          ...actor(c, callIdOf(c.req.param("id"))),
          identity: memberIdentity(c.get("userId"), body.deviceId),
          finalSeq: body.finalSeq ?? null,
        }),
      )
    },
  )
  .post("/:id/end", requireScope("kernel:threads:write"), async (c) =>
    success(c, await endCall(actor(c, callIdOf(c.req.param("id"))))),
  )
  .post(
    "/:id/ring",
    requireScope("kernel:threads:write"),
    zValidator("json", callRingSchema),
    async (c) =>
      success(
        c,
        await ringUsers({
          ...actor(c, callIdOf(c.req.param("id"))),
          userIds: c.req.valid("json").userIds,
        }),
      ),
  )
  .get("/:id/ring", requireScope("kernel:threads:read"), async (c) => {
    const ring = await getMyRing(actor(c, callIdOf(c.req.param("id"))))
    if (!ring) throw new CallError(404, "ring_not_found", "You were not rung for this call")
    return success(c, ring)
  })
  .patch(
    "/:id",
    requireScope("kernel:threads:write"),
    zValidator("json", callPatchSchema),
    async (c) => success(c, await switchTranscriptionOff(actor(c, callIdOf(c.req.param("id"))))),
  )
  .get("/:id/summary", requireScope("kernel:threads:read"), async (c) =>
    success(
      c,
      await readCallSummary(actor(c, callIdOf(c.req.param("id"))), (fn) => withRequestRls(c, fn)),
    ),
  )
  .get("/:id/transcript", requireScope("kernel:threads:read"), async (c) =>
    success(
      c,
      await readCallTranscript(actor(c, callIdOf(c.req.param("id"))), (fn) =>
        withRequestRls(c, fn),
      ),
    ),
  )
  .post(
    "/:id/followups/:n/apply",
    requireScope("kernel:threads:write"),
    zValidator("json", followupApplySchema),
    async (c) => {
      const n = followupIndex.safeParse(c.req.param("n"))
      if (!n.success) throw new CallError(404, "followup_not_found", "No such follow-up")
      const result = await applyFollowup(
        {
          ...actor(c, callIdOf(c.req.param("id"))),
          n: n.data,
          projectId: c.req.valid("json").projectId,
          call: await restToolCall(c),
        },
        (fn) => withRequestRls(c, fn),
      )
      return success(c, result, undefined, result.kind === "task" && result.created ? 201 : 200)
    },
  )
  .post(
    "/:id/guests",
    requireScope("kernel:threads:write"),
    zValidator("json", guestInviteSchema),
    async (c) => {
      const body = c.req.valid("json")
      const made = await inviteGuest({
        ...actor(c, callIdOf(c.req.param("id"))),
        query: body.query,
        name: body.name ?? null,
      })
      return success(c, made, undefined, made.deduped ? 200 : 201)
    },
  )
  .get("/:id/guests", requireScope("kernel:threads:read"), async (c) =>
    success(c, await listGuests(actor(c, callIdOf(c.req.param("id"))))),
  )
  .delete("/:id/guests/:linkId", requireScope("kernel:threads:write"), async (c) => {
    const linkId = uuid.safeParse(c.req.param("linkId"))
    if (!linkId.success) throw new CallError(404, "guest_not_found", "No such guest in this call")
    return success(
      c,
      await withdrawGuest({ ...actor(c, callIdOf(c.req.param("id"))), actionId: linkId.data }),
    )
  })
  .post("/:id/summary/share", requireScope("kernel:threads:write"), async (c) => {
    const view = await readCallSummary(actor(c, callIdOf(c.req.param("id"))), (fn) =>
      withRequestRls(c, fn),
    )
    const message = await withRequestRls(c, (tx) =>
      sendMessage(tx, {
        orgId: c.get("orgId"),
        userId: c.get("userId"),
        threadId: view.threadId,
        content: sharedSummaryText(view),
        // The member's deliberate share (D16): the whole thread reads it.
        requiredScopes: [],
      }),
    )
    if (!message) throw new CallError(404, "call_not_found", "Call not found")
    return success(c, { messageId: message.id }, undefined, 201)
  })

/**
 * Mounted on /api/call-beacon WITHOUT session auth: `navigator.sendBeacon`
 * carries no Authorization header, so the body's leave token (minted by
 * start/join, tokens.ts) is the credential. It may only mark its own identity
 * out of its own call. The body is read as text so a beacon can send it as
 * text/plain (no CORS preflight).
 */
export const callBeaconRoutes = new Hono<AppEnv>().post("/leave", async (c) => {
  let parsed: z.infer<typeof callBeaconSchema>
  try {
    parsed = callBeaconSchema.parse(JSON.parse(await c.req.text()))
  } catch {
    throw new CallError(400, "bad_beacon", "Malformed leave beacon")
  }
  const claims = verifyLeaveToken(env.JWT_SECRET, parsed.leaveToken)
  if (!claims) throw new CallError(401, "bad_leave_token", "Leave token invalid or expired")
  const result = await leaveCall({
    orgId: claims.orgId,
    userId: claims.userId,
    callId: claims.callId,
    identity: claims.identity,
    finalSeq: parsed.finalSeq ?? null,
  })
  return success(c, result)
})

/**
 * Mounted on /api/settings/calls. Admins only, both ways: the view carries the
 * media server's health probe error and the phone push setup. A member's
 * client reads `GET /api/calls/capability` instead.
 */
export const callSettingsRoutes = new Hono<AppEnv>()
  .get("/", requireScope("kernel:org:admin"), async (c) =>
    success(c, await callsCapability(c.get("orgId"))),
  )
  .patch(
    "/",
    requireScope("kernel:org:admin"),
    zValidator("json", callSettingsSchema),
    async (c) => {
      await writeCallSettings(c.get("orgId"), c.req.valid("json"))
      return success(c, await callsCapability(c.get("orgId")))
    },
  )
