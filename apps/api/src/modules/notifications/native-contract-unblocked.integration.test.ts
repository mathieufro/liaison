// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The routes the native apps gained for Settings > Notifications and Sidebar,
// joining from an invitation, the password reset, two-step verification
// enrollment, a record's discussion, a connection's stored settings and the
// workspace's Google client, asked as a native app asks them: under test every
// answer of a registered route is checked against its declared contract
// (lib/native-contract.ts), so a 2xx here is a contract-shaped answer and a
// declared refusal carries a declared code.
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from "bun:test"
import { app } from "~/app"
import * as minimal from "~/seed/tiers/minimal"
import { nativeRequest } from "~/tests/helpers/native-request"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

setDefaultTimeout(120_000)

let admin: minimal.Session

async function ask(
  method: string,
  path: string,
  json?: unknown,
  token: string | null = admin.bearer,
) {
  const res = await nativeRequest(app, `/api${path}`, {
    method,
    ...(token ? { token } : {}),
    ...(json !== undefined ? { json } : {}),
  })
  const text = await res.text()
  return {
    status: res.status,
    body: text === "" ? null : (JSON.parse(text) as { data?: any; error?: any }),
  }
}

async function ok(
  method: string,
  path: string,
  json?: unknown,
  token?: string | null,
): Promise<any> {
  const a = await ask(method, path, json, token === undefined ? admin.bearer : token)
  expect({ route: `${method} ${path}`, status: a.status, error: a.body?.error }).toEqual({
    route: `${method} ${path}`,
    status: 200,
    error: undefined,
  })
  return a.body?.data
}

beforeAll(async () => {
  await acquireTestLock()
  admin = await minimal.adminSession((await createTestOrg()).id)
})
afterAll(releaseTestLock)

describe("the unblocked native routes answer their contract", () => {
  it("notification settings, conversations and on call", async () => {
    const settings = await ok("GET", "/notifications/settings")
    const group = settings.groups[0].id as string
    const muted = await ok("PATCH", "/notifications/settings", { mutedGroups: { [group]: true } })
    expect(muted.mutedGroups).toContain(group)
    expect(muted.kindModes[group]).toBe("off")
    await ok("PATCH", "/notifications/settings", {
      workHours: { start: "09:00", end: "18:00", days: [1, 2, 3, 4, 5] },
      digestCadence: "hourly",
    })
    const bad = await ask("PATCH", "/notifications/settings", { grid: { nope: { push: true } } })
    expect(bad.status).toBe(400)
    expect(bad.body?.error?.code).toBe("VALIDATION_ERROR")
    const conversations = await ok("GET", "/notifications/conversations")
    expect(conversations.muted).toEqual([])
    const onCall = await ok("GET", "/notifications/on-call")
    expect(onCall.canEdit).toBe(true)
    const set = await ok("PUT", "/notifications/on-call", { userIds: [admin.userId] })
    expect(set.source).toBe("list")
    await ok("PUT", "/notifications/on-call", { userIds: [] })
  })

  it("the person's own sidebar list", async () => {
    const saved = await ok("PUT", "/user/preferences/hidden-apps", { hiddenSidebarApps: ["mail"] })
    expect(saved.hiddenSidebarApps).toEqual(["mail"])
    const prefs = await ok("GET", "/user/preferences")
    expect(prefs.hiddenSidebarApps).toEqual(["mail"])
    await ok("PUT", "/user/preferences/hidden-apps", { hiddenSidebarApps: [] })
  })

  it("a record's discussion opens for a record the caller sees", async () => {
    const contact = await ok("POST", "/contacts/resolve", { email: "discussion@example.test" })
    const opened = await ok("POST", "/threads/entity-discussion", {
      app: "kernel",
      entityType: "contact",
      entityId: contact.id,
    })
    expect(typeof opened.threadId).toBe("string")
    const again = await ok("POST", "/threads/entity-discussion", {
      app: "kernel",
      entityType: "contact",
      entityId: contact.id,
    })
    expect(again).toEqual({ threadId: opened.threadId, created: false })
    const unseen = await ask("POST", "/threads/entity-discussion", {
      app: "kernel",
      entityType: "contact",
      entityId: "00000000-0000-4000-8000-000000000000",
    })
    expect(unseen.status).toBe(404)
    expect(unseen.body?.error?.code).toBe("not_found")
    const undeclared = await ask("POST", "/threads/entity-discussion", {
      app: "kernel",
      entityType: "nothing",
      entityId: "x",
    })
    expect(undeclared.status).toBe(422)
  })

  it("the Google client and a connection's settings", async () => {
    const google = await ok("GET", "/settings/integrations/google")
    expect(google.provider).toBe("google")
    await ok("DELETE", "/settings/integrations/google")
    const missing = await ask("GET", "/connections/00000000-0000-4000-8000-000000000000/settings")
    expect(missing.status).toBe(404)
  })

  it("the signed-out routes: invitation, reset", async () => {
    const invite = await ask(
      "GET",
      "/auth/invites/AbCdEfGhIjKlMnOpQrSt12/validate",
      undefined,
      null,
    )
    expect(invite.status).toBe(404)
    const join = await ask(
      "POST",
      "/auth/register",
      { inviteToken: "AbCdEfGhIjKlMnOpQrSt12", name: "Ada" },
      null,
    )
    expect(join.status).toBe(400)
    const reset = await ok(
      "POST",
      "/auth/password-reset/request",
      { email: "nobody-here@example.test" },
      null,
    )
    expect(typeof reset.message).toBe("string")
    const confirm = await ask(
      "POST",
      "/auth/password-reset/confirm",
      { token: "not-a-token", newPassword: "longenough1" },
      null,
    )
    expect(confirm.status).toBe(400)
  })

  it("two-step verification setup needs the emailed code", async () => {
    const sent = await ok("POST", "/auth/totp/step-up", {})
    expect(sent.sent).toBe(true)
    const wrong = await ask("POST", "/auth/totp/setup", { stepUpCode: "000000" })
    expect(wrong.status).toBe(422)
    const confirm = await ask("POST", "/auth/totp/confirm", { code: "000000" })
    expect(confirm.status).toBe(400)
  })
})
