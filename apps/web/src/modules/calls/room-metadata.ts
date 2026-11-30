// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The call room's metadata (spec S8), contract v1, as the server writes it
// (apps/api/src/modules/calls/livekit.ts, `callRoomMetadata`):
//
//   {"v":1,"transcription":boolean,"transcriptionOffAt":string|null}
//
// Read from `room.metadata` on connect and on every RoomMetadataChanged. It
// reaches a device over its media connection, so the recorder stops even when
// the app socket that carries the call's events is asleep or missed a frame.

export interface CallRoomMetadata {
  transcription: boolean
  transcriptionOffAt: string | null
}

/** The v1 metadata, or null for an empty, unreadable or unknown-version one. */
export function parseCallRoomMetadata(raw: string | null | undefined): CallRoomMetadata | null {
  if (!raw) return null
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof body !== "object" || body === null) return null
  if (!("v" in body) || body.v !== 1) return null
  if (!("transcription" in body) || typeof body.transcription !== "boolean") return null
  const transcription = body.transcription
  const offAt = "transcriptionOffAt" in body ? body.transcriptionOffAt : null
  return { transcription, transcriptionOffAt: typeof offAt === "string" ? offAt : null }
}

/** True when the metadata says this call is not (or no longer) transcribed. */
export function transcriptionOffIn(raw: string | null | undefined): boolean {
  const meta = parseCallRoomMetadata(raw)
  return meta !== null && (!meta.transcription || meta.transcriptionOffAt !== null)
}
