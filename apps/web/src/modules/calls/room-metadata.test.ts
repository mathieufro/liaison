// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Reading the call room's metadata, contract v1 (spec S8).
import { describe, expect, it } from "vitest"
import { parseCallRoomMetadata, transcriptionOffIn } from "./room-metadata"

describe("call room metadata v1", () => {
  it("reads the transcription state", () => {
    expect(parseCallRoomMetadata('{"v":1,"transcription":true,"transcriptionOffAt":null}')).toEqual(
      { transcription: true, transcriptionOffAt: null },
    )
    expect(
      transcriptionOffIn(
        '{"v":1,"transcription":false,"transcriptionOffAt":"2026-11-29T10:01:00Z"}',
      ),
    ).toBe(true)
    expect(transcriptionOffIn('{"v":1,"transcription":true,"transcriptionOffAt":null}')).toBe(false)
  })

  it("ignores empty, broken or unknown-version metadata", () => {
    for (const raw of [undefined, "", "nope", "null", "[]", '{"v":2,"transcription":false}']) {
      expect(parseCallRoomMetadata(raw)).toBeNull()
      expect(transcriptionOffIn(raw)).toBe(false)
    }
  })
})
