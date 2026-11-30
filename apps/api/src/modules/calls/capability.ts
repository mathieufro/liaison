// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The calls capability (spec §2, S20, D14, D23).
//
// Calls are available to an org when the deployment has a media server
// configured (URL, key, secret), the last health probe passed less than 60 s
// ago, and the org has not switched calls off. Otherwise no call button shows
// and Settings > Calls says why. Transcripts are a separate flag: they need
// the org's transcription default on, a usable transcription model and the
// Knowledge app. Phones ring natively only with APNs (iPhone) or FCM (Android)
// credentials; Settings says when they are missing.
import { isAppActiveForOrgAsync } from "~/modules/apps/org-apps"
import { liveKitConfig } from "~/modules/calls/config"
import { type CallsHealth, healthUsable, readCallsHealth } from "~/modules/calls/health"
import type {
  CALLS_UNAVAILABLE_REASONS,
  TRANSCRIPTION_UNAVAILABLE_REASONS,
} from "~/modules/calls/native-contract"
import { type CallOrgSettings, readCallSettings } from "~/modules/calls/settings"
import { resolvePushCredentials } from "~/modules/push/sender"
import { dictationAvailable } from "~/modules/voice/transcribe-service"

export type CallsUnavailableReason = (typeof CALLS_UNAVAILABLE_REASONS)[number]

export type TranscriptionUnavailableReason = (typeof TRANSCRIPTION_UNAVAILABLE_REASONS)[number]

export interface CallsCapability {
  available: boolean
  reason: CallsUnavailableReason | null
  /** The probe's own reason when it failed (not_ready, unreachable, key_rejected). */
  healthReason: string | null
  transcription: { available: boolean; reasons: TranscriptionUnavailableReason[] }
  ringing: { apns: boolean; fcm: boolean }
  settings: CallOrgSettings
}

export interface CapabilityDeps {
  configured: () => boolean
  /** The signalling URL clients connect to (LIVEKIT_PUBLIC_URL, else LIVEKIT_URL). */
  publicUrl: () => string | null
  health: () => Promise<CallsHealth | null>
  settings: (orgId: string) => Promise<CallOrgSettings>
  knowledgeOn: (orgId: string) => Promise<boolean>
  transcriptionModel: (orgId: string) => Promise<boolean>
  push: () => { apns: boolean; fcm: boolean }
  now: () => number
}

export const defaultCapabilityDeps: CapabilityDeps = {
  configured: () => liveKitConfig() !== null,
  publicUrl: () => liveKitConfig()?.publicUrl ?? null,
  health: () => readCallsHealth(),
  settings: readCallSettings,
  knowledgeOn: (orgId) => isAppActiveForOrgAsync(orgId, "knowledge"),
  transcriptionModel: (orgId) => dictationAvailable(orgId),
  push: () => {
    const creds = resolvePushCredentials()
    return { apns: !!creds.apns, fcm: !!creds.fcm }
  },
  now: () => Date.now(),
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])

/**
 * Browsers and phones reach the media server only over TLS from a deployment
 * served on a domain: `getUserMedia` needs a secure page, and a secure page
 * cannot open a plain `ws://` socket. So calls need a `wss://` signalling URL
 * (C7: "Calls need a domain with TLS"). A loopback `ws://` is allowed, since a
 * browser treats localhost as secure (local development).
 */
export function signallingUrlUsable(url: string | null): boolean {
  if (!url) return false
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol === "wss:") return true
  return parsed.protocol === "ws:" && LOOPBACK_HOSTS.has(parsed.hostname)
}

let depsOverride: Partial<CapabilityDeps> | null = null

function deps(): CapabilityDeps {
  return depsOverride ? { ...defaultCapabilityDeps, ...depsOverride } : defaultCapabilityDeps
}

/** The org's calls capability, with every reason Settings > Calls shows. */
export async function callsCapability(orgId: string): Promise<CallsCapability> {
  const d = deps()
  const settings = await d.settings(orgId)
  const ringing = d.push()
  const transcription = await transcriptionState(orgId, settings, d)
  if (!d.configured()) {
    return {
      available: false,
      reason: "not_configured",
      healthReason: null,
      transcription,
      ringing,
      settings,
    }
  }
  if (!signallingUrlUsable(d.publicUrl())) {
    return {
      available: false,
      reason: "needs_tls",
      healthReason: null,
      transcription,
      ringing,
      settings,
    }
  }
  const health = await d.health()
  let reason: CallsUnavailableReason | null = null
  if (!health) reason = "health_unknown"
  else if (!healthUsable(health, d.now())) reason = "media_server_unhealthy"
  else if (!settings.enabled) reason = "disabled_by_admin"
  return {
    available: reason === null,
    reason,
    healthReason: health && !health.ok ? health.reason : null,
    transcription,
    ringing,
    settings,
  }
}

async function transcriptionState(
  orgId: string,
  settings: CallOrgSettings,
  d: CapabilityDeps,
): Promise<CallsCapability["transcription"]> {
  const reasons: TranscriptionUnavailableReason[] = []
  if (!settings.transcriptionDefault) reasons.push("off_by_default")
  const [model, knowledge] = await Promise.all([
    d.transcriptionModel(orgId).catch(() => false),
    d.knowledgeOn(orgId).catch(() => false),
  ])
  if (!model) reasons.push("no_transcription_model")
  if (!knowledge) reasons.push("knowledge_app_off")
  return { available: reasons.length === 0, reasons }
}

export const CallsCapabilityTestAccess = {
  set(overrides: Partial<CapabilityDeps> | null): void {
    depsOverride = overrides
  },
}
