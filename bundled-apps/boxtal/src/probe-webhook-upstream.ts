// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Webhook upstream probe: tells the kernel when Boxtal last saw a parcel move.
//
// The kernel pages "webhook-ingest" when an app's webhooks go silent, but a
// silence window alone cannot tell a quiet week (no parcel moved) from a dead
// subscription. This job gives it the missing evidence: the newest tracking
// status change Boxtal reports, read LIVE from Boxtal for our recent shipments.
// The kernel pages only when that change is newer than our last accepted
// delivery by more than its grace.
//
// What counts as activity: a tracking STATUS CHANGE (an event whose status
// differs from the one before it), because that is what the TRACKING_CHANGED
// subscription delivers. Repeated checkpoints under the same status may or may
// not produce a delivery, so they are left out. DOCUMENT_CREATED is left out
// too: Boxtal's shipping-document read carries no timestamp.
//
// Boxtal has no endpoint that lists an account's shipping orders, so the
// shipments to ask about come from our own index (their ids only); every
// timestamp comes from Boxtal's tracking read. Bounded: the in-flight fleet plus
// the most recently created shipments, newest first, at most PROBE_LIMIT reads.
//
// Contract: `{ upstreamActivityAt: ISO }` when a status change was found,
// `{ upstreamActivityAt: null }` when there is no live sender (Boxtal not
// connected, no shipment to track, or no status change reported yet), and
// `{ probed: false, reason }` when Boxtal could not be read, so the kernel never
// reads an unreachable Boxtal as a quiet one.
//
// The upstream comparison is the backend's (`webhooks.health`, Boxtal's in
// `backends/boxtal/webhooks.ts`); this job picks the shipments to ask about and
// runs it for each backend that pushes tracking webhooks. A backend that pushes
// nothing has no webhook stream to go silent and is never probed.

import type { UpstreamProbeResult } from "@liaison/app-sdk"
import { eventInstantMs, newestStatusChangeMs } from "./backends/boxtal/webhooks"
import { registeredBackends } from "./backends/index"
import type { BoxtalToolCtx } from "./ctx"
import { findShipmentsInAny } from "./queues"

export type { UpstreamProbeResult }
// Moved to the Boxtal backend; re-exported under their historical home.
export { eventInstantMs, newestStatusChangeMs }

/** Boxtal tracking reads per run. */
export const PROBE_LIMIT = 15
/** Recently created shipments always probed, terminal or not, so a parcel the
 *  reconcile job already marked DELIVERED still shows its last change. */
const RECENT_LIMIT = 10

const LIVE_ORDER_STATUSES = ["PENDING", "REQUESTED", "CONFIRMED"]
/** Tracking states still moving: the same in-flight set reconcile-tracking polls. */
const NON_TERMINAL_TRACKING = [
  "",
  "ANNOUNCED",
  "SHIPPED",
  "IN_TRANSIT",
  "OUT_FOR_DELIVERY",
  "FAILED_ATTEMPT",
  "REACHED_DELIVERY_PICKUP_POINT",
  "EXCEPTION",
  "INCIDENT",
]

/** The in-flight fleet plus the most recently created shipments, each once. */
async function probeCandidates(ctx: BoxtalToolCtx): Promise<unknown[]> {
  const [inFlight, recent] = await Promise.all([
    findShipmentsInAny(ctx, [
      { order_status: { in: LIVE_ORDER_STATUSES }, tracking_status: null },
      {
        order_status: { in: LIVE_ORDER_STATUSES },
        tracking_status: { in: NON_TERMINAL_TRACKING },
      },
    ]),
    ctx.db.findMany("shipment", {
      orderBy: { createdAt: "desc", id: "desc" },
      limit: RECENT_LIMIT,
    }),
  ])
  const seen = new Set<string>()
  const rows: Array<{ id?: unknown }> = []
  for (const r of [
    ...(recent as Array<{ id?: unknown }>),
    ...(inFlight as Array<{ id?: unknown }>),
  ]) {
    if (seen.has(String(r.id))) continue
    seen.add(String(r.id))
    rows.push(r)
  }
  return rows
}

/**
 * One report from several senders: a sender we could not look at wins (never read as quiet),
 * else the newest activity any of them saw.
 */
function combine(results: UpstreamProbeResult[]): UpstreamProbeResult {
  let newest: string | null = null
  for (const r of results) {
    if ("probed" in r) return r
    if (r.upstreamActivityAt !== null && (newest === null || r.upstreamActivityAt > newest))
      newest = r.upstreamActivityAt
  }
  return { upstreamActivityAt: newest }
}

export async function probeWebhookUpstream(
  ctx: BoxtalToolCtx,
  opts: { limit?: number; now?: () => number } = {},
): Promise<UpstreamProbeResult> {
  const limit = opts.limit ?? PROBE_LIMIT
  const nowMs = (opts.now ?? (() => Date.now()))()
  const results: UpstreamProbeResult[] = []
  for (const backend of registeredBackends()) {
    if (!backend.capabilities.pushTracking || !backend.webhooks) continue
    results.push(
      await backend.webhooks.health(ctx, {
        nowMs,
        limit,
        loadRows: () => probeCandidates(ctx),
      }),
    )
  }
  return combine(results)
}

/** Kernel-shaped `(payload, ctx)` wrapper the manifest `jobs` entry names. */
export const probeWebhookUpstreamJob = (
  _payload: Record<string, unknown> | undefined,
  ctx: BoxtalToolCtx,
): Promise<UpstreamProbeResult> => probeWebhookUpstream(ctx)
