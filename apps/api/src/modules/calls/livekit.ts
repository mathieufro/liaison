// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The calls module's whole view of the media server: room lifecycle and
// participant removal over LiveKit's Twirp API (livekit-server-sdk 2.20.1,
// RoomServiceClient), and the HTTP readiness probe (`GET /` answers 200 when
// the server is ready, 406 while it is not). Tests replace it at this boundary
// (`CallsLiveKitTestAccess.set`), so no media server is needed to test calls.
import { RoomServiceClient } from "livekit-server-sdk"
import { rootLogger } from "~/lib/logger"
import { type LiveKitConfig, liveKitConfig } from "~/modules/calls/config"

const log = rootLogger.child({ module: "calls-livekit" })

/** A room as the API lists it. */
export interface LiveKitRoom {
  name: string
  numParticipants: number
}

export interface LiveKitApi {
  createRoom(room: {
    name: string
    maxParticipants: number
    emptyTimeoutSec: number
    /** The room's metadata at creation (`callRoomMetadata`). */
    metadata: string
  }): Promise<void>
  /** Replace the room's metadata; every device in the room gets RoomMetadataChanged. */
  updateRoomMetadata(room: string, metadata: string): Promise<void>
  listRooms(names?: string[]): Promise<LiveKitRoom[]>
  deleteRoom(name: string): Promise<void>
  /** Take every permission away (no publish, no subscribe): the first half of a removal (D19). */
  revokeParticipant(room: string, identity: string): Promise<void>
  removeParticipant(room: string, identity: string): Promise<void>
  /** `GET /` on the server's HTTP port: true when it answered 200 within the timeout. */
  probeReady(timeoutMs: number): Promise<{ ok: boolean; status: number | null; error?: string }>
}

/** Rooms hold at most this many people (R1-S5). */
export const CALL_ROOM_MAX_PARTICIPANTS = 25
/** An empty room closes after this long (the last person left, or nobody came). */
export const CALL_ROOM_EMPTY_TIMEOUT_SEC = 120

/**
 * THE ROOM METADATA CONTRACT, v1 (spec S8). The server keeps the call's
 * transcription state in its LiveKit room's metadata, a JSON string:
 *
 *   {"v":1,"transcription":true,"transcriptionOffAt":null}
 *   {"v":1,"transcription":false,"transcriptionOffAt":"2026-11-29T10:01:00.000Z"}
 *
 * `transcription` is true while this call is being transcribed; false when it
 * never was or was switched off. `transcriptionOffAt` is the ISO moment it was
 * switched off (null when it was not). Every device in the call receives it
 * over its media connection: `room.metadata` on connect, RoomMetadataChanged
 * after. A device stops its transcript recorder as soon as it reads
 * `transcription: false`, even while its app socket sleeps (a locked phone).
 * Clients ignore a `v` they do not know and unknown keys. The chunk route's
 * refusal of chunks captured at or after `transcription_off_at` stays the hard
 * guarantee; this signal is the fast path.
 */
export interface CallRoomMetadataV1 {
  v: 1
  transcription: boolean
  transcriptionOffAt: string | null
}

/** The room metadata for a call's current transcription state (contract v1). */
export function callRoomMetadata(call: {
  transcription: boolean
  transcriptionOffAt: Date | null
}): string {
  const body: CallRoomMetadataV1 = {
    v: 1,
    transcription: call.transcription && call.transcriptionOffAt === null,
    transcriptionOffAt: call.transcriptionOffAt?.toISOString() ?? null,
  }
  return JSON.stringify(body)
}

/** A media server slower than this never holds up the switch-off's answer. */
const ROOM_METADATA_TIMEOUT_MS = 3_000

/**
 * Tell every device in the room that transcription is off, after the write
 * committed. Best effort: a failure (or no media server) is logged and
 * swallowed, never failing the caller. True when the room took it.
 */
export async function announceTranscriptionOff(
  api: LiveKitApi | null,
  call: { id: string; transcriptionOffAt: Date },
  logger: { warn: (obj: Record<string, unknown>, msg: string) => void } = log,
): Promise<boolean> {
  if (!api) return false
  try {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`no answer within ${ROOM_METADATA_TIMEOUT_MS} ms`)),
        ROOM_METADATA_TIMEOUT_MS,
      )
    })
    try {
      await Promise.race([
        api.updateRoomMetadata(
          call.id,
          callRoomMetadata({ transcription: false, transcriptionOffAt: call.transcriptionOffAt }),
        ),
        timeout,
      ])
    } finally {
      clearTimeout(timer)
    }
    return true
  } catch (err) {
    logger.warn({ err, callId: call.id }, "room metadata not updated (transcription off)")
    return false
  }
}

function sdkApi(config: LiveKitConfig): LiveKitApi {
  const client = new RoomServiceClient(config.apiUrl, config.apiKey, config.apiSecret)
  return {
    async createRoom(room) {
      await client.createRoom({
        name: room.name,
        maxParticipants: room.maxParticipants,
        emptyTimeout: room.emptyTimeoutSec,
        metadata: room.metadata,
      })
    },
    async updateRoomMetadata(room, metadata) {
      await client.updateRoomMetadata(room, metadata)
    },
    async listRooms(names) {
      const rooms = await client.listRooms(names)
      return rooms.map((r) => ({ name: r.name, numParticipants: r.numParticipants }))
    },
    async deleteRoom(name) {
      await client.deleteRoom(name)
    },
    async revokeParticipant(room, identity) {
      await client.updateParticipant(room, identity, {
        permission: {
          canPublish: false,
          canSubscribe: false,
          canPublishData: false,
          canUpdateMetadata: false,
          canPublishSources: [],
        },
      })
    },
    async removeParticipant(room, identity) {
      await client.removeParticipant(room, identity)
    },
    async probeReady(timeoutMs) {
      try {
        const res = await fetch(new URL("/", config.apiUrl), {
          signal: AbortSignal.timeout(timeoutMs),
        })
        return { ok: res.status === 200, status: res.status }
      } catch (err) {
        return { ok: false, status: null, error: err instanceof Error ? err.message : String(err) }
      }
    },
  }
}

let override: LiveKitApi | null = null
let cached: { config: LiveKitConfig; api: LiveKitApi } | null = null

/** The media server's API, or null when calls are not configured. */
export function liveKitApi(): LiveKitApi | null {
  if (override) return override
  const config = liveKitConfig()
  if (!config) return null
  const same =
    cached &&
    cached.config.apiUrl === config.apiUrl &&
    cached.config.apiKey === config.apiKey &&
    cached.config.apiSecret === config.apiSecret
  if (!cached || !same) cached = { config, api: sdkApi(config) }
  return cached.api
}

export const CallsLiveKitTestAccess = {
  set(api: LiveKitApi | null): void {
    override = api
  },
}
