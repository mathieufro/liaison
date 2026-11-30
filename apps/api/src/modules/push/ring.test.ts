// SPDX-License-Identifier: FSL-1.1-ALv2
//
// sendRing against real push_tokens rows (D20): which tokens a ring reaches,
// and that the notification fanout never sees a VoIP token (S32).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { sql } from "~/db"
import { withPrivilegedDb } from "~/db/privileged"
import { loadTokens } from "~/modules/push/fanout-consumer"
import { sendRing } from "~/modules/push/ring"
import { type PushCredentials, PushSenderTestAccess } from "~/modules/push/sender"
import { FakePushTransport } from "~/modules/push/transport-fake"
import { seedPushTokenRow } from "~/seed/factories/people/push-tokens"
import * as minimal from "~/seed/tiers/minimal"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

// sender.test.ts holds the real-key fixtures; the ring here only needs APNs
// (FCM's OAuth exchange is covered there), so Android goes "disabled".
const APNS_P8 = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgUb0uv3OqGawflNEa
44vN6HM1BtQeigQswWPnFyTwxcOhRANCAARgaihBMqP+jkRZDO9khtNjkb5STk7t
RCt9BYmiMv1q1T/yrylSx0lHCBHES+dGySDgmAV+LhW060oAsKZyvtnX
-----END PRIVATE KEY-----`
const credentials: PushCredentials = {
  apns: { keyId: "ABC1234567", teamId: "TEAM123456", bundleId: "com.liaison.app", key: APNS_P8 },
}

describe("sendRing", () => {
  let callee: minimal.Session
  let orgId = ""

  const ring = () => ({
    orgId,
    userId: callee.userId,
    callId: "c0ffee00-0000-4000-8000-000000000002",
    threadId: "8e0b6d6e-0e0f-4f1e-9c2a-0a1b2c3d4e5f",
    callerName: "Alice",
    expiresAt: new Date(Date.now() + 45_000),
  })

  const insert = (platform: "ios" | "android", token: string, kind: "alert" | "voip") =>
    seedPushTokenRow({ orgId, userId: callee.userId, platform, token, kind })

  beforeAll(async () => {
    await acquireTestLock()
    const org = await createTestOrg()
    orgId = org.id
    callee = await minimal.session(org.id, { role: "member" })
  })
  afterAll(async () => {
    await sql`DELETE FROM kernel.push_tokens WHERE org_id = ${orgId}`
    await releaseTestLock()
  })
  beforeEach(() => PushSenderTestAccess.resetDisabledNotice())
  afterEach(async () => {
    await sql`DELETE FROM kernel.push_tokens WHERE org_id = ${orgId}`
  })

  it("rings the iPhone's VoIP token and never its alert token", async () => {
    await insert("ios", "ios-alert", "alert")
    await insert("ios", "ios-voip", "voip")
    const transport = new FakePushTransport()
    transport.enqueue({ status: 200, body: "" })
    const counts = await withPrivilegedDb(orgId, "test-ring", (tx) =>
      sendRing(tx, ring(), { transport, credentials }),
    )
    expect(counts).toEqual({ apns: 1, fcm: 0 })
    expect(transport.requests.map((r) => r.url)).toEqual([
      "https://api.push.apple.com/3/device/ios-voip",
    ])
    expect(transport.requests[0].headers["apns-push-type"]).toBe("voip")
  })

  it("reaches an Android phone's ordinary token (no credentials: nothing sent, zero counted)", async () => {
    await insert("android", "android-alert", "alert")
    const transport = new FakePushTransport()
    const counts = await withPrivilegedDb(orgId, "test-ring", (tx) =>
      sendRing(tx, ring(), { transport, credentials, onDisabled: () => {} }),
    )
    expect(counts).toEqual({ apns: 0, fcm: 0 })
    expect(transport.requests).toHaveLength(0)
  })

  it("a dead VoIP token is deleted, a person with no phone gets nothing", async () => {
    await insert("ios", "ios-voip-dead", "voip")
    const transport = new FakePushTransport()
    transport.enqueue({ status: 410, body: '{"reason":"Unregistered"}' })
    const counts = await withPrivilegedDb(orgId, "test-ring", (tx) =>
      sendRing(tx, ring(), { transport, credentials }),
    )
    expect(counts).toEqual({ apns: 0, fcm: 0 })
    const left = await sql`SELECT 1 FROM kernel.push_tokens WHERE org_id = ${orgId}`
    expect(left).toHaveLength(0)
    const none = await withPrivilegedDb(orgId, "test-ring", (tx) =>
      sendRing(tx, ring(), { transport, credentials }),
    )
    expect(none).toEqual({ apns: 0, fcm: 0 })
  })

  it("the notification fanout never loads a VoIP token (S32)", async () => {
    await insert("ios", "ios-alert", "alert")
    await insert("ios", "ios-voip", "voip")
    const tokens = await loadTokens(orgId, [callee.userId])
    expect(tokens.map((t) => t.token)).toEqual(["ios-alert"])
  })
})
