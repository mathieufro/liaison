// SPDX-License-Identifier: FSL-1.1-ALv2
//
//   POST /webhooks/livekit   the media server's room and participant events
//
// Outside session auth and outside the per-org `/webhooks/:orgId/*` gate
// (app.ts mounts it before that middleware): the media server names no org,
// the room name (the call id) does. The body is read raw
// (`application/webhook+json`) and verified with livekit-server-sdk's
// `WebhookReceiver` (the `Authorization` JWT, signed with the configured API
// secret, carries the sha256 of the exact body). webhook.ts applies the event.
import { Hono } from "hono"
import { WebhookReceiver } from "livekit-server-sdk"
import type { AppEnv } from "~/app-env"
import { rootLogger } from "~/lib/logger"
import { callsDeps } from "~/modules/calls/service"
import { handleLiveKitEvent, type LiveKitWebhookEvent } from "~/modules/calls/webhook"

const log = rootLogger.child({ module: "calls-webhook" })

/** LiveKit's event bodies are small; anything bigger is not one. */
const MAX_BODY_BYTES = 64 * 1024

const fail = (message: string, code: string) => ({ error: { message, code } })

export const liveKitWebhookRoutes = new Hono<AppEnv>().post("/", async (c) => {
  const deps = callsDeps()
  const config = deps.config()
  if (!config) return c.json(fail("Calls are not configured", "calls_not_configured"), 404)
  const body = await c.req.text()
  if (body.length > MAX_BODY_BYTES) return c.json(fail("Body too large", "too_large"), 413)
  const auth = c.req.header("Authorization")
  if (!auth) return c.json(fail("Missing signature", "unauthorized"), 401)
  let verified: Awaited<ReturnType<WebhookReceiver["receive"]>>
  try {
    verified = await new WebhookReceiver(config.apiKey, config.apiSecret).receive(body, auth)
  } catch (err) {
    log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      "webhook refused: bad signature",
    )
    return c.json(fail("Invalid signature", "unauthorized"), 401)
  }
  const ev: LiveKitWebhookEvent = {
    id: verified.id,
    event: verified.event,
    createdAtSec: Number(verified.createdAt),
    roomName: verified.room?.name ?? null,
    participant: verified.participant
      ? {
          identity: verified.participant.identity,
          joinedAtMs: verified.participant.joinedAtMs
            ? Number(verified.participant.joinedAtMs)
            : verified.participant.joinedAt
              ? Number(verified.participant.joinedAt) * 1000
              : null,
        }
      : null,
  }
  try {
    const result = await handleLiveKitEvent(ev, deps)
    if (result.outcome === "stale") {
      return c.json(fail("Event too old", "stale_event"), 400)
    }
    return c.json({ data: result })
  } catch (err) {
    // A 5xx makes the media server deliver again; the event id was not recorded.
    log.error(
      { err, eventId: ev.id, event: ev.event, room: ev.roomName },
      "webhook event not applied",
    )
    return c.json(fail("Event not applied", "webhook_failed"), 500)
  }
})
