// SPDX-License-Identifier: FSL-1.1-ALv2
import type { ManifestHandlerRef } from "~/modules/apps/app-registries"
import { type RunLane, resolveToolTimeoutMs } from "~/modules/apps/run-limits"
import { type AppBridge, runApp } from "~/modules/apps/sandbox/run-app"

/**
 * What a declared budget leaves for waiting on a pinned slot and answering. The
 * manifest maximum (29 s, 1 s under the default request ceiling of 30 s) is what
 * keeps the two apart; see `deliveryBudget`.
 */
const ANSWER_MARGIN_MS = 1_000

/**
 * A primary delivery's budget, or null when the handler declares none. The run
 * goes through the tools' resolver (instance ceiling included) and fits inside
 * REQUEST_TIMEOUT_MS, the ceiling every request of this server works under: a
 * provider is still on the line. `slotWaitMs` is what is left of that ceiling
 * for the pinned slot such a handler waits for.
 */
export function deliveryBudget(
  declared: number | undefined,
  requestTimeoutMs: number,
): { timeoutMs: number; slotWaitMs: number } | null {
  const resolved = resolveToolTimeoutMs(declared)
  if (resolved === undefined) return null
  const timeoutMs = Math.max(1_000, Math.min(resolved, requestTimeoutMs - ANSWER_MARGIN_MS))
  return { timeoutMs, slotWaitMs: Math.max(0, requestTimeoutMs - timeoutMs) }
}

interface ExecuteManifestWebhookOptions {
  /** The manifest\'s budget for one run of this handler; unset keeps the sandbox default. */
  timeoutMs?: number
  /** The app the handler belongs to: an org's custom app counts against its org's sandbox share. */
  appName: string
  /** The org the delivery is for. */
  orgId: string
  /** The bridge holds the delivery's ambient transaction open for the whole run. */
  holdsTx: boolean
  handlerRef: ManifestHandlerRef
  bundleSource: string
  params: unknown
  bridge: AppBridge
  /** The bridge of a Workers run, when the site builds its own (run-app.ts). */
  workersBridge?: () => AppBridge
  /**
   * Extra positional args appended after `(params, ctx)` when invoking
   * the handler. Manifest webhook handlers declare a 3-arg signature
   * `(payload, ctx, headers)` per the SDK — the webhook router passes
   * the inbound HTTP headers here so the bundle can read e.g.
   * `x-shopify-webhook-id` for dedup.
   */
  extraArgs?: unknown[]
  /**
   * `webhook` (the delivery, default), `webhook-verify` or `webhook-sync` (a sync
   * endpoint's handler). It decides the run's sandbox lane (run-limits.ts
   * RUN_LANE_OF_KIND): a delivery is background, a verifier and a sync handler
   * interactive, since the provider holds its request open for them.
   */
  entryKind?: "webhook" | "webhook-verify" | "webhook-sync"
  /** `background` demotes the run to the background lane; the entry kind decides otherwise. */
  priority?: RunLane
}

export async function executeManifestWebhook({
  appName,
  orgId,
  holdsTx,
  handlerRef,
  bundleSource,
  params,
  bridge,
  extraArgs,
  timeoutMs,
  entryKind,
  workersBridge,
  priority,
}: ExecuteManifestWebhookOptions): Promise<unknown> {
  return runApp({
    appName,
    orgId,
    bundlePath: handlerRef.bundlePath,
    bundleSource,
    exportName: handlerRef.exportName,
    entry: `${entryKind ?? "webhook"}:${handlerRef.exportName}`,
    params,
    bridge,
    extraArgs,
    holdsTx,
    ...(timeoutMs ? { timeoutMs } : {}),
    ...(workersBridge ? { workersBridge } : {}),
    // The lane is the entry kind's (run-limits.ts runLaneOf): deliveries are
    // background, verifiers and sync handlers interactive. No default here: a
    // fixed `background` would queue a verifier, which runs inside the
    // provider's request, behind the scheduled jobs' share of the pool.
    ...(priority ? { priority } : {}),
    appId: appName,
  })
}
