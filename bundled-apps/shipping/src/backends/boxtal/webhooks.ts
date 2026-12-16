// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The Boxtal backend's connection lifecycle and webhooks, moved here from `connection.ts`,
// `webhooks.ts` and `probe-webhook-upstream.ts` with their bodies unchanged:
//
// - validate: a v3 read forces the token exchange; a 401 refuses the connection.
// - register: the kernel-minted webhook secret must be set and a public base URL known, else
//   degrade (`webhook_status: "degraded"`, no subscription POST); otherwise register TWO v3
//   subscriptions (TRACKING_CHANGED, DOCUMENT_CREATED) whose callback URL is
//   `${kernelPublicBaseUrl}/webhooks/{orgId}/boxtal/{endpoint}` (no /api prefix), each carrying
//   that secret (written into the request by the host, `configSecrets`: the bundle never reads
//   it), and persist the subscription ids + the `webhook_status` flag.
// - unregister: DELETE each persisted subscription and clear the rows + flag.
// - repair: re-point the stored subscriptions at the current secret.
// - verify / parse: the HMAC verifier and the delivery normaliser.
// - health: when Boxtal last saw a parcel move (see `probe-webhook-upstream.ts`).

import type { UpstreamProbeResult } from "@liaison/app-sdk"
import { BoxtalApiError } from "../../lib/boxtal-v3-client"
import { BoxtalConnectionError, hasBoxtalConnection } from "../../lib/get-client"
import { boxtalWebhookVerifier } from "../../lib/hmac"
import type {
  CarrierAdminCtx,
  CarrierCtx,
  CarrierWebhooks,
  NeutralCarrierError,
  NormalizedTracking,
  Result,
  TrackingWebhookBody,
  TrackingWebhookEvent,
  WebhookRepairResult,
} from "../types"
import { classifyBoxtalError } from "./errors"
import type { FacadeLike, FacadeSource } from "./index"

export { boxtalWebhookVerifier }

const WEBHOOK_SECRET_KEY = "boxtalWebhookSecret"

/** Boxtal v3 eventType → kernel webhook endpoint slug (kebab). */
const SUBSCRIPTIONS: ReadonlyArray<{
  eventType: "TRACKING_CHANGED" | "DOCUMENT_CREATED"
  endpoint: string
}> = [
  { eventType: "TRACKING_CHANGED", endpoint: "tracking-changed" },
  { eventType: "DOCUMENT_CREATED", endpoint: "document-created" },
]

/** Upsert the single-row `webhook_status` flag in app_config. */
async function setWebhookStatus(
  ctx: CarrierAdminCtx,
  status: "active" | "degraded",
): Promise<void> {
  const rows = (await ctx.db.findMany("app_config", {
    where: { key: "webhook_status" },
    limit: 1,
  })) as Array<{ id: string }>
  if (rows[0]) {
    await ctx.db.update("app_config", rows[0].id, { value: status })
  } else {
    await ctx.db.insert("app_config", { key: "webhook_status", value: status })
  }
}

async function clearWebhookStatus(ctx: CarrierAdminCtx): Promise<void> {
  const rows = (await ctx.db.findMany("app_config", {
    where: { key: "webhook_status" },
    limit: 1,
  })) as Array<{ id: string }>
  if (rows[0]) await ctx.db.delete("app_config", rows[0].id)
}

/** Upsert a subscription row keyed by event_type. */
async function upsertSubscription(
  ctx: CarrierAdminCtx,
  row: { event_type: string; subscription_id: string; callback_url: string },
): Promise<void> {
  const existing = (await ctx.db.findMany("subscription", {
    where: { event_type: row.event_type },
    limit: 1,
  })) as Array<{ id: string }>
  if (existing[0]) {
    await ctx.db.update("subscription", existing[0].id, {
      subscription_id: row.subscription_id,
      callback_url: row.callback_url,
    })
  } else {
    await ctx.db.insert("subscription", {
      event_type: row.event_type,
      subscription_id: row.subscription_id,
      callback_url: row.callback_url,
    })
  }
}

function missing(method: string): Error {
  return new Error(`Boxtal client has no ${method}`)
}

/**
 * Normalize a delivery body to the flat fields the handlers consume. Boxtal's
 * REAL v3.1 body is `{id, type, shippingOrderId, payload: {trackings: [...]}}`
 * (api-v3.json WebhookEventTrackingChanged) — NOT the flat shape this module
 * historically expected. No genuine delivery was ever parsed before 2026-08-04
 * (they were all rejected at the signature layer first), so the flat path only
 * ever saw synthetic tests; keep accepting it for those and for any older
 * proxy shape. `trackings[0]` is the current status (history-first ordering is
 * inside each tracking's own `history`, not across the array).
 */
export function normalizeTrackingEvent(body: TrackingWebhookBody): TrackingWebhookEvent {
  const t = body.payload?.trackings?.[0]
  return {
    eventType: String(body.type ?? body.eventType ?? "TRACKING_CHANGED"),
    orderId: String(body.shippingOrderId ?? body.orderId ?? ""),
    status: t?.status ?? body.status,
    trackingNumber: t?.trackingNumber ?? body.trackingNumber ?? null,
    trackingDateTime: t?.trackingDateTime ?? body.trackingDateTime,
  }
}

// — upstream health —

/** Accepted clock skew before an event counts as "in the future" and is ignored. */
const FUTURE_SKEW_MS = 5 * 60 * 1000
/**
 * Boxtal returns carrier checkpoint times WITHOUT a zone ("2026-07-24 17:03:00"),
 * in the carrier's local time. Read as UTC, such a time can be up to 14 hours
 * later than the real instant (UTC+14), which would make the kernel page on a
 * delivery that has not happened yet. Shifting it back by the widest offset
 * keeps the report a lower bound: a dead pipe is still caught, a few hours late.
 */
const NAIVE_TIME_SHIFT_MS = 14 * 60 * 60 * 1000

interface ProbeRow {
  id: string | number
  boxtal_order_id?: string | null
  order_status?: string | null
  tracking_status?: string | null
  created_at?: string | null
}

/** An event time as epoch ms, made a lower bound when it carries no zone. */
export function eventInstantMs(at: string | null | undefined): number | null {
  if (typeof at !== "string" || at.trim() === "") return null
  const s = at.trim()
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)
  if (hasZone) {
    const ms = Date.parse(s)
    return Number.isFinite(ms) ? ms : null
  }
  const ms = Date.parse(`${s.replace(" ", "T")}Z`)
  return Number.isFinite(ms) ? ms - NAIVE_TIME_SHIFT_MS : null
}

/** Newest status change in one parcel's history (any order), or null. */
export function newestStatusChangeMs(tracking: NormalizedTracking, nowMs: number): number | null {
  const timed = tracking.events
    .map((e) => ({ status: e.status, ms: eventInstantMs(e.at) }))
    .filter(
      (e): e is { status: NormalizedTracking["events"][number]["status"]; ms: number } =>
        e.ms !== null,
    )
    .sort((a, b) => a.ms - b.ms)
  let newest: number | null = null
  let prev: string | null = null
  for (const e of timed) {
    if (e.status !== prev && e.ms <= nowMs + FUTURE_SKEW_MS) newest = e.ms
    prev = e.status
  }
  return newest
}

function isProbeable(row: ProbeRow): boolean {
  return (
    typeof row.boxtal_order_id === "string" &&
    row.boxtal_order_id.length > 0 &&
    row.order_status !== "CANCELLED"
  )
}

function createdMs(row: ProbeRow): number {
  const ms = Date.parse(String(row.created_at ?? ""))
  return Number.isFinite(ms) ? ms : 0
}

/** The Boxtal connection check and webhooks over the backend's facade source. */
export function createBoxtalWebhooks(source: FacadeSource): {
  validateConnection(ctx: CarrierCtx): Promise<Result<void, NeutralCarrierError>>
  webhooks: CarrierWebhooks
} {
  /** The run's facade; throws the same error `getClient` throws when Boxtal is not usable. */
  async function facade(ctx: CarrierCtx): Promise<FacadeLike> {
    const f = await source(ctx)
    if ("error" in f) throw new BoxtalConnectionError(f.error.message)
    return f
  }

  async function validateConnection(ctx: CarrierCtx): Promise<Result<void, NeutralCarrierError>> {
    const client = await facade(ctx)
    try {
      // a single read forces the token exchange; any biz endpoint works.
      if (!client.v3.listContentCategories) throw missing("listContentCategories")
      await client.v3.listContentCategories()
    } catch (err) {
      if (err instanceof BoxtalApiError && err.status === 401) {
        return {
          ok: false,
          error: {
            kind: "auth",
            code: "auth",
            message: `Boxtal credentials invalid for ${client.environment}`,
            status: 401,
          },
        }
      }
      // A non-auth error (e.g. transient 5xx on the validation read) shouldn't
      // block the connection — fall through and let webhook setup decide.
    }
    return { ok: true, value: undefined }
  }

  async function register(
    ctx: CarrierAdminCtx,
    opts: { orgId: string; baseUrl: string | undefined },
  ): Promise<void> {
    const client = await facade(ctx)
    // The kernel-minted webhook secret must be set; degrade if absent.
    const baseUrl = opts.baseUrl
    const hasSecret = await ctx.config.has(WEBHOOK_SECRET_KEY)
    if (!baseUrl || !hasSecret) {
      ctx.logger?.warn?.("boxtal: webhook prerequisites unavailable; degrading", {
        hasBaseUrl: Boolean(baseUrl),
        hasSecret,
      })
      await setWebhookStatus(ctx, "degraded")
      return
    }

    // Register the two v3 subscriptions.
    let allOk = true
    for (const { eventType, endpoint } of SUBSCRIPTIONS) {
      const callbackUrl = `${baseUrl.replace(/\/$/, "")}/webhooks/${opts.orgId}/boxtal/${endpoint}`
      try {
        if (!client.v3.createSubscription) throw missing("createSubscription")
        if (!client.v3.setSubscriptionWebhookSecret) throw missing("setSubscriptionWebhookSecret")
        const sub = await client.v3.createSubscription({
          eventType,
          callbackUrl,
          webhookSecretConfigKey: WEBHOOK_SECRET_KEY,
        })
        // The inline webhookSecret above is IGNORED by the live API — only the
        // dedicated endpoint sets the signing key (see setSubscriptionWebhookSecret).
        await client.v3.setSubscriptionWebhookSecret(sub.id, WEBHOOK_SECRET_KEY)
        await upsertSubscription(ctx, {
          event_type: eventType,
          subscription_id: sub.id,
          callback_url: callbackUrl,
        })
      } catch (err) {
        allOk = false
        ctx.logger?.warn?.("boxtal: createSubscription failed", { eventType, err: String(err) })
      }
    }
    await setWebhookStatus(ctx, allOk ? "active" : "degraded")
  }

  async function unregister(ctx: CarrierAdminCtx): Promise<void> {
    const client = await facade(ctx).catch(() => null)
    const subs = (await ctx.db.findMany("subscription", { limit: 100 })) as Array<{
      id: string
      subscription_id: string
    }>
    for (const s of subs) {
      if (client) {
        try {
          if (!client.v3.deleteSubscription) throw missing("deleteSubscription")
          await client.v3.deleteSubscription(s.subscription_id)
        } catch (err) {
          ctx.logger?.warn?.("boxtal: deleteSubscription failed", {
            id: s.subscription_id,
            err: String(err),
          })
        }
      }
      await ctx.db.delete("subscription", s.id)
    }
    await clearWebhookStatus(ctx)
  }

  async function repair(ctx: CarrierAdminCtx): Promise<WebhookRepairResult> {
    if (!(await ctx.config.has(WEBHOOK_SECRET_KEY))) {
      return {
        repaired: [],
        failed: [{ event_type: "*", reason: "no kernel webhook secret configured" }],
        webhook_status: "degraded",
      }
    }
    const client = await facade(ctx)
    const v3 = client.v3
    const rows = (await ctx.db.findMany("subscription", { limit: 100 })) as Array<{
      id: string
      event_type: string
      subscription_id: string
      callback_url: string
    }>
    const repaired: Array<{ event_type: string; subscription_id: string }> = []
    const failed: Array<{ event_type: string; reason: string }> = []
    for (const { eventType } of SUBSCRIPTIONS) {
      const row = rows.find((r) => r.event_type === eventType)
      if (!row?.callback_url) {
        failed.push({ event_type: eventType, reason: "no stored subscription; reconnect the app" })
        continue
      }
      try {
        if (!v3.setSubscriptionWebhookSecret) throw missing("setSubscriptionWebhookSecret")
        if (!v3.createSubscription) throw missing("createSubscription")
        // Boxtal DOES have an update-secret call — the dedicated
        // PUT /subscription/{id}/webhook-secret (the inline field on create is
        // ignored by the live API). Set it in place first; fall back to
        // delete-then-recreate only when the stored subscription is gone on
        // their side (404/permission), and set the secret on the NEW id too.
        try {
          await v3.setSubscriptionWebhookSecret(row.subscription_id, WEBHOOK_SECRET_KEY)
          repaired.push({ event_type: eventType, subscription_id: row.subscription_id })
          continue
        } catch {
          // fall through to recreate
        }
        if (v3.deleteSubscription) {
          await v3.deleteSubscription(row.subscription_id).catch(() => undefined)
        }
        const sub = await v3.createSubscription({
          eventType,
          callbackUrl: row.callback_url,
          webhookSecretConfigKey: WEBHOOK_SECRET_KEY,
        })
        await v3.setSubscriptionWebhookSecret(sub.id, WEBHOOK_SECRET_KEY)
        await upsertSubscription(ctx, {
          event_type: eventType,
          subscription_id: sub.id,
          callback_url: row.callback_url,
        })
        repaired.push({ event_type: eventType, subscription_id: sub.id })
      } catch (err) {
        failed.push({ event_type: eventType, reason: String(err) })
      }
    }
    const webhook_status = failed.length === 0 && repaired.length > 0 ? "active" : "degraded"
    await setWebhookStatus(ctx, webhook_status)
    return { repaired, failed, webhook_status }
  }

  async function health(
    ctx: Parameters<CarrierWebhooks["health"]>[0],
    opts: Parameters<CarrierWebhooks["health"]>[1],
  ): Promise<UpstreamProbeResult> {
    const { nowMs, limit } = opts
    let client: FacadeLike | { error: { code: string; message: string } }
    try {
      client = await source(ctx)
    } catch (err) {
      return { probed: false, reason: `no client: ${String(err)}` }
    }
    if ("error" in client) {
      // Null only when Boxtal is genuinely not connected. A connection row whose
      // credentials cannot be read is a sender we could not look at.
      let present: boolean | null
      try {
        present = await hasBoxtalConnection(ctx)
      } catch (err) {
        return { probed: false, reason: `connection state unreadable: ${String(err)}` }
      }
      if (present)
        return { probed: false, reason: `Boxtal credentials unusable: ${client.error.message}` }
      return { upstreamActivityAt: null }
    }

    let rows: ProbeRow[]
    try {
      rows = (await opts.loadRows()) as ProbeRow[]
    } catch (err) {
      return { probed: false, reason: `shipment index unreadable: ${String(err)}` }
    }

    const batch = rows
      .filter(isProbeable)
      .sort((a, b) => createdMs(b) - createdMs(a))
      .slice(0, limit)
    if (batch.length === 0) return { upstreamActivityAt: null }

    let newest: number | null = null
    let failures = 0
    let lastError = ""
    for (const row of batch) {
      try {
        if (!client.v3.getTracking) throw missing("getTracking")
        const tracking = await client.v3.getTracking(String(row.boxtal_order_id))
        const ms = newestStatusChangeMs(tracking, nowMs)
        if (ms !== null && (newest === null || ms > newest)) newest = ms
      } catch (err) {
        const kind = classifyBoxtalError(err, "track")?.kind
        // No carrier tracking yet is a parcel with nothing to report, not a failed read.
        if (kind === "not_ready") continue
        // Refused credentials fail every read the same way: stop and say we could not look.
        if (kind === "auth")
          return { probed: false, reason: `Boxtal refused the credentials: ${String(err)}` }
        failures++
        lastError = String(err)
      }
    }

    if (newest !== null) return { upstreamActivityAt: new Date(newest).toISOString() }
    // Nothing found, but some reads failed: we could not look, so we cannot claim quiet.
    if (failures > 0) {
      ctx.logger?.warn?.("boxtal probe-webhook-upstream: tracking reads failed", {
        failures,
        lastError,
      })
      return {
        probed: false,
        reason: `${failures} of ${batch.length} tracking reads failed: ${lastError}`,
      }
    }
    return { upstreamActivityAt: null }
  }

  return {
    validateConnection,
    webhooks: {
      register,
      unregister,
      repair,
      verify: boxtalWebhookVerifier,
      parse: normalizeTrackingEvent,
      health,
    },
  }
}
