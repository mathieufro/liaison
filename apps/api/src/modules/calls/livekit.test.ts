// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The room metadata contract v1 (spec S8): the payload every device reads,
// and the best-effort switch-off announcement (a refusal is logged, never thrown).
import { describe, expect, it } from "bun:test"
import {
  announceTranscriptionOff,
  callRoomMetadata,
  type LiveKitApi,
} from "~/modules/calls/livekit"

function fakeApi(update: LiveKitApi["updateRoomMetadata"]): LiveKitApi {
  return {
    createRoom: async () => {},
    updateRoomMetadata: update,
    listRooms: async () => [],
    deleteRoom: async () => {},
    revokeParticipant: async () => {},
    removeParticipant: async () => {},
    probeReady: async () => ({ ok: true, status: 200 }),
  }
}

const OFF_AT = new Date("2026-11-29T10:01:00.000Z")

describe("callRoomMetadata", () => {
  it("is exactly the v1 shape: transcribed, not yet switched off", () => {
    expect(callRoomMetadata({ transcription: true, transcriptionOffAt: null })).toBe(
      '{"v":1,"transcription":true,"transcriptionOffAt":null}',
    )
  })

  it("says off with the moment once switched off, even for a call that was transcribed", () => {
    expect(
      JSON.parse(callRoomMetadata({ transcription: true, transcriptionOffAt: OFF_AT })),
    ).toEqual({ v: 1, transcription: false, transcriptionOffAt: "2026-11-29T10:01:00.000Z" })
  })

  it("says off without a moment for a call never transcribed", () => {
    expect(
      JSON.parse(callRoomMetadata({ transcription: false, transcriptionOffAt: null })),
    ).toEqual({ v: 1, transcription: false, transcriptionOffAt: null })
  })
})

describe("announceTranscriptionOff", () => {
  it("writes the off payload to the call's room", async () => {
    const sent: Array<[string, string]> = []
    const ok = await announceTranscriptionOff(
      fakeApi(async (room, metadata) => {
        sent.push([room, metadata])
      }),
      { id: "call-1", transcriptionOffAt: OFF_AT },
    )
    expect(ok).toBe(true)
    expect(sent).toEqual([
      ["call-1", '{"v":1,"transcription":false,"transcriptionOffAt":"2026-11-29T10:01:00.000Z"}'],
    ])
  })

  it("swallows a media server failure and logs it with the call id", async () => {
    const warned: Array<{ obj: unknown; msg: string }> = []
    const logger = {
      warn: (obj: Record<string, unknown>, msg: string) => {
        warned.push({ obj, msg })
      },
    }
    const ok = await announceTranscriptionOff(
      fakeApi(async () => {
        throw new Error("twirp: unavailable")
      }),
      { id: "call-2", transcriptionOffAt: OFF_AT },
      logger,
    )
    expect(ok).toBe(false)
    expect(warned).toHaveLength(1)
    expect(warned[0]?.obj).toMatchObject({ callId: "call-2" })
  })

  it("does nothing without a media server", async () => {
    expect(await announceTranscriptionOff(null, { id: "call-3", transcriptionOffAt: OFF_AT })).toBe(
      false,
    )
  })
})
