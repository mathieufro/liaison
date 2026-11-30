// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Is the media server usable (spec C1 "Health probe", R1-A9, R1-P5, A25)?
//
// The leader probes it every 20 s: `GET /` on LiveKit's HTTP port must answer
// 200 (406 "Not Ready" fails), and every 5 minutes a Twirp `ListRooms` proves
// the key pair. The result `{ok, reason, checkedAt}` is stored in Redis under
// `calls:health`, so every replica reads the same answer; a result older than
// 60 s counts as failing (the leader died or stopped probing), so no request
// ever reaches a dead media server (D14, S20).
//
// A LiveKit restart loses its rooms without a `room_finished` (grounding facts,
// OPEN-1). The probe notices it (the server stopped answering, then came back,
// or ListRooms itself) and runs the reconcile at once and on the next ticks
// while a call's room is missing (reconcile.ts).
//
// It does not prove UDP or TURN reachability: a firewall mistake passes. The
// walk and S6 cover that.
import type Redis from "ioredis"
import { registerSingleton } from "~/infra/leadership"
import { rootLogger } from "~/lib/logger"
import { redis as defaultRedis } from "~/lib/redis"
import { liveKitConfig } from "~/modules/calls/config"
import { type LiveKitApi, liveKitApi } from "~/modules/calls/livekit"

const log = rootLogger.child({ module: "calls-health" })

export const CALLS_HEALTH_KEY = "calls:health"
export const HEALTH_PROBE_INTERVAL_MS = 20_000
export const HEALTH_LIST_ROOMS_INTERVAL_MS = 5 * 60_000
/** A stored result older than this is stale: the capability is false. */
export const HEALTH_STALE_AFTER_MS = 60_000
const PROBE_TIMEOUT_MS = 5_000

export type CallsHealthReason =
  | "ok"
  | "not_ready"
  | "unreachable"
  | "key_rejected"
  | "not_configured"

export interface CallsHealth {
  ok: boolean
  reason: CallsHealthReason
  /** Epoch ms of the probe. */
  checkedAt: number
  detail?: string
}

/** Read the stored result; null when none (never probed, or Redis lost it). */
export async function readCallsHealth(r: Redis = defaultRedis): Promise<CallsHealth | null> {
  try {
    const raw = await r.get(CALLS_HEALTH_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CallsHealth>
    if (typeof parsed.ok !== "boolean" || typeof parsed.checkedAt !== "number") return null
    return {
      ok: parsed.ok,
      reason: (parsed.reason ?? (parsed.ok ? "ok" : "unreachable")) as CallsHealthReason,
      checkedAt: parsed.checkedAt,
      ...(parsed.detail ? { detail: parsed.detail } : {}),
    }
  } catch (err) {
    log.warn({ err }, "calls health unreadable; calls count as unavailable")
    return null
  }
}

/** Is the stored result a pass that is fresh enough to act on? */
export function healthUsable(health: CallsHealth | null, now: number = Date.now()): boolean {
  return !!health && health.ok && now - health.checkedAt <= HEALTH_STALE_AFTER_MS
}

export interface ProbeState {
  lastListRoomsAt: number
  /** The previous probe's outcome (a fail -> pass edge may be a restart). */
  lastOk: boolean | null
}

export interface ProbeOutcome {
  health: CallsHealth
  /** Run the live-call reconcile now (restart suspected, or the 5-minute pass). */
  reconcile: boolean
}

/**
 * One probe: `GET /`, then `ListRooms` when its 5 minutes are due or the server
 * just came back. Pure over `api`; the caller stores the result.
 */
export async function probeOnce(
  api: LiveKitApi | null,
  state: ProbeState,
  now: number = Date.now(),
): Promise<ProbeOutcome> {
  if (!api) {
    state.lastOk = null
    return { health: { ok: false, reason: "not_configured", checkedAt: now }, reconcile: false }
  }
  const ready = await api.probeReady(PROBE_TIMEOUT_MS)
  if (!ready.ok) {
    state.lastOk = false
    return {
      health: {
        ok: false,
        reason: ready.status === null ? "unreachable" : "not_ready",
        checkedAt: now,
        detail: ready.error ?? `GET / answered ${ready.status}`,
      },
      reconcile: false,
    }
  }
  const cameBack = state.lastOk === false || state.lastOk === null
  const listDue = now - state.lastListRoomsAt >= HEALTH_LIST_ROOMS_INTERVAL_MS
  if (cameBack || listDue) {
    try {
      await api.listRooms([])
      state.lastListRoomsAt = now
    } catch (err) {
      state.lastOk = false
      return {
        health: {
          ok: false,
          reason: "key_rejected",
          checkedAt: now,
          detail: err instanceof Error ? err.message : String(err),
        },
        reconcile: false,
      }
    }
  }
  state.lastOk = true
  return { health: { ok: true, reason: "ok", checkedAt: now }, reconcile: cameBack || listDue }
}

export async function storeCallsHealth(
  health: CallsHealth,
  r: Redis = defaultRedis,
): Promise<void> {
  // Kept a little past staleness, so a reader can still say why it failed.
  await r.set(CALLS_HEALTH_KEY, JSON.stringify(health), "PX", HEALTH_STALE_AFTER_MS * 5)
}

/**
 * The leader's probe timer. Nothing runs where calls are not configured; the
 * reconcile is loaded lazily (it reads the database).
 */
export function registerCallsHealthProbe(): void {
  let timer: ReturnType<typeof setInterval> | null = null
  let running = false
  const state: ProbeState = { lastListRoomsAt: 0, lastOk: null }
  let reconcilePending = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      const outcome = await probeOnce(liveKitApi(), state)
      await storeCallsHealth(outcome.health)
      if (!outcome.health.ok && outcome.health.reason !== "not_configured") {
        log.warn({ health: outcome.health }, "media server probe failed; calls unavailable")
      }
      if (outcome.health.ok && (outcome.reconcile || reconcilePending)) {
        const { reconcileLiveCalls } = await import("~/modules/calls/reconcile")
        const result = await reconcileLiveCalls()
        // While a room is missing, look again on the next tick (the 30 s rule).
        reconcilePending = result.missing > 0
      }
    } catch (err) {
      log.error({ err }, "calls health probe failed")
    } finally {
      running = false
    }
  }
  registerSingleton({
    name: "calls-health-probe",
    onAcquired: () => {
      if (!liveKitConfig() || timer) return
      void tick()
      timer = setInterval(() => void tick(), HEALTH_PROBE_INTERVAL_MS)
    },
    onLost: () => {
      if (timer) clearInterval(timer)
      timer = null
      state.lastOk = null
    },
  })
}
