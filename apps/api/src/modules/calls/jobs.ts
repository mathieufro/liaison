// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The calls module's background work (PS5: KERNEL_JOBS entries, no queue of
// its own): the per-ring expiry timer, the minute stale-call sweep, the
// leader's media-server health probe (health.ts), and the chunks' transcription
// worker (its own lane, `calls`) with its minute re-enqueue sweep (chunks.ts), the finaliser, the
// orphan sweep and the minute finalise sweep (finalise.ts).
//
// DARK WITHOUT LIVEKIT_*: none of it registers on a deployment with no media
// server (modules/calls/config.ts), so an instance without calls runs no
// minute sweeps for them. BullMQ keeps a scheduler in Redis across restarts,
// so a boot without calls also REMOVES the minute sweeps' schedulers: one left
// from a boot that had calls would otherwise fire every minute into a worker
// with no handler ("No handler registered").
import { registerJobWorker, registerScheduledJob, removeScheduledJob } from "~/infra/jobs/jobs"
import { rootLogger } from "~/lib/logger"
import { type ChunkJob, sweepPendingChunks, transcribeCallChunk } from "~/modules/calls/chunks"
import { liveKitConfig } from "~/modules/calls/config"
import {
  backfillCallDocuments,
  type FinaliseJob,
  finaliseCall,
  sweepCallObjects,
  sweepUnfinalisedCalls,
} from "~/modules/calls/finalise"
import { sweepGuestCallNotes } from "~/modules/calls/guest-mail"
import { registerCallsHealthProbe } from "~/modules/calls/health"
import { sweepStaleCalls } from "~/modules/calls/reconcile"
import { registerCallRemovalConsumer } from "~/modules/calls/removal"
import { sweepOrphanScheduledCalls } from "~/modules/calls/schedule"
import { expireRing } from "~/modules/calls/service"

interface RingExpiryPayload {
  orgId: string
  callId: string
  userId: string
}

const log = rootLogger.child({ module: "calls-jobs" })

/** The calls' minute sweeps, each scheduled under `${name}-scheduler` (registerScheduledJob's default id). */
export const CALL_SCHEDULED_JOBS = [
  "calls-stale-sweep",
  "call-chunks-sweep",
  "calls-finalise-sweep",
] as const

/**
 * Register the calls jobs; false (nothing registered) when calls are not
 * configured, in which case the minute sweeps' schedulers a previous boot left
 * in Redis are removed. `remove` is a seam for tests.
 */
export async function registerCallJobs(
  remove: typeof removeScheduledJob = removeScheduledJob,
): Promise<boolean> {
  if (!liveKitConfig()) {
    log.debug("calls not configured (no LIVEKIT_*): no call jobs registered")
    for (const name of CALL_SCHEDULED_JOBS) {
      try {
        await remove("kernel", name, `${name}-scheduler`)
      } catch (err) {
        log.warn({ err, job: name }, "could not remove a calls scheduler on a box without calls")
      }
    }
    return false
  }
  // A ring unanswered at its deadline expires (compare-and-set: a ring answered
  // or declined first stays as it is).
  registerJobWorker<RingExpiryPayload>("kernel", "call-ring-expiry", async (payload) => {
    await expireRing({ orgId: payload.orgId, callId: payload.callId, userId: payload.userId })
  })
  await registerScheduledJob("kernel", "calls-stale-sweep", "* * * * *", async () => {
    await sweepStaleCalls()
    await sweepOrphanScheduledCalls()
  })
  // One call chunk to text, on the calls lane (queue-classes.ts); a passing
  // failure throws for BullMQ's retry, the attempts are counted on the row
  // (chunks.ts). Session mode: the handler opens its own short privileged
  // transactions, so a slot waiting on the upstream request holds no
  // connection (an ambient transaction would pin one for the whole request).
  registerJobWorker<ChunkJob>(
    "kernel",
    "call-chunk-transcribe",
    async (payload) => {
      await transcribeCallChunk({
        orgId: payload.orgId,
        callId: payload.callId,
        participantKey: payload.participantKey,
        seq: payload.seq,
      })
    },
    { txMode: "session" },
  )
  await registerScheduledJob("kernel", "call-chunks-sweep", "* * * * *", async () => {
    await sweepPendingChunks()
  })
  // After the end: transcript, document, summary, card (finalise.ts); it
  // re-arms itself while participants' final chunks may still come.
  registerJobWorker<FinaliseJob>("kernel", "call-finalise", async (payload) => {
    await finaliseCall({
      orgId: payload.orgId,
      callId: payload.callId,
      ...(payload.kick ? { rearm: false } : {}),
    })
  })
  // End + 5 min: whatever is left under the call's prefix goes (S10).
  registerJobWorker<FinaliseJob>("kernel", "call-orphan-sweep", async (payload) => {
    await sweepCallObjects({ orgId: payload.orgId, callId: payload.callId })
  })
  await registerScheduledJob("kernel", "calls-finalise-sweep", "* * * * *", async () => {
    await sweepUnfinalisedCalls()
    // Calls finalised before their transcript and summary were two documents
    // (D64, migration 0377), a few a minute until none is left.
    await backfillCallDocuments()
    // A guest's summary-and-transcript email a crash left between the commit and the send (D66).
    await sweepGuestCallNotes()
  })
  registerCallsHealthProbe()
  // A member removed from a thread leaves its live call (D19).
  registerCallRemovalConsumer()
  return true
}
