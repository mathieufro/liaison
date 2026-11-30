// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The calls capability (S20, D14, D23): false without a configured media
// server, false when its last probe failed or is stale, false when the org
// switched calls off; transcription says why it is off.
import { afterEach, describe, expect, it } from "bun:test"
import { CallsCapabilityTestAccess, callsCapability } from "~/modules/calls/capability"

const NOW = 1_000_000
const ok = { ok: true, reason: "ok" as const, checkedAt: NOW - 5_000 }
const base = {
  configured: () => true,
  publicUrl: () => "wss://rtc.example.test",
  health: async () => ok,
  settings: async () => ({ enabled: true, transcriptionDefault: true }),
  knowledgeOn: async () => true,
  transcriptionModel: async () => true,
  push: () => ({ apns: true, fcm: false }),
  now: () => NOW,
}

afterEach(() => CallsCapabilityTestAccess.set(null))

describe("calls capability", () => {
  it("available with a configured, healthy server and calls on", async () => {
    CallsCapabilityTestAccess.set(base)
    const cap = await callsCapability("org")
    expect(cap).toMatchObject({
      available: true,
      reason: null,
      transcription: { available: true, reasons: [] },
      ringing: { apns: true, fcm: false },
    })
  })

  it("false without LIVEKIT_* configured, and the probe is never read", async () => {
    let read = false
    CallsCapabilityTestAccess.set({
      ...base,
      configured: () => false,
      health: async () => {
        read = true
        return ok
      },
    })
    expect(await callsCapability("org")).toMatchObject({
      available: false,
      reason: "not_configured",
    })
    expect(read).toBe(false)
  })

  it("false with needs_tls when the signalling URL is missing or not wss://", async () => {
    let read = false
    for (const url of [
      null,
      "http://127.0.0.1:7880",
      "ws://rtc.example.test",
      "https://rtc.example.test",
      "not a url",
    ]) {
      CallsCapabilityTestAccess.set({
        ...base,
        publicUrl: () => url,
        health: async () => {
          read = true
          return ok
        },
      })
      expect(await callsCapability("org")).toMatchObject({ available: false, reason: "needs_tls" })
    }
    expect(read).toBe(false)
  })

  it("a loopback ws:// signalling URL is usable (local development)", async () => {
    for (const url of ["ws://localhost:7880", "ws://127.0.0.1:7880"]) {
      CallsCapabilityTestAccess.set({ ...base, publicUrl: () => url })
      expect(await callsCapability("org")).toMatchObject({ available: true, reason: null })
    }
  })

  it("false when the probe failed, is stale, or never ran", async () => {
    CallsCapabilityTestAccess.set({
      ...base,
      health: async () => ({ ok: false, reason: "not_ready" as const, checkedAt: NOW }),
    })
    expect(await callsCapability("org")).toMatchObject({
      available: false,
      reason: "media_server_unhealthy",
      healthReason: "not_ready",
    })
    CallsCapabilityTestAccess.set({
      ...base,
      health: async () => ({ ...ok, checkedAt: NOW - 61_000 }),
    })
    expect(await callsCapability("org")).toMatchObject({
      available: false,
      reason: "media_server_unhealthy",
    })
    CallsCapabilityTestAccess.set({ ...base, health: async () => null })
    expect(await callsCapability("org")).toMatchObject({
      available: false,
      reason: "health_unknown",
    })
  })

  it("false when an admin switched calls off", async () => {
    CallsCapabilityTestAccess.set({
      ...base,
      settings: async () => ({ enabled: false, transcriptionDefault: true }),
    })
    expect(await callsCapability("org")).toMatchObject({
      available: false,
      reason: "disabled_by_admin",
    })
  })

  it("transcription is off without the Knowledge app or a transcription model, with each reason", async () => {
    CallsCapabilityTestAccess.set({
      ...base,
      knowledgeOn: async () => false,
      transcriptionModel: async () => false,
    })
    const cap = await callsCapability("org")
    expect(cap.available).toBe(true)
    expect(cap.transcription).toEqual({
      available: false,
      reasons: ["no_transcription_model", "knowledge_app_off"],
    })
  })
})
