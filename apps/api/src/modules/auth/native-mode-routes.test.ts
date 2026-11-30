// SPDX-License-Identifier: FSL-1.1-ALv2
//
// NATIVE MODE END TO END (S11, S18, S10, S31), through the real app.
//
// Native mode is a token DELIVERY decision, never an authorization one
// (lib/response.ts). A request in native mode (`X-Liaison-Native: 1`, no
// Origin, no Sec-Fetch-*, no refresh cookie) gets its refresh token in the body
// and never a cookie, and presents it back in the X-Liaison-Refresh header or
// the body. The marker with any browser signal gets no body token and the
// refresh route refuses it. Without the marker nothing changes: the browser
// keeps its HttpOnly cookie, the wrapped shells keep their app-origin path.
//
// Ending a sign-in (logout, or reuse revoking its refresh family) also ends the
// push delivery registered under it; a signed-out phone can unregister with its
// receipt credential alone.
//
// NOTE: the test env sets EXPOSE_REFRESH_TOKEN_IN_BODY=true (tests/test-env-
// defaults.ts), so a plain no-Origin call gets the body copy too. That is what
// makes "no body token" below a real assertion: refused native mode drops the
// body copy even under that escape hatch.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { createHash } from "node:crypto"
import { Hono } from "hono"
import { type AppEnv, app, failedRequestBindings } from "~/app"
import { sql } from "~/db"
import { withSystemDb } from "~/db/privileged"
import type { EmailMessage, EmailProvider } from "~/infra/email"
import { ConsoleEmailProvider, getEmailProvider, setEmailProvider } from "~/infra/email"
import { hashToken } from "~/lib/crypto"
import { env } from "~/lib/env"
import { redis } from "~/lib/redis"
import { NATIVE_MODE_HEADER, REFRESH_TOKEN_HEADER } from "~/lib/response"
import { REQUEST_ID_HEADER, requestIdMiddleware } from "~/middleware/request-id"
import { serializeExchangePayload } from "~/modules/auth/oauth-routes"
import { CLIENT_UPDATE_REQUIRED } from "~/modules/client-policy/minimum"
import { sweepPushDeliveryOfEndedFamilies } from "~/modules/push/end-user-push"
import { acquireTestLock, clearRedisPatterns, releaseTestLock } from "~/tests/route-test-setup"

const EMAIL = "native-mode@test.com"
const PASSWORD = "testpass123"
const NATIVE = { "Content-Type": "application/json", [NATIVE_MODE_HEADER]: "1" }
const UA = "Liaison/2.0.0 (ios)"

interface Tokens {
  accessToken: string
  refreshToken?: string
}

function setCookies(res: Response): string[] {
  return res.headers.getSetCookie()
}

function hasRefreshCookie(res: Response): boolean {
  return setCookies(res).some(
    (v) => v.startsWith("liaison_rt=") || v.startsWith("__Host-liaison_rt="),
  )
}

async function data<T>(res: Response): Promise<T> {
  return ((await res.json()) as { data: T }).data
}

function login(headers: Record<string, string>) {
  return app.request("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": UA, ...headers },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  })
}

async function nativeLogin(): Promise<Required<Tokens>> {
  const res = await login(NATIVE)
  expect(res.status).toBe(200)
  const tokens = await data<Tokens>(res)
  expect(typeof tokens.refreshToken).toBe("string")
  return tokens as Required<Tokens>
}

function nativeRefresh(refreshToken: string, extra: Record<string, string> = {}) {
  return app.request("/api/auth/refresh", {
    method: "POST",
    headers: { ...NATIVE, "User-Agent": UA, [REFRESH_TOKEN_HEADER]: refreshToken, ...extra },
    body: "{}",
  })
}

async function registerPush(accessToken: string, token: string, app_?: "native" | "capacitor") {
  const res = await app.request("/api/push/tokens", {
    method: "POST",
    headers: { ...NATIVE, Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ platform: "ios", token, ...(app_ ? { app: app_ } : {}) }),
  })
  expect(res.status).toBe(201)
  return data<{ id: string; receiptCredential: string }>(res)
}

/** The iPhone's PushKit token, paired with its alert row (`alertId`), as the native app registers it. */
async function registerVoip(accessToken: string, token: string, alertId: string) {
  const res = await app.request("/api/push/tokens", {
    method: "POST",
    headers: { ...NATIVE, Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({
      platform: "ios",
      token,
      kind: "voip",
      app: "native",
      pairedTokenId: alertId,
    }),
  })
  expect(res.status).toBe(201)
  return data<{ id: string; receiptCredential: null }>(res)
}

async function pushRow(id: string) {
  const [row] = await sql<
    { id: string; app: string; session_family_id: string | null }[]
  >`SELECT id, app, session_family_id FROM kernel.push_tokens WHERE id = ${id}`
  return row ?? null
}

async function liveCredentials(deviceId: string): Promise<number> {
  const [row] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM kernel.notification_device_credentials
    WHERE device_id = ${deviceId} AND revoked_at IS NULL`
  return row.n
}

async function familyOf(refreshToken: string): Promise<string> {
  const [row] = await sql<{ family: string }[]>`
    SELECT COALESCE(family_id, id)::text AS family FROM kernel.sessions
    WHERE refresh_token_hash = ${hashToken(refreshToken)}`
  return row.family
}

describe("native mode", () => {
  beforeAll(async () => {
    await acquireTestLock()
    const res = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD, name: "Native Mode" }),
    })
    expect(res.status).toBe(200)
  })

  beforeEach(async () => {
    await clearRedisPatterns(["bruteforce:*", "magic:*", "magic-rate:*", "magic-verify-rate:*"])
  })

  afterAll(async () => {
    await releaseTestLock()
  })

  describe("delivery on sign-in", () => {
    it("native mode: the refresh token in the body, and no Set-Cookie at all", async () => {
      const res = await login(NATIVE)
      expect(res.status).toBe(200)
      const tokens = await data<Tokens>(res)
      expect(typeof tokens.accessToken).toBe("string")
      expect(typeof tokens.refreshToken).toBe("string")
      expect(setCookies(res)).toEqual([])
    })

    it("marker + Origin (same origin, cross origin, null): no body token", async () => {
      for (const origin of [new URL(env.BASE_URL).origin, "https://evil.example", "null"]) {
        const res = await login({ [NATIVE_MODE_HEADER]: "1", Origin: origin })
        expect(res.status).toBe(200)
        expect((await data<Tokens>(res)).refreshToken).toBeUndefined()
      }
    })

    it("marker + Sec-Fetch-Site: no body token", async () => {
      const res = await login({ [NATIVE_MODE_HEADER]: "1", "Sec-Fetch-Site": "same-origin" })
      expect(res.status).toBe(200)
      expect((await data<Tokens>(res)).refreshToken).toBeUndefined()
    })

    it("marker + Sec-Fetch-Mode alone: no body token", async () => {
      const res = await login({ [NATIVE_MODE_HEADER]: "1", "Sec-Fetch-Mode": "cors" })
      expect(res.status).toBe(200)
      expect((await data<Tokens>(res)).refreshToken).toBeUndefined()
    })

    it("marker + a refresh cookie: no body token", async () => {
      const res = await login({ [NATIVE_MODE_HEADER]: "1", Cookie: "liaison_rt=planted" })
      expect(res.status).toBe(200)
      expect((await data<Tokens>(res)).refreshToken).toBeUndefined()
    })

    it("without the marker the browser and the shells are answered as before", async () => {
      const browser = await login({ Origin: "http://localhost:5173" })
      expect(browser.status).toBe(200)
      const cookie = setCookies(browser).find((v) => v.startsWith("liaison_rt="))
      expect(cookie).toContain("HttpOnly")
      expect(cookie).toContain("SameSite=Strict")
      const shell = await login({ Origin: "capacitor://localhost" })
      expect(typeof (await data<Tokens>(shell)).refreshToken).toBe("string")
      expect(hasRefreshCookie(shell)).toBe(false)
    })

    it("magic-link verify: native gets the body token, marker + browser signal does not", async () => {
      async function challenge() {
        const prev: EmailProvider = getEmailProvider()
        const capture = new ConsoleEmailProvider()
        setEmailProvider(capture)
        try {
          const res = await app.request("/api/auth/magic-link/request", {
            method: "POST",
            headers: NATIVE,
            body: JSON.stringify({ email: EMAIL }),
          })
          expect(res.status).toBe(200)
          const { challengeId } = await data<{ challengeId: string }>(res)
          const sent = capture.sent.at(-1) as EmailMessage
          const code = (sent.text ?? sent.html).match(/\b(\d{6})\b/)?.[1]
          return { challengeId, code }
        } finally {
          setEmailProvider(prev)
        }
      }
      const a = await challenge()
      const nat = await app.request("/api/auth/magic-link/verify", {
        method: "POST",
        headers: NATIVE,
        body: JSON.stringify({ challengeId: a.challengeId, code: a.code }),
      })
      expect(nat.status).toBe(200)
      expect(typeof (await data<Tokens>(nat)).refreshToken).toBe("string")
      expect(setCookies(nat)).toEqual([])

      // A second code for the same address inside the send cooldown is refused (429): step past
      // it the way the magic-link route tests do, leaving the limiter itself untouched.
      await clearRedisPatterns(["magic:cooldown:*"])
      const b = await challenge()
      const web = await app.request("/api/auth/magic-link/verify", {
        method: "POST",
        headers: { ...NATIVE, "Sec-Fetch-Mode": "cors" },
        body: JSON.stringify({ challengeId: b.challengeId, code: b.code }),
      })
      expect(web.status).toBe(200)
      expect((await data<Tokens>(web)).refreshToken).toBeUndefined()
    })

    it("OAuth exchange: native gets the body token for a PKCE-bound code, no cookie; marker + Origin does not", async () => {
      const verifier = "v".repeat(43)
      const challenge = createHash("sha256").update(verifier).digest("base64url")
      await redis.set(
        "oauth:exchange:test-native-code",
        serializeExchangePayload({
          accessToken: "at-n",
          refreshToken: "rt-n",
          codeChallenge: challenge,
        }),
        "EX",
        30,
      )
      const nat = await app.request("/api/auth/oauth/exchange", {
        method: "POST",
        headers: NATIVE,
        body: JSON.stringify({ code: "test-native-code", code_verifier: verifier }),
      })
      expect(nat.status).toBe(200)
      expect(await data<Tokens>(nat)).toEqual({ accessToken: "at-n", refreshToken: "rt-n" })
      expect(setCookies(nat)).toEqual([])

      // A web flow's code (no PKCE binding; it rode a browser URL) redeemed with
      // the marker: the access token only, never a refresh token.
      await redis.set(
        "oauth:exchange:test-native-unbound",
        serializeExchangePayload({ accessToken: "at-u", refreshToken: "rt-u" }),
        "EX",
        30,
      )
      const unbound = await app.request("/api/auth/oauth/exchange", {
        method: "POST",
        headers: NATIVE,
        body: JSON.stringify({ code: "test-native-unbound" }),
      })
      expect(unbound.status).toBe(200)
      expect(await data<Tokens>(unbound)).toEqual({ accessToken: "at-u" })
      expect(setCookies(unbound)).toEqual([])

      await redis.set(
        "oauth:exchange:test-native-web",
        serializeExchangePayload({ accessToken: "at-w", refreshToken: "rt-w" }),
        "EX",
        30,
      )
      const web = await app.request("/api/auth/oauth/exchange", {
        method: "POST",
        headers: { ...NATIVE, Origin: "http://localhost:5173" },
        body: JSON.stringify({ code: "test-native-web" }),
      })
      expect(web.status).toBe(200)
      expect(await data<Tokens>(web)).toEqual({ accessToken: "at-w" })
    })

    it("device flow poll: native gets the body token and no cookie; marker + browser signal does not", async () => {
      // Started and approved through the routes, as the CLI and the approver do.
      const approver = await nativeLogin()
      async function approved(): Promise<string> {
        const started = await app.request("/api/auth/device-flow/initiate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clientId: "liaison-cli", scopes: ["kernel:threads:read"] }),
        })
        expect(started.status).toBe(200)
        const { deviceCode, userCode } = await data<{ deviceCode: string; userCode: string }>(
          started,
        )
        const ok = await app.request(`/api/auth/device-flow/approve/${userCode}`, {
          method: "POST",
          headers: { ...NATIVE, Authorization: `Bearer ${approver.accessToken}` },
          body: "{}",
        })
        expect(ok.status).toBe(200)
        return deviceCode
      }
      const first = await approved()
      const nat = await app.request(`/api/auth/device-flow/poll/${first}?client_id=liaison-cli`, {
        headers: { [NATIVE_MODE_HEADER]: "1" },
      })
      expect(nat.status).toBe(200)
      const n = await data<{ status: string; refreshToken?: string }>(nat)
      expect(n.status).toBe("approved")
      expect(typeof n.refreshToken).toBe("string")
      expect(setCookies(nat)).toEqual([])

      const second = await approved()
      const web = await app.request(`/api/auth/device-flow/poll/${second}?client_id=liaison-cli`, {
        headers: { [NATIVE_MODE_HEADER]: "1", "Sec-Fetch-Site": "same-origin" },
      })
      expect(web.status).toBe(200)
      expect((await data<{ refreshToken?: string }>(web)).refreshToken).toBeUndefined()
    })
  })

  describe("refresh", () => {
    it("rotates a header token in native mode: body token, no Set-Cookie, the old one spent", async () => {
      const first = await nativeLogin()
      const res = await nativeRefresh(first.refreshToken)
      expect(res.status).toBe(200)
      const second = await data<Tokens>(res)
      expect(typeof second.refreshToken).toBe("string")
      expect(second.refreshToken).not.toBe(first.refreshToken)
      expect(setCookies(res)).toEqual([])
    })

    it("accepts the body field in native mode too", async () => {
      const first = await nativeLogin()
      const res = await app.request("/api/auth/refresh", {
        method: "POST",
        headers: { ...NATIVE, "User-Agent": UA },
        body: JSON.stringify({ refreshToken: first.refreshToken }),
      })
      expect(res.status).toBe(200)
      expect(typeof (await data<Tokens>(res)).refreshToken).toBe("string")
    })

    it("refuses the marker with a browser signal, before anything rotates", async () => {
      const first = await nativeLogin()
      const extras: Record<string, string>[] = [
        { "Sec-Fetch-Site": "same-origin" },
        { Origin: new URL(env.BASE_URL).origin },
        { Cookie: `liaison_rt=${first.refreshToken}` },
      ]
      for (const extra of extras) {
        const res = await nativeRefresh(first.refreshToken, extra)
        expect(res.status).toBe(400)
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
          "NATIVE_MODE_REFUSED",
        )
      }
      // Nothing was spent: the token still rotates.
      expect((await nativeRefresh(first.refreshToken)).status).toBe(200)
    })

    it("a race on a native token is a 409 REFRESH_RACE, nothing changes, and the successor stays good", async () => {
      const first = await nativeLogin()
      const won = await nativeRefresh(first.refreshToken)
      expect(won.status).toBe(200)
      const successor = (await data<Required<Tokens>>(won)).refreshToken
      const lost = await nativeRefresh(first.refreshToken)
      expect(lost.status).toBe(409)
      expect(((await lost.json()) as { error: { code: string } }).error.code).toBe("REFRESH_RACE")
      expect(setCookies(lost)).toEqual([])
      expect((await nativeRefresh(successor)).status).toBe(200)
    })

    it("a lost response: the same token presented again after the race window is reissued", async () => {
      const first = await nativeLogin()
      // The rotation happened, but its answer never reached the app.
      const unseen = await nativeRefresh(first.refreshToken)
      expect(unseen.status).toBe(200)
      const unseenSuccessor = (await data<Required<Tokens>>(unseen)).refreshToken
      // The app waited (it got 409s meanwhile) and presents the same token once
      // the race window is over, still inside the lost-response window.
      await sql`UPDATE kernel.sessions
        SET rotated_at = now() - interval '40 seconds',
            successor_issued_at = now() - interval '40 seconds'
        WHERE refresh_token_hash = ${hashToken(first.refreshToken)}`
      const rescued = await nativeRefresh(first.refreshToken)
      expect(rescued.status).toBe(200)
      const reissued = (await data<Required<Tokens>>(rescued)).refreshToken
      expect(reissued).not.toBe(unseenSuccessor)
      expect(await familyOf(reissued)).toBe(await familyOf(first.refreshToken))
      // The successor it never received was replaced; the reissued one works.
      expect((await nativeRefresh(unseenSuccessor)).status).toBe(401)
      expect((await nativeRefresh(reissued)).status).toBe(200)
    })

    it("the header is still refused from a browser without the marker", async () => {
      const first = await nativeLogin()
      const res = await app.request("/api/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json", [REFRESH_TOKEN_HEADER]: first.refreshToken },
        body: "{}",
      })
      expect(res.status).toBe(400)
    })
  })

  describe("push delivery ends with the sign-in", () => {
    it("registration records the sign-in's family and the app (default capacitor)", async () => {
      const s = await nativeLogin()
      const nat = await registerPush(s.accessToken, "apns-native-app", "native")
      const row = await pushRow(nat.id)
      expect(row?.app).toBe("native")
      expect(row?.session_family_id).toBe(await familyOf(s.refreshToken))
      const cap = await registerPush(s.accessToken, "apns-capacitor-app")
      expect((await pushRow(cap.id))?.app).toBe("capacitor")
    })

    it("reuse revokes the family AND deletes its push rows and receipt credentials", async () => {
      const phone = await nativeLogin()
      const other = await nativeLogin()
      const mine = await registerPush(phone.accessToken, "apns-reuse-mine", "native")
      const theirs = await registerPush(other.accessToken, "apns-reuse-other", "native")
      const myVoip = await registerVoip(phone.accessToken, "voip-reuse-mine", mine.id)
      const theirVoip = await registerVoip(other.accessToken, "voip-reuse-other", theirs.id)

      const rotated = await nativeRefresh(phone.refreshToken)
      expect(rotated.status).toBe(200)
      const successor = (await data<Required<Tokens>>(rotated)).refreshToken
      // Past the race and lost-response windows: a replay of the spent token
      // is reuse (auth.ts refreshSession), and the whole family goes.
      await sql`UPDATE kernel.sessions
        SET rotated_at = now() - interval '10 minutes',
            successor_issued_at = now() - interval '10 minutes'
        WHERE refresh_token_hash = ${hashToken(phone.refreshToken)}`
      expect((await nativeRefresh(phone.refreshToken)).status).toBe(401)
      expect((await nativeRefresh(successor)).status).toBe(401)

      // Family revoked -> no push to that token: the row and its credential are gone.
      expect(await pushRow(mine.id)).toBeNull()
      expect(await pushRow(myVoip.id)).toBeNull()
      expect(await liveCredentials(mine.id)).toBe(0)
      const receipt = await app.request("/api/notifications/receipts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${mine.receiptCredential}`,
        },
        body: JSON.stringify({ notificationId: crypto.randomUUID(), outcome: "received" }),
      })
      expect(receipt.status).toBe(401)
      // The person's other sign-in keeps its phone, both rows.
      expect(await pushRow(theirs.id)).not.toBeNull()
      expect(await pushRow(theirVoip.id)).not.toBeNull()
      expect(await liveCredentials(theirs.id)).toBe(1)
    })

    it("logout without a device id ends the family's push delivery, and only that family's", async () => {
      const phone = await nativeLogin()
      const other = await nativeLogin()
      const mine = await registerPush(phone.accessToken, "apns-logout-mine", "native")
      const theirs = await registerPush(other.accessToken, "apns-logout-other", "native")
      const myVoip = await registerVoip(phone.accessToken, "voip-logout-mine", mine.id)
      const theirVoip = await registerVoip(other.accessToken, "voip-logout-other", theirs.id)
      // A VoIP row goes with its alert row even when it records no sign-in of its own.
      await sql`UPDATE kernel.push_tokens SET session_family_id = NULL WHERE id = ${myVoip.id}`
      const res = await app.request("/api/auth/logout", {
        method: "POST",
        headers: { ...NATIVE, [REFRESH_TOKEN_HEADER]: phone.refreshToken },
        body: "{}",
      })
      expect(res.status).toBe(200)
      expect(setCookies(res)).toEqual([])
      expect(await pushRow(mine.id)).toBeNull()
      expect(await pushRow(myVoip.id)).toBeNull()
      expect(await liveCredentials(mine.id)).toBe(0)
      expect(await pushRow(theirs.id)).not.toBeNull()
      expect(await pushRow(theirVoip.id)).not.toBeNull()
    })

    it("a sign-in the session cap evicts takes its phone's push rows and credential", async () => {
      const phone = await nativeLogin()
      const device = await registerPush(phone.accessToken, "apns-evicted", "native")
      const voip = await registerVoip(phone.accessToken, "voip-evicted", device.id)
      // Ten newer sign-ins: the cap (10 live sessions) evicts the phone's.
      let newest = phone
      for (let i = 0; i < 10; i++) newest = await nativeLogin()
      expect(await familyOf(newest.refreshToken)).toBeString()
      const [left] = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM kernel.sessions
        WHERE refresh_token_hash = ${hashToken(phone.refreshToken)}`
      expect(left.n).toBe(0)
      expect(await pushRow(device.id)).toBeNull()
      expect(await pushRow(voip.id)).toBeNull()
      expect(await liveCredentials(device.id)).toBe(0)
      // The newest sign-in's phone is untouched by the next eviction check.
      const kept = await registerPush(newest.accessToken, "apns-evicted-newest", "native")
      await nativeLogin()
      expect(await pushRow(kept.id)).not.toBeNull()
    })

    it("a sign-in that expires takes its phone's push: at its refresh, and at another sign-in", async () => {
      const atRefresh = await nativeLogin()
      const a = await registerPush(atRefresh.accessToken, "apns-expired-refresh", "native")
      const aVoip = await registerVoip(atRefresh.accessToken, "voip-expired-refresh", a.id)
      await sql`UPDATE kernel.sessions SET expires_at = now() - interval '1 minute'
        WHERE refresh_token_hash = ${hashToken(atRefresh.refreshToken)}`
      expect((await nativeRefresh(atRefresh.refreshToken)).status).toBe(401)
      expect(await pushRow(a.id)).toBeNull()
      expect(await pushRow(aVoip.id)).toBeNull()
      expect(await liveCredentials(a.id)).toBe(0)

      const atSignIn = await nativeLogin()
      const b = await registerPush(atSignIn.accessToken, "apns-expired-signin", "native")
      const bVoip = await registerVoip(atSignIn.accessToken, "voip-expired-signin", b.id)
      await sql`UPDATE kernel.sessions SET expires_at = now() - interval '1 minute'
        WHERE refresh_token_hash = ${hashToken(atSignIn.refreshToken)}`
      await nativeLogin()
      expect(await pushRow(b.id)).toBeNull()
      expect(await pushRow(bVoip.id)).toBeNull()
      expect(await liveCredentials(b.id)).toBe(0)
    })

    it("a refresh that finds the account inactive takes the phone's push with the session", async () => {
      const phone = await nativeLogin()
      const device = await registerPush(phone.accessToken, "apns-inactive", "native")
      const voip = await registerVoip(phone.accessToken, "voip-inactive", device.id)
      await sql`UPDATE kernel.users SET status = 'deactivated' WHERE email = ${EMAIL}`
      try {
        expect((await nativeRefresh(phone.refreshToken)).status).toBe(401)
      } finally {
        await sql`UPDATE kernel.users SET status = 'active' WHERE email = ${EMAIL}`
      }
      expect(await pushRow(device.id)).toBeNull()
      expect(await pushRow(voip.id)).toBeNull()
      expect(await liveCredentials(device.id)).toBe(0)
    })

    it("the daily sweep removes the push of sign-ins it expired, and nothing else", async () => {
      const ended = await nativeLogin()
      const live = await nativeLogin()
      const gone = await registerPush(ended.accessToken, "apns-swept", "native")
      const kept = await registerPush(live.accessToken, "apns-swept-live", "native")
      const goneVoip = await registerVoip(ended.accessToken, "voip-swept", gone.id)
      const keptVoip = await registerVoip(live.accessToken, "voip-swept-live", kept.id)
      // A row with no family (registered before 0364): nothing says it ended.
      const legacy = await registerPush(live.accessToken, "apns-swept-legacy")
      await sql`UPDATE kernel.push_tokens SET session_family_id = NULL WHERE id = ${legacy.id}`
      await sql`UPDATE kernel.notification_device_credentials SET session_family_id = NULL
        WHERE device_id = ${legacy.id}`
      // The sweep's own delete (kernel-jobs.ts cleanup-expired-sessions), then its push half.
      await sql`DELETE FROM kernel.sessions WHERE refresh_token_hash = ${hashToken(ended.refreshToken)}`
      const swept = await withSystemDb("test", (db) => sweepPushDeliveryOfEndedFamilies(db))
      expect(swept.phones).toBeGreaterThanOrEqual(1)
      expect(await pushRow(gone.id)).toBeNull()
      expect(await pushRow(goneVoip.id)).toBeNull()
      expect(await liveCredentials(gone.id)).toBe(0)
      expect(await pushRow(kept.id)).not.toBeNull()
      expect(await pushRow(keptVoip.id)).not.toBeNull()
      expect(await liveCredentials(kept.id)).toBe(1)
      expect(await pushRow(legacy.id)).not.toBeNull()
      expect(await liveCredentials(legacy.id)).toBe(1)
    })

    it("a native app cannot register push without a session (its row could never end)", async () => {
      const s = await nativeLogin()
      await sql`DELETE FROM kernel.sessions WHERE refresh_token_hash = ${hashToken(s.refreshToken)}`
      const res = await app.request("/api/push/tokens", {
        method: "POST",
        headers: { ...NATIVE, Authorization: `Bearer ${s.accessToken}` },
        body: JSON.stringify({ platform: "ios", token: "apns-no-session", app: "native" }),
      })
      expect(res.status).toBe(400)
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        "SESSION_REQUIRED",
      )
      // The Capacitor app keeps registering as before.
      await registerPush(s.accessToken, "apns-no-session-capacitor")
    })

    it("unregister by receipt credential works with no access token, and answers the same for anything", async () => {
      const s = await nativeLogin()
      const device = await registerPush(s.accessToken, "apns-unregister", "native")
      // The app signed out locally: it keeps only the receipt credential.
      const res = await app.request("/api/push/unregister", {
        method: "POST",
        headers: { [NATIVE_MODE_HEADER]: "1", Authorization: `Bearer ${device.receiptCredential}` },
      })
      expect(res.status).toBe(204)
      expect(await pushRow(device.id)).toBeNull()
      expect(await liveCredentials(device.id)).toBe(0)
      for (const auth of [
        `Bearer ${device.receiptCredential}`,
        "Bearer lnr_unknown",
        "Bearer x",
        "",
      ]) {
        const again = await app.request("/api/push/unregister", {
          method: "POST",
          headers: auth ? { Authorization: auth } : {},
        })
        expect(again.status).toBe(204)
      }
    })

    it("unregister with a valid web credential answers 204 and touches nothing", async () => {
      const s = await nativeLogin()
      const phone = await registerPush(s.accessToken, "apns-unregister-web", "native")
      const WEB_DEVICE = crypto.randomUUID()
      // A browser profile's receipt credential (surface "browser") is no phone's.
      const reg = await app.request("/api/notifications/browser-subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.accessToken}` },
        body: JSON.stringify({ deviceId: WEB_DEVICE, subscription: null }),
      })
      expect(reg.status).toBe(201)
      const web = await data<{ receiptCredential: string }>(reg)
      const res = await app.request("/api/push/unregister", {
        method: "POST",
        headers: { Authorization: `Bearer ${web.receiptCredential}` },
      })
      expect(res.status).toBe(204)
      expect(await pushRow(phone.id)).not.toBeNull()
      expect(await liveCredentials(phone.id)).toBe(1)
      const [webLive] = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM kernel.notification_device_credentials
        WHERE device_id = ${WEB_DEVICE} AND revoked_at IS NULL`
      expect(webLive.n).toBe(1)
    })

    it("a session bearer cannot unregister another user's device by naming nothing", async () => {
      const s = await nativeLogin()
      const device = await registerPush(s.accessToken, "apns-unregister-bearer", "native")
      // An access token is not a receipt credential: nothing is deleted.
      const res = await app.request("/api/push/unregister", {
        method: "POST",
        headers: { Authorization: `Bearer ${s.accessToken}` },
      })
      expect(res.status).toBe(204)
      expect(await pushRow(device.id)).not.toBeNull()
    })
  })

  describe("426 for a native app below the minimum (mounted before auth)", () => {
    const saved = env.LIAISON_MIN_CLIENT_IOS
    afterAll(() => {
      env.LIAISON_MIN_CLIENT_IOS = saved
    })

    it("answers 426 on /api/threads with no token at all, and never on client-policy", async () => {
      env.LIAISON_MIN_CLIENT_IOS = "2.5.0"
      const old = { [NATIVE_MODE_HEADER]: "1", "X-Liaison-Client": "ios/2.4.9" }
      const threads = await app.request("/api/threads", { headers: old })
      expect(threads.status).toBe(426)
      const body = (await threads.json()) as { error: { code: string; minimum: string } }
      expect(body.error.code).toBe(CLIENT_UPDATE_REQUIRED)
      expect(body.error.minimum).toBe("2.5.0")
      expect((await app.request("/api/client-policy", { headers: old })).status).toBe(200)
      const ticket = await app.request("/api/auth/ws-ticket", { method: "POST", headers: old })
      expect(ticket.status).toBe(426)
    })

    it("a Capacitor or web request below the minimum is never refused", async () => {
      env.LIAISON_MIN_CLIENT_IOS = "2.5.0"
      const capacitor = await app.request("/api/threads", {
        headers: { Origin: "capacitor://localhost", "X-Liaison-Client": "ios/1.0.1" },
      })
      expect(capacitor.status).toBe(401)
      const web = await app.request("/api/threads", {
        headers: { "X-Liaison-Client": "ios/1.0.1" },
      })
      expect(web.status).toBe(401)
    })
  })

  describe("the marker and the request id on the wire", () => {
    it("a preflight never allows the native marker", async () => {
      const res = await app.request("/api/auth/refresh", {
        method: "OPTIONS",
        headers: {
          Origin: "capacitor://localhost",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "content-type,x-liaison-native",
        },
      })
      const allowed = (res.headers.get("access-control-allow-headers") ?? "").toLowerCase()
      expect(allowed).toContain("x-liaison-refresh")
      expect(allowed).not.toContain("x-liaison-native")
    })

    it("a failed request's access line logs the accepted request id, never the raw header", async () => {
      const probe = new Hono<AppEnv>()
      probe.use("*", requestIdMiddleware)
      probe.get("/probe", (c) => c.json(failedRequestBindings(c)))
      const raw = "not an id <script>alert(1)</script>"
      const res = await probe.request("/probe", { headers: { [REQUEST_ID_HEADER]: raw } })
      const logged = ((await res.json()) as { headers: Record<string, string> }).headers
      expect(logged["x-request-id"]).toBe(res.headers.get(REQUEST_ID_HEADER) ?? "")
      expect(logged["x-request-id"]).not.toBe(raw)
      expect(logged["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/)
    })

    it("echoes the client's X-Request-Id on a success", async () => {
      const res = await app.request("/api/client-policy", {
        headers: { [REQUEST_ID_HEADER]: "native-trace-0001" },
      })
      expect(res.status).toBe(200)
      expect(res.headers.get(REQUEST_ID_HEADER)).toBe("native-trace-0001")
    })
  })

  // Last: it turns TOTP on for the account.
  it("TOTP verify: native gets the body token and no cookie", async () => {
    const s = await nativeLogin()
    const setup = await app.request("/api/auth/totp/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.accessToken}` },
      body: JSON.stringify({ currentPassword: PASSWORD }),
    })
    expect(setup.status).toBe(200)
    const { secret } = await data<{ secret: string }>(setup)
    const { generateCurrentCode } = await import("~/modules/auth/totp")
    const confirm = await app.request("/api/auth/totp/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.accessToken}` },
      body: JSON.stringify({ code: generateCurrentCode(secret) }),
    })
    expect(confirm.status).toBe(200)
    const challenge = await data<{ totpRequired: boolean; challengeToken: string }>(
      await login(NATIVE),
    )
    expect(challenge.totpRequired).toBe(true)
    const verify = await app.request("/api/auth/totp/verify", {
      method: "POST",
      headers: NATIVE,
      body: JSON.stringify({
        challengeToken: challenge.challengeToken,
        code: generateCurrentCode(secret),
      }),
    })
    expect(verify.status).toBe(200)
    expect(typeof (await data<Tokens>(verify)).refreshToken).toBe("string")
    expect(setCookies(verify)).toEqual([])
  })
})
