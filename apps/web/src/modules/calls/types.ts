// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The calls API as the web sees it (apps/api/src/modules/calls/routes.ts,
// service.ts `CallView` / `JoinGrant`, infra/websocket.ts ring frames).

export type CallStatus =
  | "scheduled"
  | "ringing"
  | "active"
  | "ended"
  | "missed"
  | "declined"
  | "failed"

export interface CallView {
  id: string
  threadId: string
  status: CallStatus
  startedBy: string | null
  startedAt: string | null
  endedAt: string | null
  transcription: boolean
  transcriptionOffAt: string | null
}

/** What start and join answer: the media token and the clock reading (R1-C9). */
export interface JoinGrant {
  call: CallView
  token: string
  url: string
  identity: string
  serverNowMs: number
  /** Authenticates the closing sendBeacon to /api/call-beacon/leave. */
  leaveToken: string
}

/** `GET /api/calls/capability`. */
export interface CallsCapability {
  available: boolean
  reason: string | null
  transcription: boolean
}

/** A ring reached this device (every device of the person rung). */
export interface CallRingFrame {
  type: "call_ring"
  callId: string
  threadId: string
  callerId: string
  callerName: string
  /** Deadline, server epoch ms. */
  expiresAt: number
  /** The call the callee is already in, if any ("in another call"). */
  inCallId: string | null
}

export interface CallRingCancelFrame {
  type: "call_ring_cancel"
  callId: string
  reason: "answered" | "declined" | "cancelled" | "expired"
}

/** `kernel/call/{started,updated,ended}` event data (service.ts `eventData`). */
export interface CallEventData {
  callId: string
  threadId: string
  status: CallStatus
  startedBy: string | null
  transcription: boolean
  transcriptionOffAt: string | null
  /** On a join: the identity that joined and when (server ms), D32's order. */
  joinedIdentity?: string
  joinedAtMs?: number
  /** The call's guests changed (an invite, a withdrawal): read them again. */
  guestsChanged?: boolean
}

/** The call card's metadata (api service.ts `cardMetadata`): never summary text (D16). */
export interface CallCardMeta {
  type: "call"
  callId: string
  status: CallStatus
  startedBy: string | null
  startedAt: string | null
  endedAt: string | null
  /** A scheduled meeting's start (status `scheduled`, S16). */
  scheduledAt?: string | null
  durationSec: number | null
  /** Everyone who joined (the call members, D16). */
  participantIds: string[]
  /** Who is in the call right now; empty once it ended. */
  inCallIds?: string[]
  transcriptionOffAt: string | null
  hasSummary: boolean
  transcript?: "pending" | "available" | "off"
  transcriptOffReason?: "transcription_off" | "knowledge_app_off" | "nothing_transcribed"
  /** The transcript's Knowledge document, shared with the call members only. */
  transcriptDocumentId: string | null
  /** The summary's Knowledge document, shared with the call members only. */
  summaryDocumentId: string | null
}

/** `GET /api/settings/calls` (api capability.ts `CallsCapability`). */
export interface CallSettingsView {
  available: boolean
  reason:
    | "not_configured"
    | "needs_tls"
    | "media_server_unhealthy"
    | "health_unknown"
    | "disabled_by_admin"
    | null
  healthReason: string | null
  transcription: {
    available: boolean
    reasons: Array<"off_by_default" | "no_transcription_model" | "knowledge_app_off">
  }
  ringing: { apns: boolean; fcm: boolean }
  settings: { enabled: boolean; transcriptionDefault: boolean }
}
