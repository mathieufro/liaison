// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * Synchronous app endpoints: a webhook entry declared `"mode": "sync"` is a
 * request/response call whose sender waits for the answer (a shop asking a
 * carrier for its shipping rates at checkout). Unlike an inbox delivery
 * (routes.ts, inbox.ts) it is never stored, deduplicated, held on a day cap or
 * replayed: the verified request runs the handler inline under a short budget,
 * and the handler's own JSON body goes back unwrapped with its status. A failure
 * answers a 5xx with the real reason, so the sender falls back on its own
 * (Shopify shows its backup rates), and is logged with its context.
 *
 * Verification stays mandatory (the route runs the entry's `verify` first) and a
 * per-endpoint budget per org bounds the sandbox work a caller can drive. The
 * trail is two per-process counters, not an audit row per call: a busy checkout
 * would otherwise write a row per rate request.
 */
import type { Context } from "hono"
import { HTTPException } from "hono/http-exception"
import type { AppEnv } from "~/app-env"
import { webhooksLogger as log } from "~/lib/logger"
import { redis } from "~/lib/redis"
import { checkRateLimit } from "~/middleware/rate-limiter"
import { getInstallTrust } from "~/modules/apps/install-trust"
import {
  classifyHandlerResult,
  resolveWebhookUserActorId,
  runWebhookHandler,
  type WebhookRegistration,
} from "~/modules/webhooks/handler-run"
import { storedWebhookHeaders } from "~/modules/webhooks/inbox"
import { resolveHandlerScopes } from "~/modules/webhooks/verification"

/** The handler's budget when its entry declares none. */
export const SYNC_DEFAULT_TIMEOUT_MS = 4_000
/** The longest budget a sync entry may take: its caller is waiting (Shopify: 10 s at most, 3 s under load). */
export const SYNC_MAX_TIMEOUT_MS = 8_000
/** Calls one sync endpoint accepts per minute, per org, across the cell. */
export const SYNC_ENDPOINT_PER_MINUTE = 1_200

const MAX_ERROR_MESSAGE_LENGTH = 300

let limitPerMinute = SYNC_ENDPOINT_PER_MINUTE
const counts = { answered: 0, failed: 0 }

/** Calls answered with a 2xx, and calls that failed, since this process started. */
export function syncEndpointCounts(): { answered: number; failed: number } {
  return { ...counts }
}

/** Test seams. */
export const SyncEndpointTestAccess = {
  /** A smaller per-minute budget; `null` restores the default. */
  setLimit(limit: number | null): void {
    limitPerMinute = limit ?? SYNC_ENDPOINT_PER_MINUTE
  },
  resetCounts(): void {
    counts.answered = 0
    counts.failed = 0
  },
}

/** The handler's budget: the declared one, else the default, never above the maximum. */
export function syncBudgetMs(declared: number | undefined): number {
  return Math.min(declared ?? SYNC_DEFAULT_TIMEOUT_MS, SYNC_MAX_TIMEOUT_MS)
}

/**
 * Count one call to a sync endpoint; a 429 once the minute's budget is spent.
 * Redis unreachable: the call goes through (logged), as the other rate limits.
 */
export async function assertSyncEndpointRate(
  orgId: string,
  appName: string,
  endpointName: string,
): Promise<void> {
  let result: Awaited<ReturnType<typeof checkRateLimit>>
  try {
    result = await checkRateLimit(redis, [
      {
        identifier: `webhook:sync:${orgId}:${appName}:${endpointName}`,
        limit: limitPerMinute,
        windowSeconds: 60,
      },
    ])
  } catch (err) {
    log.warn(
      { err, orgId, appName, endpointName },
      "sync endpoint rate limit unreadable: let through",
    )
    return
  }
  if (!result.allowed) {
    counts.failed++
    log.warn({ orgId, appName, endpointName }, "sync endpoint call refused: rate limit")
    throw new HTTPException(429, { message: "Too many calls to this endpoint. Retry later." })
  }
}

/**
 * The answer of a sync endpoint the org cannot serve right now (the app is Off,
 * the org is suspended or being deleted): a 503, never the inbox's 200 drop, so
 * the caller falls back at once instead of reading an answer without content.
 */
export function syncEndpointUnavailable(
  c: Context<AppEnv>,
  code: string,
  ctx: { orgId: string; appName: string; endpointName: string },
): Response {
  counts.failed++
  log.info({ ...ctx, code }, "sync endpoint unavailable for the org")
  return c.json({ error: { message: "Endpoint unavailable for this organization", code } }, 503)
}

function boundedMessage(message: string): string {
  return message.length > MAX_ERROR_MESSAGE_LENGTH
    ? `${message.slice(0, MAX_ERROR_MESSAGE_LENGTH)}...`
    : message
}

/** The handler's 2xx body as JSON: an object or array as is, a JSON string parsed, nothing as `{}`. */
function syncBody(result: unknown): unknown {
  if (!result || typeof result !== "object" || !("body" in result)) return {}
  const body = (result as { body: unknown }).body
  if (typeof body === "string") return JSON.parse(body)
  return body ?? {}
}

/** A failing handler's own text (its string `body`), when it gave one. */
function bodyText(result: unknown): string | null {
  if (!result || typeof result !== "object" || !("body" in result)) return null
  const body = (result as { body: unknown }).body
  return typeof body === "string" && body.trim().length > 0 ? body.trim() : null
}

function handlerStatus(result: unknown): number {
  if (result && typeof result === "object" && "status" in result) {
    const status = (result as { status: unknown }).status
    if (typeof status === "number" && Number.isInteger(status) && status >= 200 && status <= 299) {
      return status
    }
  }
  return 200
}

/**
 * Run a verified call to a sync endpoint and answer with the handler's own body.
 * `requestedScopes` are the verifier's, narrowed like an inbox delivery's.
 */
export async function dispatchSyncWebhook(
  c: Context<AppEnv>,
  args: {
    appName: string
    endpointName: string
    registration: WebhookRegistration
    rawBody: string
    requestedScopes: string[]
  },
): Promise<Response> {
  const { appName, endpointName, registration, rawBody } = args
  const orgId = registration.orgId
  const logCtx = { orgId, appName, endpointName }

  let payload: unknown
  try {
    payload = JSON.parse(rawBody)
  } catch {
    counts.failed++
    return c.json({ error: { message: "Invalid JSON body" } }, 400)
  }

  const trust = await getInstallTrust(appName)
  const scopes = resolveHandlerScopes(appName, args.requestedScopes, {
    thirdParty: trust.installed && !trust.firstParty,
    grantedScopes: trust.grantedScopes,
  })
  const userActorId = registration.requiresUserActor ? await resolveWebhookUserActorId(orgId) : null
  if (registration.requiresUserActor && !userActorId) {
    counts.failed++
    log.error(logCtx, "sync endpoint requires a user actor and the org has no active member")
    return c.json({ error: { message: "No active user available to run this endpoint" } }, 503)
  }

  const rawHeaders: Record<string, string> = {}
  for (const [k, v] of c.req.raw.headers.entries()) rawHeaders[k.toLowerCase()] = v
  const timeoutMs = syncBudgetMs(registration.timeoutMs)
  const started = Date.now()

  let result: unknown
  try {
    result = await runWebhookHandler({
      registration,
      appName,
      orgId,
      scopes,
      userActorId,
      payload,
      headers: storedWebhookHeaders(rawHeaders),
      timeoutMs,
      // The interactive lane: the provider holds its request open for the answer.
      entryKind: "webhook-sync",
    })
  } catch (err) {
    counts.failed++
    const message = err instanceof Error ? err.message : String(err)
    log.error(
      { err, ...logCtx, timeoutMs, elapsedMs: Date.now() - started },
      "sync endpoint handler threw",
    )
    return c.json({ error: { message: boundedMessage(`Handler failed: ${message}`) } }, 500)
  }

  const handled = classifyHandlerResult(result)
  if (handled.kind !== "ok") {
    counts.failed++
    const status = handled.status
    const message =
      handled.kind === "rejected"
        ? handled.message
        : (bodyText(result) ?? `Handler answered ${status}`)
    log.error(
      { ...logCtx, status, message, elapsedMs: Date.now() - started },
      "sync endpoint failed",
    )
    return new Response(JSON.stringify({ error: { message: boundedMessage(message) } }), {
      status: status >= 400 && status <= 599 ? status : 502,
      headers: { "content-type": "application/json" },
    })
  }

  let body: unknown
  try {
    body = syncBody(result)
  } catch (err) {
    counts.failed++
    log.error({ err, ...logCtx }, "sync endpoint handler returned a body that is not JSON")
    return c.json({ error: { message: "Handler answered a body that is not JSON" } }, 502)
  }
  counts.answered++
  return new Response(JSON.stringify(body), {
    status: handlerStatus(result),
    headers: { "content-type": "application/json" },
  })
}
