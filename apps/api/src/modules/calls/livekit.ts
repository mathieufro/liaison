// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The calls module's whole view of the media server: room lifecycle and
// participant removal over LiveKit's Twirp API (livekit-server-sdk 2.20.1,
// RoomServiceClient), and the HTTP readiness probe (`GET /` answers 200 when
// the server is ready, 406 while it is not). Tests replace it at this boundary
// (`CallsLiveKitTestAccess.set`), so no media server is needed to test calls.
import { RoomServiceClient } from "livekit-server-sdk"
import { type LiveKitConfig, liveKitConfig } from "~/modules/calls/config"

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
  }): Promise<void>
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

function sdkApi(config: LiveKitConfig): LiveKitApi {
  const client = new RoomServiceClient(config.apiUrl, config.apiKey, config.apiSecret)
  return {
    async createRoom(room) {
      await client.createRoom({
        name: room.name,
        maxParticipants: room.maxParticipants,
        emptyTimeout: room.emptyTimeoutSec,
      })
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
