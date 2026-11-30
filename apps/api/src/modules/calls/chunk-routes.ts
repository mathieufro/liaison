// SPDX-License-Identifier: FSL-1.1-ALv2
//
//   POST /api/calls/:id/chunks   raw audio body (audio/webm or audio/mp4, 2 MB at most)
//     x-call-device       the device id the caller joined with
//     x-call-seq          the chunk's seq for that identity, from 0
//     x-call-captured-at  capture start, server clock ms (serverNowMs offset)
//     x-call-duration-ms  the chunk's length
//     x-call-final        1 on the device's last chunk (optional)
//
// Mounted on /api/calls with its own body limit (app.ts, CALL_CHUNK_MAX_BYTES:
// the generic /api cap is 1 MiB). Every check is in chunks.ts `ingestChunk`.
import type { Context } from "hono"
import { Hono } from "hono"
import { z } from "zod"
import type { AppEnv } from "~/app"
import { success } from "~/lib/response"
import { requireScope } from "~/middleware/require-scope"
import {
  CALL_CHUNK_MAX_BYTES,
  type ChunkCaller,
  chunkContentType,
  ingestChunk,
  parseChunkHeaders,
} from "~/modules/calls/chunks"
// Registers this route's native contract (the chunk headers and the answer).
import "~/modules/calls/native-contract"
import { CallError } from "~/modules/calls/service"
import { DEVICE_ID_PATTERN } from "~/modules/calls/tokens"

const uuid = z.string().uuid()

/**
 * A guest's room-bound session (D22). The guest session does not exist yet:
 * P5 fills this hook, and `ingestChunk` already holds a guest to its own room.
 */
export const guestChunkSession: {
  resolve: (c: Context<AppEnv>) => Promise<ChunkCaller | null>
} = { resolve: async () => null }

export const callChunkRoutes = new Hono<AppEnv>().post(
  "/:id/chunks",
  requireScope("kernel:threads:write"),
  async (c) => {
    const callId = uuid.safeParse(c.req.param("id"))
    if (!callId.success) throw new CallError(404, "call_not_found", "Call not found")
    const headers = parseChunkHeaders((name) => c.req.header(name))
    const contentType = chunkContentType(c.req.header("content-type"))
    let caller = await guestChunkSession.resolve(c)
    if (!caller) {
      const device = c.req.header("x-call-device") ?? ""
      if (!DEVICE_ID_PATTERN.test(device)) {
        throw new CallError(400, "bad_chunk_headers", "x-call-device is missing or malformed")
      }
      caller = { kind: "member", userId: c.get("userId"), deviceId: device }
    }
    const audio = new Uint8Array(await c.req.arrayBuffer())
    if (audio.byteLength > CALL_CHUNK_MAX_BYTES) {
      throw new CallError(413, "too_large", "A call chunk is at most 2 MB")
    }
    const result = await ingestChunk({
      orgId: c.get("orgId"),
      callId: callId.data,
      caller,
      headers,
      contentType,
      audio,
    })
    return success(c, result, undefined, result.stored ? 201 : 200)
  },
)
