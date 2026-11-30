// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Ring frames (R1-H4, D18): a ring reaches EVERY connected device of the person
// rung, read from the presence registry, not the one target the notification
// router picks (`selectNotifyTargets` chooses one browser and never a phone).
// Desktop apps also get an action notification (Answer / Decline). A cancel
// goes the same way, so answering on one device stops the others.
import { randomUUID } from "node:crypto"
import {
  wsCallRingCancelFrameSchema,
  wsCallRingFrameSchema,
  wsNotifyActionFrameSchema,
} from "@liaison/shared"
import {
  type CallRingCancelFrame,
  type ConnectionFrame,
  getWsManager,
  type NotifyPresenceEntry,
  publishConnectionFrame,
  readNotifyPresence,
} from "~/infra/websocket"
import { rootLogger } from "~/lib/logger"
import { redis } from "~/lib/redis"

const log = rootLogger.child({ module: "calls-frames" })

export interface FrameSink {
  presence(orgId: string, userId: string): Promise<NotifyPresenceEntry[]>
  send(targets: NotifyPresenceEntry[], frame: ConnectionFrame): Promise<number>
}

export const defaultFrameSink: FrameSink = {
  presence: (orgId, userId) => readNotifyPresence(redis, orgId, userId),
  async send(targets, frame) {
    if (targets.length === 0) return 0
    const manager = getWsManager()
    if (manager) return (await manager.sendNotifyEach(targets, frame)).filter(Boolean).length
    return publishConnectionFrame(redis, targets, frame)
  },
}

export interface RingFrameInput {
  orgId: string
  userId: string
  callId: string
  threadId: string
  callerId: string
  callerName: string
  expiresAt: Date
  inCallId: string | null
}

/** Ring every device of one person. Returns how many connections were addressed. */
export async function sendRingFrames(sink: FrameSink, ring: RingFrameInput): Promise<number> {
  try {
    const entries = await sink.presence(ring.orgId, ring.userId)
    // Built through the realtime contract's schema, so what is sent is what it publishes.
    const frame = wsCallRingFrameSchema.parse({
      type: "call_ring",
      callId: ring.callId,
      threadId: ring.threadId,
      callerId: ring.callerId,
      callerName: ring.callerName,
      expiresAt: ring.expiresAt.getTime(),
      inCallId: ring.inCallId,
    })
    let sent = await sink.send(entries, frame)
    const desktops = entries.filter((e) => e.kind === "desktop_app")
    if (desktops.length > 0) {
      const action = wsNotifyActionFrameSchema.parse({
        type: "notify_action",
        notifyId: randomUUID(),
        title: ring.callerName,
        body: "Incoming call",
        route: `/threads/${ring.threadId}`,
        actions: [{ id: "answer" }, { id: "decline" }],
        callId: ring.callId,
      })
      sent += await sink.send(desktops, action)
    }
    return sent
  } catch (err) {
    log.error({ err, callId: ring.callId, userId: ring.userId }, "ring frames not sent")
    return 0
  }
}

/** Stop a ring on every device of one person. */
export async function sendRingCancelFrames(
  sink: FrameSink,
  cancel: { orgId: string; userId: string; callId: string; reason: CallRingCancelFrame["reason"] },
): Promise<number> {
  try {
    const entries = await sink.presence(cancel.orgId, cancel.userId)
    const frame = wsCallRingCancelFrameSchema.parse({
      type: "call_ring_cancel",
      callId: cancel.callId,
      reason: cancel.reason,
    })
    return await sink.send(entries, frame)
  } catch (err) {
    log.error({ err, callId: cancel.callId, userId: cancel.userId }, "ring cancel frames not sent")
    return 0
  }
}
