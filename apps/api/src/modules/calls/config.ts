// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The media server this deployment talks to (spec C1): where the API reaches
// LiveKit's Twirp API, the signalling URL clients connect to, and the key pair
// that signs tokens and authenticates API calls. All four come from the
// environment (lib/env.ts); without the URL, key and secret, calls are not
// configured and the capability is false everywhere (S20).
//
// What a deployment opens for the media server (the self-hosting docs cite
// these lines; the compose service and the edge ship with the deploy phase):
//   - DNS: one name for signalling (`rtc.<domain>`, LIVEKIT_PUBLIC_URL, wss)
//     and one for TURN (`turn.<domain>`).
//   - UDP 50000-60000: media (RTP over ICE).
//   - TCP 7881: media over TCP when UDP is blocked.
//   - UDP 3478: TURN/UDP.
//   - TCP 443: TURN/TLS for networks that allow nothing else, through a
//     layer-4 (SNI) edge in front of the web server, so the web server keeps
//     443 for HTTPS.
//   - Egress: about 50 Mbit/s for a 10-person call with every camera on,
//     about 5 Mbit/s for 10 people on audio only (measured on a 4 vCPU box,
//     which stayed under 15 % CPU). Rooms hold 25 people (livekit.ts).
import { env } from "~/lib/env"

export interface LiveKitConfig {
  /** Where this server reaches LiveKit's HTTP and Twirp API (http(s)://host:7880). */
  apiUrl: string
  /** The signalling URL a client connects to (wss://rtc.<domain>). */
  publicUrl: string
  apiKey: string
  apiSecret: string
}

interface LiveKitEnv {
  LIVEKIT_URL?: string
  LIVEKIT_PUBLIC_URL?: string
  LIVEKIT_API_KEY?: string
  LIVEKIT_API_SECRET?: string
}

let override: LiveKitConfig | null | undefined

/** The configured media server, or null when calls are not configured. */
export function liveKitConfig(source: LiveKitEnv = env): LiveKitConfig | null {
  if (override !== undefined) return override
  const apiUrl = source.LIVEKIT_URL
  const apiKey = source.LIVEKIT_API_KEY
  const apiSecret = source.LIVEKIT_API_SECRET
  if (!apiUrl || !apiKey || !apiSecret) return null
  return { apiUrl, publicUrl: source.LIVEKIT_PUBLIC_URL ?? apiUrl, apiKey, apiSecret }
}

export const CallsConfigTestAccess = {
  /** Pin the config (null: not configured); `undefined` goes back to the environment. */
  set(config: LiveKitConfig | null | undefined): void {
    override = config
  },
}
