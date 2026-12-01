// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Call guests through the real app (D22, S15, S26 guest half, S30, D26):
// a member invites an address from the call; the link page shows the call
// only, mails the code without a document step, and on the right code sets a
// room-bound session cookie; with it the guest joins THIS call (identity
// guest:<link>, microphone and camera only), posts chunks for it and nothing
// else; a withdrawn link takes the guest out of the room and refuses a rejoin;
// an ended call's link says so. A scheduled call becomes active at its first
// join and its media room is made then.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { TokenVerifier } from "livekit-server-sdk"
import { app } from "~/app"
import { sql } from "~/db"
import type { EmailMessage, EmailProvider } from "~/infra/email"
import {
  getEmailProvider,
  getSystemEmailProvider,
  setEmailProvider,
  setSystemEmailProvider,
} from "~/infra/email"
import { redis } from "~/lib/redis"
import { CallsCapabilityTestAccess } from "~/modules/calls/capability"
import { CallChunksTestAccess } from "~/modules/calls/chunks"
import { CallsConfigTestAccess } from "~/modules/calls/config"
import {
  CALL_NOTES_MAIL_HEADER,
  GUEST_TRANSCRIPT_FILENAME,
  mailGuestCallNotes,
  sweepGuestCallNotes,
} from "~/modules/calls/guest-mail"
import { GUEST_COOKIE } from "~/modules/calls/guest-session"
import { CallsLiveKitTestAccess, type LiveKitApi } from "~/modules/calls/livekit"
import * as schedule from "~/modules/calls/schedule"
import { scheduleCall } from "~/modules/calls/schedule"
import { CallsServiceTestAccess, deniedKey, denyIdentities } from "~/modules/calls/service"
import { handleLiveKitEvent } from "~/modules/calls/webhook"
import { ClientActionError, mintClientAction } from "~/modules/client-actions/mint"
import { viewTarget } from "~/modules/client-actions/targets"
import { seedContext } from "~/seed/context"
import { seedTeamCalendar } from "~/seed/factories/calendar/events"
import { seedCallRow, seedCallSummaryRow } from "~/seed/factories/calls/rows"
import { resolveContacts } from "~/seed/factories/people/contacts"
import * as minimal from "~/seed/tiers/minimal"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, clearRedisPatterns, releaseTestLock } from "~/tests/route-test-setup"
import { CaptureProvider } from "~/tests/security/portal-doors/fixture"

const config = {
  apiUrl: "http://127.0.0.1:7880",
  publicUrl: "wss://rtc.example.test",
  apiKey: "APIkey",
  apiSecret: "secret-secret-secret-secret-secret-0123",
}

const media = { rooms: [] as string[], revoked: [] as string[], removed: [] as string[] }
const liveKit: LiveKitApi = {
  createRoom: async (r) => {
    media.rooms.push(r.name)
  },
  listRooms: async () => [],
  deleteRoom: async () => {},
  revokeParticipant: async (_room, identity) => {
    media.revoked.push(identity)
  },
  removeParticipant: async (_room, identity) => {
    media.removed.push(identity)
  },
  updateRoomMetadata: async () => {},
  probeReady: async () => ({ ok: true, status: 200 }),
}

const objects = new Map<string, Uint8Array>()
const jobs: unknown[] = []

let ipN = 0
const nextIp = () => `10.77.${Math.floor(++ipN / 250)}.${ipN % 250}`

describe("call guests", () => {
  let admin: minimal.Session
  let member: minimal.Session
  let third: minimal.Session
  let outsider: minimal.Session
  let threadId: string
  const capture = new CaptureProvider()
  let previousMail: EmailProvider

  const api = (method: string, path: string, bearer: string | null, body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const page = (route: string, body: unknown, ip: string) =>
    app.request(`/api/public/client-actions/${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-bun-socket-ip": ip },
      body: JSON.stringify(body),
    })
  const guest = (callId: string, route: string, cookie: string | null, init: RequestInit = {}) =>
    app.request(`/api/public/calls/${callId}/${route}`, {
      method: "POST",
      ...init,
      headers: {
        ...(cookie ? { Cookie: `${GUEST_COOKIE}=${cookie}` } : {}),
        ...((init.headers as Record<string, string>) ?? {}),
      },
    })

  async function mailTo(to: string, template: string, after: number): Promise<EmailMessage> {
    for (let i = 0; i < 150; i++) {
      const m = capture.sent.slice(after).find((x) => x.to === to && x.template === template)
      if (m) return m
      await new Promise((r) => setTimeout(r, 20))
    }
    throw new Error(`no ${template} mail to ${to}`)
  }

  async function startCall(thread = threadId): Promise<string> {
    const res = await api("POST", `/api/threads/${thread}/calls`, admin.bearer, {
      deviceId: "web1",
    })
    expect([200, 201]).toContain(res.status)
    return ((await res.json()) as { data: { call: { id: string } } }).data.call.id
  }

  /** Invite, read the link, take the code, verify: the guest's session cookie and link id. */
  async function admitted(callId: string, email: string, opts: { emailAfterCall?: boolean } = {}) {
    const before = capture.sent.length
    const inv = await api("POST", `/api/calls/${callId}/guests`, admin.bearer, {
      query: email,
      name: "Ana Guest",
      ...(opts.emailAfterCall === undefined ? {} : { emailAfterCall: opts.emailAfterCall }),
    })
    expect(inv.status).toBe(201)
    const linkId = ((await inv.json()) as { data: { id: string } }).data.id
    const link = await mailTo(email, "client-action.link", before)
    const t = decodeURIComponent(
      ((link.text ?? link.html).match(/#t=([A-Za-z0-9_%-]+)/) ?? [])[1] ?? "",
    )
    const ip = nextIp()
    const open = await page("open", { t }, ip)
    expect(open.status).toBe(200)
    const openBody = (await open.json()) as Record<string, unknown>
    const codeAt = capture.sent.length
    // No document step for a call link: the code goes at once.
    const sent = await page("code", { t }, ip)
    expect(sent.status).toBe(202)
    const codeMail = await mailTo(email, "client-action.code", codeAt)
    const code = ((codeMail.text ?? "").match(/\b(\d{6})\b/) ?? [])[1] ?? ""
    const verified = await page("verify", { t, code, name: "Ana from Outside" }, ip)
    expect(verified.status).toBe(200)
    const cookieHeader = verified.headers.get("set-cookie") ?? ""
    const cookie = cookieHeader.match(new RegExp(`${GUEST_COOKIE}=([^;]+)`))?.[1] ?? ""
    return { t, linkId, cookie, cookieHeader, openBody, verifiedBody: await verified.json(), link }
  }

  beforeAll(async () => {
    await acquireTestLock()
    previousMail = getSystemEmailProvider()
    setSystemEmailProvider(capture)
    const org = await createTestOrg()
    admin = await minimal.adminSession(org.id)
    member = await minimal.session(org.id, { role: "member" })
    // A group thread: the call stays up while people come and go.
    third = await minimal.session(org.id, { role: "member" })
    // A member of the org who is not in the call's thread.
    outsider = await minimal.session(org.id, { role: "member" })
    threadId = await minimal.thread(org.id, admin.userId, {
      participantIds: [member.userId, third.userId],
    })
  })

  afterEach(async () => {
    await sql`UPDATE kernel.calls SET status = 'ended', ended_at = now()
               WHERE org_id = ${admin.orgId} AND status IN ('ringing', 'active', 'scheduled')`
    await clearRedisPatterns(["ca:*", "calls:*", "ratelimit:*"])
  })

  afterAll(async () => {
    CallsConfigTestAccess.set(undefined)
    CallsCapabilityTestAccess.set(null)
    CallsLiveKitTestAccess.set(null)
    CallsServiceTestAccess.set(null)
    CallChunksTestAccess.set(null)
    setSystemEmailProvider(previousMail)
    await sql`DELETE FROM kernel.calls WHERE org_id = ${admin.orgId}`
    await releaseTestLock()
  })

  beforeAll(() => {
    CallsConfigTestAccess.set(config)
    CallsLiveKitTestAccess.set(liveKit)
    CallsCapabilityTestAccess.set({
      health: async () => ({ ok: true, reason: "ok", checkedAt: Date.now() }),
    })
    CallsServiceTestAccess.set({ ringPush: async () => {}, scheduleRingExpiry: async () => {} })
    CallChunksTestAccess.set({
      store: {
        put: async (key, body) => {
          objects.set(key, body)
        },
        get: async (key) => objects.get(key) ?? null,
        exists: async (key) => objects.has(key),
        delete: async (key) => {
          objects.delete(key)
        },
      },
      enqueue: async (job) => {
        jobs.push(job)
      },
    })
  })

  it("S15: invite -> link page (the call only) -> code -> room-bound session -> join with mic + camera only", async () => {
    const callId = await startCall()
    const g = await admitted(callId, "ana.guest@outside.example")
    expect(g.link.subject).toContain("call")
    expect(g.openBody).toMatchObject({ state: "open", kind: "join", call_id: callId })
    // Nothing of the thread: no title, no people, no messages.
    expect(JSON.stringify(g.openBody)).not.toContain(threadId)
    expect(g.verifiedBody).toMatchObject({ state: "admitted", call_id: callId })
    expect(g.cookieHeader).toContain("HttpOnly")
    // One cookie per call (m5): a second invitation in this browser never overwrites it.
    expect(g.cookieHeader).toContain(`Path=/api/public/calls/${callId};`)
    expect(g.cookieHeader).toContain("SameSite=Strict")

    const joined = await guest(callId, "join", g.cookie)
    expect(joined.status).toBe(200)
    const grant = (
      (await joined.json()) as { data: { token: string; identity: string; name: string } }
    ).data
    expect(grant.identity).toBe(`guest:${g.linkId}`)
    expect(grant.name).toBe("Ana from Outside")
    const claims = await new TokenVerifier(config.apiKey, config.apiSecret).verify(grant.token)
    expect(claims.video?.room).toBe(callId)
    expect(claims.video?.canPublishSources?.map(String)).toEqual(["microphone", "camera"])
    expect(JSON.parse(claims.metadata ?? "{}")).toEqual({ userId: null })
    // Every member's tile, native ones too, shows the guest as one (M4).
    expect(claims.name).toBe("Ana from Outside (guest)")
    const [row] = await sql<{ client_action_id: string; user_id: string | null }[]>`
      SELECT client_action_id, user_id FROM kernel.call_participants
       WHERE call_id = ${callId} AND identity = ${grant.identity}`
    expect(row).toEqual({ client_action_id: g.linkId, user_id: null })

    // The members' view of the guest.
    const list = await api("GET", `/api/calls/${callId}/guests`, member.bearer)
    expect(((await list.json()) as { data: unknown[] }).data).toEqual([
      {
        id: g.linkId,
        name: "Ana from Outside",
        email: "ana.guest@outside.example",
        state: "admitted",
        emailAfterCall: false,
      },
    ])
  })

  it("S30: no cookie is 401; a session of another call is 403 here; a guest's chunks reach only its own call", async () => {
    const callA = await startCall()
    const g = await admitted(callA, "bo.guest@outside.example")
    expect((await guest(callA, "join", null)).status).toBe(401)
    expect((await guest(callA, "join", g.cookie)).status).toBe(200)
    await sql`UPDATE kernel.call_participants SET joined_at = now()
               WHERE call_id = ${callA} AND client_action_id = ${g.linkId}`
    await sql`UPDATE kernel.calls SET transcription = true WHERE id = ${callA}`
    const chunk = (callId: string, seq: number) =>
      guest(callId, "chunks", g.cookie, {
        // An unparsable container is bounded by its bytes (chunks.ts).
        body: new Uint8Array(30_000).fill(7),
        headers: {
          "content-type": "audio/webm;codecs=opus",
          "x-call-seq": String(seq),
          "x-call-captured-at": String(Date.now() - 1_000),
          "x-call-duration-ms": "1000",
        },
      })
    // Another call (another thread) refuses this session outright.
    const otherThread = await minimal.thread(admin.orgId, admin.userId, {
      participantIds: [member.userId],
    })
    const callB = await startCall(otherThread)
    // A good session of another call: 403 (S30), as the spec says, not "no session".
    expect((await guest(callB, "join", g.cookie)).status).toBe(403)
    expect((await chunk(callB, 0)).status).toBe(403)
    const own = await chunk(callA, 0)
    expect([200, 201]).toContain(own.status)
    const [stored] = await sql<{ participant_key: string }[]>`
      SELECT participant_key FROM kernel.call_chunks WHERE call_id = ${callA}`
    expect(stored?.participant_key).toBe(`guest:${g.linkId}`)
    expect(await sql`SELECT 1 FROM kernel.call_chunks WHERE call_id = ${callB}`).toHaveLength(0)
  })

  it("S26 guest half: a withdrawn link takes the guest out of the room, and the session can never rejoin", async () => {
    const callId = await startCall()
    const g = await admitted(callId, "cy.guest@outside.example")
    expect((await guest(callId, "join", g.cookie)).status).toBe(200)
    // In the room for two minutes, transcribed: its chunks would be taken until withdrawn.
    await sql`UPDATE kernel.call_participants SET joined_at = now() - interval '2 minutes'
               WHERE call_id = ${callId} AND client_action_id = ${g.linkId}`
    await sql`UPDATE kernel.calls SET transcription = true WHERE id = ${callId}`
    media.revoked.length = 0
    media.removed.length = 0
    const out = await api("DELETE", `/api/calls/${callId}/guests/${g.linkId}`, member.bearer)
    expect(out.status).toBe(200)
    expect(((await out.json()) as { data: unknown }).data).toEqual({ withdrawn: true })
    const identity = `guest:${g.linkId}`
    expect(media.revoked).toContain(identity)
    expect(media.removed).toContain(identity)
    const again = await guest(callId, "join", g.cookie)
    expect(again.status).toBe(403)
    // A reconnect with the token already held is kicked at participant_joined, by the link's
    // own state even once the denied list in Redis is gone.
    await redis.del(deniedKey(callId))
    // A withdrawn guest posts no more audio, whatever capture time it claims,
    // even with the denied list gone: the link itself is withdrawn (m7).
    const late = await guest(callId, "chunks", g.cookie, {
      body: new Uint8Array(30_000).fill(7),
      headers: {
        "content-type": "audio/webm;codecs=opus",
        "x-call-seq": "5",
        "x-call-captured-at": String(Date.now() - 60_000),
        "x-call-duration-ms": "1000",
      },
    })
    expect(late.status).toBe(403)
    media.removed.length = 0
    const kicked = await handleLiveKitEvent({
      id: `guest-rejoin-${callId}`,
      event: "participant_joined",
      createdAtSec: Math.floor(Date.now() / 1000),
      roomName: callId,
      participant: { identity, joinedAtMs: Date.now() },
    })
    expect(kicked).toMatchObject({ outcome: "applied", kicked: true })
    expect(media.removed).toContain(identity)
    // The link page is dead too: the withdrawn frame, not the open one (m9b).
    const dead = await page("open", { t: g.t }, nextIp())
    expect(dead.status).toBe(200)
    expect(await dead.json()).toMatchObject({ state: "revoked" })
    const list = await api("GET", `/api/calls/${callId}/guests`, admin.bearer)
    expect(((await list.json()) as { data: Array<{ state: string }> }).data[0]?.state).toBe(
      "withdrawn",
    )
  })

  it("the call ended: the link page says so and admits no one; the session ends 5 minutes after", async () => {
    const callId = await startCall()
    const g = await admitted(callId, "di.guest@outside.example")
    await sql`UPDATE kernel.calls SET status = 'ended', ended_at = now() WHERE id = ${callId}`
    const open = await page("open", { t: g.t }, nextIp())
    expect(open.status).toBe(200)
    expect(await open.json()).toMatchObject({ state: "ended", call_ended: true })
    // Within 5 minutes of the end the session still holds (a late chunk is not refused as a
    // dead session), but joins nothing.
    expect((await guest(callId, "join", g.cookie)).status).toBe(410)
    const lateChunk = () =>
      guest(callId, "chunks", g.cookie, {
        body: new Uint8Array(30_000).fill(7),
        headers: {
          "content-type": "audio/webm;codecs=opus",
          "x-call-seq": "0",
          "x-call-captured-at": String(Date.now() - 30_000),
          "x-call-duration-ms": "1000",
        },
      })
    const inside = await lateChunk()
    expect(inside.status).not.toBe(410)
    expect(inside.status).not.toBe(401)
    // Past the 5 minutes the session itself is over (m9a: the bound, not the call's end).
    await sql`UPDATE kernel.calls SET ended_at = now() - interval '6 minutes' WHERE id = ${callId}`
    const outside = await lateChunk()
    expect(outside.status).toBe(410)
    expect(((await outside.json()) as { error: { code: string } }).error.code).toBe("call_ended")
  })

  it("a member's address is refused: members are rung, not sent a guest link", async () => {
    const callId = await startCall()
    const [m] = await sql<
      { email: string }[]
    >`SELECT email FROM kernel.users WHERE id = ${member.userId}`
    const res = await api("POST", `/api/calls/${callId}/guests`, admin.bearer, {
      query: m?.email ?? "",
    })
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("member_not_guest")
  })

  it("D26: a scheduled call becomes active at its first join, and its media room is made then", async () => {
    const callId = await seedCallRow({
      orgId: admin.orgId,
      threadId,
      room: crypto.randomUUID(),
      startedBy: admin.userId,
      status: "scheduled",
      scheduledAt: new Date(Date.now() + 3600_000),
      calendarEventRef: "event:test",
      transcription: false,
    })
    media.rooms.length = 0
    const join = await api("POST", `/api/calls/${callId}/join`, member.bearer, { deviceId: "web9" })
    expect(join.status).toBe(200)
    const [after] = await sql<{ status: string; started_at: Date | null }[]>`
      SELECT status, started_at FROM kernel.calls WHERE id = ${callId}`
    expect(after?.status).toBe("active")
    expect(after?.started_at).not.toBeNull()
    expect(media.rooms).toEqual([callId])
  })

  it("D26: a meeting with a Liaison call makes a group thread of the member attendees and a scheduled call; outside attendees are named, not added", async () => {
    const [m] = await sql<
      { email: string }[]
    >`SELECT email FROM kernel.users WHERE id = ${member.userId}`
    const at = new Date(Date.now() + 2 * 3600_000)
    const made = await scheduleCall({
      orgId: admin.orgId,
      userId: admin.userId,
      title: "Quarterly review",
      scheduledAt: at,
      attendeeEmails: [m?.email ?? "", "Eli.Outside@Example.org"],
      calendarEventRef: "calendar:test-event",
    })
    expect(made.outsideAttendees).toEqual(["eli.outside@example.org"])
    expect(made.link).toContain(`/threads/${made.threadId}`)
    const people = await sql<{ user_id: string }[]>`
      SELECT user_id FROM kernel.thread_participants
       WHERE thread_id = ${made.threadId} AND participant_type = 'user' ORDER BY user_id`
    expect(people.map((p) => p.user_id).sort()).toEqual([admin.userId, member.userId].sort())
    const [thread] = await sql<
      { title: string }[]
    >`SELECT title FROM kernel.threads WHERE id = ${made.threadId}`
    expect(thread?.title).toBe("Quarterly review")
    const [row] = await sql<{ status: string; scheduled_at: Date; calendar_event_ref: string }[]>`
      SELECT status, scheduled_at, calendar_event_ref FROM kernel.calls WHERE id = ${made.callId}`
    expect(row?.status).toBe("scheduled")
    expect(new Date(row?.scheduled_at ?? 0).getTime()).toBe(at.getTime())
    expect(row?.calendar_event_ref).toBe("calendar:test-event")
    const cards = await sql<{ metadata: { type: string; callId: string; status: string } }[]>`
      SELECT metadata FROM kernel.messages WHERE thread_id = ${made.threadId}
         AND metadata->>'type' = 'call'`
    expect(cards[0]?.metadata).toMatchObject({ callId: made.callId, status: "scheduled" })
    // The outside attendee is invited to THIS call by a join link (the agent's path is the gated
    // client_action_create; the panel's is this route), before the call starts.
    const before = capture.sent.length
    const inv = await api("POST", `/api/calls/${made.callId}/guests`, admin.bearer, {
      query: "eli.outside@example.org",
    })
    expect(inv.status).toBe(201)
    await mailTo("eli.outside@example.org", "client-action.link", before)
  })

  it("the kernel/call view: the call alone while it can be joined; refused, in words, once it ended", async () => {
    const callId = await startCall()
    const view = await viewTarget({
      orgId: admin.orgId,
      targetApp: "kernel",
      targetType: "call",
      targetId: callId,
      actingUserId: admin.userId,
    })
    expect(view).not.toBe("down")
    if (view === "down") return
    expect(view.title).toMatch(/^Call with /)
    expect(view.text).toBeNull()
    expect(view.sourceBlocks).toBeNull()
    await sql`UPDATE kernel.calls SET status = 'ended', ended_at = now() WHERE id = ${callId}`
    const why: { refused?: string } = {}
    expect(
      await viewTarget(
        {
          orgId: admin.orgId,
          targetApp: "kernel",
          targetType: "call",
          targetId: callId,
          actingUserId: admin.userId,
        },
        undefined,
        why,
      ),
    ).toBe("down")
    expect(why.refused).toBe("This call has ended")
  })

  /** Both guests joined; the call finalised with a transcript document and the members' copy. */
  async function finalisedWithGuests(
    summary: { text: string; points: string[]; capped: boolean } | null,
    opts: { transcript?: boolean } = {},
  ) {
    const callId = await startCall()
    const asked = await admitted(callId, `asked.${callId.slice(0, 8)}@outside.example`, {
      emailAfterCall: true,
    })
    const notAsked = await admitted(callId, `plain.${callId.slice(0, 8)}@outside.example`)
    expect((await guest(callId, "join", asked.cookie)).status).toBe(200)
    expect((await guest(callId, "join", notAsked.cookie)).status).toBe(200)
    await sql`UPDATE kernel.call_participants SET joined_at = now() WHERE call_id = ${callId}`
    if (opts.transcript !== false) {
      await seedCallSummaryRow({
        callId,
        orgId: admin.orgId,
        summary,
        followups: summary
          ? [{ kind: "task", title: "Send the price list", description: "By Friday" }]
          : null,
        transcript: [
          {
            participantKey: `guest:${asked.linkId}`,
            guest: true,
            offsetMs: 1000,
            text: "hello from outside",
          },
          {
            participantKey: `guest:${notAsked.linkId}`,
            guest: true,
            offsetMs: 4000,
            text: "and from me",
          },
        ],
      })
    }
    await sql`UPDATE kernel.calls
                 SET status = 'ended', ended_at = now(), finalised_at = now(),
                     document_id = ${opts.transcript === false ? null : crypto.randomUUID()}
               WHERE id = ${callId}`
    return { callId, asked, notAsked }
  }

  describe("D66: the summary and transcript emailed to a guest who was asked for it", () => {
    const notes = new CaptureProvider()
    let previousDefault: EmailProvider
    beforeAll(() => {
      previousDefault = getEmailProvider()
      setEmailProvider(notes)
    })
    afterAll(() => setEmailProvider(previousDefault))
    const notesTo = (to: string) => notes.sent.filter((m) => m.to === to)

    it("the option is off by default, kept on the link, and shown in the guests list", async () => {
      const callId = await startCall()
      const on = await api("POST", `/api/calls/${callId}/guests`, admin.bearer, {
        query: "opt.on@outside.example",
        emailAfterCall: true,
      })
      expect(on.status).toBe(201)
      expect(((await on.json()) as { data: { emailAfterCall: boolean } }).data.emailAfterCall).toBe(
        true,
      )
      const off = await api("POST", `/api/calls/${callId}/guests`, admin.bearer, {
        query: "opt.off@outside.example",
      })
      expect(
        ((await off.json()) as { data: { emailAfterCall: boolean } }).data.emailAfterCall,
      ).toBe(false)
      // Invited again without it, an open link keeps what was asked.
      const again = await api("POST", `/api/calls/${callId}/guests`, admin.bearer, {
        query: "opt.on@outside.example",
      })
      expect(again.status).toBe(200)
      expect(
        ((await again.json()) as { data: { emailAfterCall: boolean } }).data.emailAfterCall,
      ).toBe(true)
      const list = await api("GET", `/api/calls/${callId}/guests`, member.bearer)
      const rows = (
        (await list.json()) as { data: Array<{ email: string; emailAfterCall: boolean }> }
      ).data
      expect(rows.map((r) => [r.email, r.emailAfterCall])).toEqual([
        ["opt.on@outside.example", true],
        ["opt.off@outside.example", false],
      ])
    })

    it("one email to the guest who asked and joined, none to the other; a retry and the sweep send no second", async () => {
      const { callId, asked, notAsked } = await finalisedWithGuests({
        text: "We agreed on the Friday release.",
        points: ["Release on Friday"],
        capped: false,
      })
      const askedEmail = `asked.${callId.slice(0, 8)}@outside.example`
      const plainEmail = `plain.${callId.slice(0, 8)}@outside.example`
      expect(await mailGuestCallNotes(admin.orgId, callId)).toBe(1)
      const [mail] = notesTo(askedEmail)
      expect(notesTo(askedEmail)).toHaveLength(1)
      expect(notesTo(plainEmail)).toHaveLength(0)
      expect(mail?.template).toBe("calls.guest-notes")
      expect(mail?.headers?.[CALL_NOTES_MAIL_HEADER]).toBe(asked.linkId)
      expect(mail?.subject).toContain("Summary and transcript")
      expect(mail?.text).toContain("We agreed on the Friday release.")
      expect(mail?.text).toContain("Release on Friday")
      expect(mail?.text).toContain("Send the price list")
      const file = mail?.attachments?.[0]
      expect(file?.filename).toBe(GUEST_TRANSCRIPT_FILENAME)
      const transcript = new TextDecoder().decode(file?.content)
      expect(transcript).toContain("[00:01] Ana from Outside (guest): hello from outside")
      expect(transcript).toContain("and from me")
      // Fenced outside-text markers are for agents, never in a person's email.
      expect(transcript).not.toContain("external-content")
      expect(notAsked.linkId).not.toBe(asked.linkId)

      expect(await mailGuestCallNotes(admin.orgId, callId)).toBe(0)
      await sweepGuestCallNotes()
      expect(notesTo(askedEmail)).toHaveLength(1)
      const [row] = await sql<{ at: Date | null }[]>`
        SELECT after_call_mailed_at AS at FROM kernel.client_actions WHERE id = ${asked.linkId}`
      expect(row?.at).not.toBeNull()
    })

    it("the summary failed: the transcript alone, and the email says so", async () => {
      const { callId } = await finalisedWithGuests(null)
      expect(await mailGuestCallNotes(admin.orgId, callId)).toBe(1)
      const [mail] = notesTo(`asked.${callId.slice(0, 8)}@outside.example`)
      expect(mail?.subject).toStartWith("Transcript:")
      expect(mail?.text).toContain("could not be written")
      expect(mail?.attachments?.[0]?.filename).toBe(GUEST_TRANSCRIPT_FILENAME)
    })

    it("no transcript (transcription off or nothing transcribed): no email, and nothing claimed", async () => {
      const { callId, asked } = await finalisedWithGuests(null, { transcript: false })
      expect(await mailGuestCallNotes(admin.orgId, callId)).toBe(0)
      expect(notesTo(`asked.${callId.slice(0, 8)}@outside.example`)).toHaveLength(0)
      const [row] = await sql<{ at: Date | null }[]>`
        SELECT after_call_mailed_at AS at FROM kernel.client_actions WHERE id = ${asked.linkId}`
      expect(row?.at).toBeNull()
    })

    it("a withdrawn guest, or one who never joined, gets nothing; the sweep sends what a crash left", async () => {
      const { callId, asked } = await finalisedWithGuests({
        text: "Short.",
        points: [],
        capped: false,
      })
      await sql`UPDATE kernel.client_actions SET revoked_at = now(), revoke_reason = 'withdrawn'
                 WHERE id = ${asked.linkId}`
      expect(await mailGuestCallNotes(admin.orgId, callId)).toBe(0)

      const second = await finalisedWithGuests({ text: "Short.", points: [], capped: false })
      await sql`UPDATE kernel.call_participants SET joined_at = NULL
                 WHERE call_id = ${second.callId} AND client_action_id = ${second.asked.linkId}`
      expect(await mailGuestCallNotes(admin.orgId, second.callId)).toBe(0)

      // The finaliser's process died between its commit and the send: the minute sweep sends it.
      const third = await finalisedWithGuests({ text: "Short.", points: [], capped: false })
      const thirdEmail = `asked.${third.callId.slice(0, 8)}@outside.example`
      await sweepGuestCallNotes()
      expect(notesTo(thirdEmail)).toHaveLength(1)
    })
  })

  it("a guest's transcript lines carry the name they typed, marked as a guest", async () => {
    const callId = await startCall()
    const g = await admitted(callId, "fi.guest@outside.example")
    expect((await guest(callId, "join", g.cookie)).status).toBe(200)
    await sql`UPDATE kernel.call_participants SET joined_at = now() WHERE call_id = ${callId}`
    await seedCallSummaryRow({
      callId,
      orgId: admin.orgId,
      transcript: [
        {
          participantKey: `guest:${g.linkId}`,
          guest: true,
          offsetMs: 1000,
          text: "hello from outside",
        },
      ],
    })
    const res = await api("GET", `/api/calls/${callId}/transcript`, admin.bearer)
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      data: { lines: Array<{ speaker: string; guest: boolean; userId: string | null }> }
    }
    expect(body.data.lines).toEqual([
      expect.objectContaining({ speaker: "Ana from Outside (guest)", guest: true, userId: null }),
    ])
  })

  async function scheduled(at = new Date(Date.now() + 3600_000), thread = threadId) {
    return seedCallRow({
      orgId: admin.orgId,
      threadId: thread,
      room: crypto.randomUUID(),
      startedBy: admin.userId,
      status: "scheduled",
      scheduledAt: at,
      calendarEventRef: `calendar:${crypto.randomUUID()}`,
      transcription: false,
    })
  }

  it("M1: a join link to a call is made only for a member of its thread who was not removed from it", async () => {
    const callId = await startCall()
    const asks = (userId: string) =>
      mintClientAction({
        orgId: admin.orgId,
        kind: "join",
        targetApp: "kernel",
        targetType: "call",
        targetId: callId,
        contactId: null,
        invitedEmail: "me.personal@outside.example",
        expiresInDays: 7,
        createdByUserId: userId,
        approvedByUserId: admin.userId,
      }).then(
        () => "minted",
        (err: unknown) => (err instanceof ClientActionError ? err.code : String(err)),
      )
    // The kernel view answers nothing to a person outside the thread (the agent tool's preflight
    // and the mint read it as them).
    expect(
      await viewTarget({
        orgId: admin.orgId,
        targetApp: "kernel",
        targetType: "call",
        targetId: callId,
        actingUserId: outsider.userId,
      }),
    ).toBe("down")
    expect(await asks(outsider.userId)).toBe("TARGET_UNAVAILABLE")
    // A member removed from this call (denied) cannot bring an address back in either.
    await denyIdentities(callId, [`${member.userId}:web1`])
    expect(await asks(member.userId)).toBe("TARGET_UNAVAILABLE")
    expect(
      await sql`SELECT 1 FROM kernel.client_actions WHERE target_id = ${callId}
                 AND invited_email = 'me.personal@outside.example'`,
    ).toHaveLength(0)
    // A member of the thread still can.
    expect(await asks(third.userId)).toBe("minted")
  })

  it("M2: a guest never starts a scheduled meeting and never ends it; the first member's join does", async () => {
    const callId = await scheduled()
    const g = await admitted(callId, "gu.early@outside.example")
    media.rooms.length = 0
    const early = await guest(callId, "join", g.cookie)
    expect(early.status).toBe(409)
    expect(((await early.json()) as { error: { code: string } }).error.code).toBe(
      "call_not_started",
    )
    // The page-close beacon of an early guest changes nothing.
    expect((await guest(callId, "leave", g.cookie, { body: "{}" })).status).toBe(200)
    const [still] = await sql<
      { status: string }[]
    >`SELECT status FROM kernel.calls WHERE id = ${callId}`
    expect(still?.status).toBe("scheduled")
    expect(media.rooms).toEqual([])
    // A member opens it; the guest then joins.
    const m = await api("POST", `/api/calls/${callId}/join`, member.bearer, { deviceId: "web7" })
    expect(m.status).toBe(200)
    expect((await guest(callId, "join", g.cookie)).status).toBe(200)
    await sql`UPDATE kernel.call_participants SET joined_at = now()
               WHERE call_id = ${callId} AND client_action_id = ${g.linkId}`
    // The guest leaves while the member's connection is still on its way (the media server's
    // leave, then the page's): the call goes on.
    await handleLiveKitEvent({
      id: `guest-left-${callId}`,
      event: "participant_left",
      createdAtSec: Math.floor(Date.now() / 1000),
      roomName: callId,
      participant: { identity: `guest:${g.linkId}`, joinedAtMs: Date.now() - 1000 },
    })
    const [mid] = await sql<
      { status: string }[]
    >`SELECT status FROM kernel.calls WHERE id = ${callId}`
    expect(mid?.status).toBe("active")
    expect((await guest(callId, "leave", g.cookie, { body: "{}" })).status).toBe(200)
    const [after] = await sql<
      { status: string }[]
    >`SELECT status FROM kernel.calls WHERE id = ${callId}`
    expect(after?.status).toBe("active")
  })

  it("M3: the Invite field never finds another person's private contact, and shows a contact's address only to who can read it", async () => {
    const callId = await startCall()
    const privateName = `Jane Private ${crypto.randomUUID().slice(0, 6)}`
    // Third's own contact: audience `owner` makes it org_access 'none', owned by third.
    await resolveContacts(
      seedContext({ orgId: admin.orgId, now: new Date() }),
      {
        actorType: "user",
        userId: third.userId,
        orgId: admin.orgId,
        scopes: ["*"],
        dimensionGrants: { "*": ["*"] },
      },
      [{ key: "jane", email: "jane.private@outside.example", name: privateName }],
      "owner",
    )
    const before = capture.sent.length
    const res = await api("POST", `/api/calls/${callId}/guests`, member.bearer, {
      query: privateName,
    })
    expect(res.status).toBe(422)
    const text = await res.text()
    expect(text).not.toContain("jane.private@outside.example")
    expect(capture.sent.slice(before).some((m) => m.to === "jane.private@outside.example")).toBe(
      false,
    )
    // Its owner can invite it by name; the other members see the address masked.
    const own = await api("POST", `/api/calls/${callId}/guests`, third.bearer, {
      query: privateName,
    })
    expect(own.status).toBe(201)
    expect(((await own.json()) as { data: { email: string } }).data.email).toBe(
      "jane.private@outside.example",
    )
    const seen = async (bearer: string) =>
      (
        (await (await api("GET", `/api/calls/${callId}/guests`, bearer)).json()) as {
          data: Array<{ email: string }>
        }
      ).data.map((g) => g.email)
    expect(await seen(member.bearer)).toEqual(["j…@outside.example"])
    expect(await seen(third.bearer)).toEqual(["jane.private@outside.example"])
  })

  it("m3: a join link covers its meeting's day, or is refused when no link lasts that long", async () => {
    const far = await scheduled(new Date(Date.now() + 40 * 86_400_000))
    const res = await api("POST", `/api/calls/${far}/guests`, admin.bearer, {
      query: "far.away@outside.example",
    })
    expect(res.status).toBe(422)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("meeting_too_far")
    // The agent path chooses its own lifetime: one that ends before the meeting is refused.
    const tenDays = await scheduled(new Date(Date.now() + 10 * 86_400_000))
    const short = await mintClientAction({
      orgId: admin.orgId,
      kind: "join",
      targetApp: "kernel",
      targetType: "call",
      targetId: tenDays,
      contactId: null,
      invitedEmail: "short.link@outside.example",
      expiresInDays: 7,
      createdByUserId: admin.userId,
      approvedByUserId: admin.userId,
    }).then(
      () => "minted",
      (err: unknown) => (err instanceof ClientActionError ? err.code : String(err)),
    )
    expect(short).toBe("LINK_ENDS_BEFORE_MEETING")
  })

  it("m6: a guest's join and leave are throttled per link", async () => {
    const callId = await startCall()
    const g = await admitted(callId, "loop.guest@outside.example")
    const statuses: number[] = []
    for (let i = 0; i < 11; i++) statuses.push((await guest(callId, "join", g.cookie)).status)
    expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true)
    expect(statuses[10]).toBe(429)
  })

  it("m2: deleting the event ends its scheduled call and withdraws the guest links; moving it moves the call", async () => {
    const callId = await scheduled()
    const [row] = await sql<{ ref: string }[]>`
      SELECT calendar_event_ref AS ref FROM kernel.calls WHERE id = ${callId}`
    const ref = row?.ref ?? ""
    const g = await admitted(callId, "moved.guest@outside.example")
    const later = new Date(Date.now() + 9 * 86_400_000)
    expect(await schedule.moveEventCalls(admin.orgId, ref, later)).toEqual([callId])
    const [moved] = await sql<{ scheduled_at: Date }[]>`
      SELECT scheduled_at FROM kernel.calls WHERE id = ${callId}`
    expect(new Date(moved?.scheduled_at ?? 0).getTime()).toBe(later.getTime())
    const [link] = await sql<{ expires_at: Date }[]>`
      SELECT expires_at FROM kernel.client_actions WHERE id = ${g.linkId}`
    expect(new Date(link?.expires_at ?? 0).getTime()).toBeGreaterThanOrEqual(
      later.getTime() + 86_400_000 - 1000,
    )
    expect(await schedule.cancelEventCalls(admin.orgId, ref)).toEqual([callId])
    const [gone] = await sql<
      { status: string }[]
    >`SELECT status FROM kernel.calls WHERE id = ${callId}`
    expect(gone?.status).toBe("ended")
    const [dead] = await sql<{ revoked_at: Date | null }[]>`
      SELECT revoked_at FROM kernel.client_actions WHERE id = ${g.linkId}`
    expect(dead?.revoked_at).not.toBeNull()
    expect((await guest(callId, "join", g.cookie)).status).toBe(403)
  })

  it("m8: a meeting whose event was not made leaves no thread and no call behind", async () => {
    const made = await scheduleCall({
      orgId: admin.orgId,
      userId: admin.userId,
      title: "Never made",
      scheduledAt: new Date(Date.now() + 3600_000),
      attendeeEmails: [],
    })
    expect(made.createdThread).toBe(true)
    await schedule.discardScheduledCall(admin.orgId, made)
    expect(await sql`SELECT 1 FROM kernel.calls WHERE id = ${made.callId}`).toHaveLength(0)
    expect(await sql`SELECT 1 FROM kernel.threads WHERE id = ${made.threadId}`).toHaveLength(0)
  })

  it("D54: a scheduled call whose calendar event is not there ends after the grace, links withdrawn", async () => {
    const { eventIds } = await seedTeamCalendar(
      seedContext({ orgId: admin.orgId, now: new Date() }),
      {
        actorType: "user",
        userId: admin.userId,
        orgId: admin.orgId,
        scopes: ["*"],
        dimensionGrants: { "*": ["*"] },
      },
      {
        accountEmail: `orphan-${crypto.randomUUID().slice(0, 8)}@calendar.test`,
        calendarExternalId: `orphan-${crypto.randomUUID()}`,
        calendarName: "Orphan sweep",
        timezone: "UTC",
        people: {},
        events: [{ key: "kept", title: "Kept meeting", day: 1, startHour: 9, attendees: [] }],
      },
    )
    const evt = eventIds[0] ?? ""
    expect(evt).not.toBe("")
    const missing = await scheduled() // its ref names an event that was never committed
    const g = await admitted(missing, "orphan.guest@outside.example")
    const kept = await scheduled()
    await sql`UPDATE kernel.calls SET calendar_event_ref = ${`calendar:${evt}`} WHERE id = ${kept}`
    const noRef = await scheduled()
    await sql`UPDATE kernel.calls SET calendar_event_ref = NULL WHERE id = ${noRef}`
    const fresh = await scheduled() // missing too, but inside the grace
    await sql`UPDATE kernel.calls SET created_at = now() - interval '31 minutes'
                 WHERE id IN (${missing}, ${kept}, ${noRef})`
    expect(await schedule.sweepOrphanScheduledCalls()).toBeGreaterThanOrEqual(2)
    const rows = await sql<{ id: string; status: string }[]>`
        SELECT id, status FROM kernel.calls WHERE id IN (${missing}, ${kept}, ${noRef}, ${fresh})`
    const status = Object.fromEntries(rows.map((r) => [r.id, r.status]))
    expect(status[missing]).toBe("ended")
    expect(status[noRef]).toBe("ended")
    expect(status[kept]).toBe("scheduled")
    expect(status[fresh]).toBe("scheduled")
    const [dead] = await sql<{ revoked_at: Date | null }[]>`
        SELECT revoked_at FROM kernel.client_actions WHERE id = ${g.linkId}`
    expect(dead?.revoked_at).not.toBeNull()
  })

  it("S16: Call in a meeting's thread joins its scheduled call when due (first join starts it); a later meeting is left alone", async () => {
    const thread = await minimal.thread(admin.orgId, admin.userId, {
      participantIds: [member.userId],
    })
    const later = await scheduled(new Date(Date.now() + 3 * 3600_000), thread)
    const due = await scheduled(new Date(Date.now() + 5 * 60_000), thread)
    const g = await admitted(due, "early.guest@outside.example")
    expect((await guest(due, "join", g.cookie)).status).toBe(409) // not started yet
    const joined = await startCall(thread)
    expect(joined).toBe(due)
    const rows = await sql<{ id: string; status: string }[]>`
      SELECT id, status FROM kernel.calls WHERE id IN (${due}, ${later})`
    const status = Object.fromEntries(rows.map((r) => [r.id, r.status]))
    expect(status[due]).toBe("active")
    expect(status[later]).toBe("scheduled")
    expect((await guest(due, "join", g.cookie)).status).toBe(200)
    // The other member's Call joins the same, now live, call.
    const res = await api("POST", `/api/threads/${thread}/calls`, member.bearer, {
      deviceId: "web2",
    })
    expect(((await res.json()) as { data: { call: { id: string } } }).data.call.id).toBe(due)
  })

  it("S16: a meeting not due yet leaves Call to start a call of its own", async () => {
    const thread = await minimal.thread(admin.orgId, admin.userId, {
      participantIds: [member.userId],
    })
    const later = await scheduled(new Date(Date.now() + 3 * 3600_000), thread)
    const fresh = await startCall(thread)
    expect(fresh).not.toBe(later)
    const [row] = await sql<
      { status: string }[]
    >`SELECT status FROM kernel.calls WHERE id = ${later}`
    expect(row?.status).toBe("scheduled")
  })

  it("m8: two scheduled calls of one thread started together: one starts, the other is 409 call_busy (never 500)", async () => {
    const thread = await minimal.thread(admin.orgId, admin.userId, {
      participantIds: [member.userId],
    })
    const a = await scheduled(undefined, thread)
    const b = await scheduled(undefined, thread)
    const [ra, rb] = await Promise.all([
      api("POST", `/api/calls/${a}/join`, admin.bearer, { deviceId: "web-a" }),
      api("POST", `/api/calls/${b}/join`, member.bearer, { deviceId: "web-b" }),
    ])
    expect([ra.status, rb.status].sort()).toEqual([200, 409])
  })
})
