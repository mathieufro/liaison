// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The routes the native apps' communication screens call (threads and
// messages, mentions, search, attention, sessions on the owner's computers,
// bug reports, dictation, access and secret request cards), called the way
// the apps call them (native headers, no browser signal) against the real
// handlers. The contract check runs on every answer in tests (success(),
// middleware/native-contract-check.ts), so a 500 here is a handler that broke
// its declared shape, and a refusal's error envelope is checked too. Each
// route is reached on its success path where a seed allows it.
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { app } from "~/app"
import { sql } from "~/db"
import { env } from "~/lib/env"
import { signAccessToken } from "~/modules/auth/jwt"
import { seedOrgRow, seedUserRows, seedUserScopeGrantRow } from "~/seed/factories/org/rows"
import { seedThreadParticipantRow, seedThreadRow } from "~/seed/factories/threads/rows"
import { nativeRequest } from "~/tests/helpers/native-request"
import { clearRedisPatterns } from "~/tests/route-test-setup"

const ORG = "6a1b0000-0000-4000-8000-00000000d001"
const USER = "6a1b0000-0000-4000-8000-00000000d002"
const PEER = "6a1b0000-0000-4000-8000-00000000d003"
const THREAD = "6a1b0000-0000-4000-8000-00000000d004"
const MISSING = "6a1b0000-0000-4000-8000-00000000dfff"

let token: string

/** The answer's status and body, after the contract check had its say (a violation is a 500). */
async function call(path: string, init: Parameters<typeof nativeRequest>[2] = {}) {
  const res = await nativeRequest(app, path, { token, ...init })
  const text = await res.text()
  if (res.status === 500) throw new Error(`${path} answered 500: ${text}`)
  return { status: res.status, body: text ? (JSON.parse(text) as any) : null }
}

/** A refusal in the error envelope. */
function expectRefusal(res: { status: number; body: any }, status?: number) {
  if (status !== undefined) expect(res.status).toBe(status)
  else expect(res.status).toBeGreaterThanOrEqual(400)
  expect(typeof res.body.error.message).toBe("string")
}

async function clearThreads() {
  const owned = sql`SELECT id FROM kernel.threads WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.message_reactions WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.messages WHERE thread_id IN (${owned})`
  await sql`DELETE FROM kernel.thread_participants WHERE thread_id IN (${owned})`
  await sql`DELETE FROM kernel.threads WHERE org_id = ${ORG}`
}

describe("native contract: communication routes, as the apps call them", () => {
  beforeAll(async () => {
    await clearRedisPatterns(["ratelimit:*", "bruteforce:*"])
    await seedOrgRow(
      { id: ORG, name: "Native Comms Org", slug: "native-comms-org" },
      { onConflict: "skip" },
    )
    await seedUserRows(
      [
        { id: USER, orgId: ORG, email: "native-comms@t.com", name: "Nadia Comms" },
        { id: PEER, orgId: ORG, email: "native-peer@t.com", name: "Pierre Peer" },
      ],
      { onConflict: "skip" },
    )
    for (const scope of [
      "kernel",
      "kernel:threads:read",
      "kernel:threads:write",
      "kernel:users:read",
      "kernel:scope_requests:admin",
    ]) {
      await seedUserScopeGrantRow({ userId: USER, orgId: ORG, scope })
    }
    for (const scope of ["kernel", "kernel:threads:read", "kernel:threads:write"]) {
      await seedUserScopeGrantRow({ userId: PEER, orgId: ORG, scope })
    }
    // A rerun on the same database starts from fresh threads and requests.
    await clearThreads()
    await sql`DELETE FROM kernel.scope_requests WHERE org_id = ${ORG}`
    await seedThreadRow({
      id: THREAD,
      orgId: ORG,
      handle: "native-comms",
      title: "Native comms",
      type: "thread",
      createdBy: USER,
    })
    await seedThreadParticipantRow({ threadId: THREAD, userId: USER, orgId: ORG, role: "admin" })
    token = await signAccessToken(
      {
        userId: USER,
        orgId: ORG,
        name: "Nadia Comms",
        authVersion: 1,
        permissionVersion: 1,
        scopes: ["kernel"],
      },
      env.JWT_SECRET,
    )
  })

  afterAll(async () => {
    await clearThreads()
    await sql`DELETE FROM kernel.scope_requests WHERE org_id = ${ORG}`
  })

  describe("threads", () => {
    it("creates a group, a DM, and answers the existing DM for the same people", async () => {
      const group = await call("/api/threads", {
        method: "POST",
        json: { title: "Launch crew", participantIds: [PEER] },
      })
      expect(group.status).toBe(200)
      expect(group.body.data.deduplicated).toBe(false)
      expect(group.body.data.participants.length).toBe(2)

      const dm = await call("/api/threads", {
        method: "POST",
        json: { participantIds: [PEER], initialMessage: { content: "Hi Pierre" } },
      })
      expect(dm.status).toBe(200)
      expect(dm.body.data.deduplicated).toBe(false)
      expect(typeof dm.body.data.initialMessageId).toBe("string")

      const again = await call("/api/threads", { method: "POST", json: { participantIds: [PEER] } })
      expect(again.status).toBe(200)
      expect(again.body.data.deduplicated).toBe(true)
      expect(again.body.data.id).toBe(dm.body.data.id)

      const unread = await call("/api/threads/unread-count")
      expect(unread.status).toBe(200)
      expect(typeof unread.body.data.count).toBe("number")
    })

    it("edits, reacts to, replies to and deletes a message", async () => {
      const posted = await call(`/api/threads/${THREAD}/messages`, {
        method: "POST",
        json: { content: "First draft", correlationId: crypto.randomUUID() },
      })
      expect(posted.status).toBe(200)
      const id = posted.body.data.id as string
      const base = `/api/threads/${THREAD}/messages/${id}`

      const edited = await call(base, { method: "PATCH", json: { content: "Final words" } })
      expect(edited.status).toBe(200)
      expect(edited.body.data.content).toBe("Final words")
      expect(typeof edited.body.data.editedAt).toBe("string")

      const added = await call(`${base}/reactions`, { method: "POST", json: { emoji: "👍" } })
      expect(added.body.data).toEqual({ added: true })
      const twice = await call(`${base}/reactions`, { method: "POST", json: { emoji: "👍" } })
      expect(twice.body.data).toEqual({ added: false })
      const removed = await call(`${base}/reactions/${encodeURIComponent("👍")}`, {
        method: "DELETE",
      })
      expect(removed.body.data).toEqual({ removed: true })

      const reply = await call(`/api/threads/${THREAD}/messages`, {
        method: "POST",
        json: { content: "A reply", replyRootId: id, correlationId: crypto.randomUUID() },
      })
      expect(reply.status).toBe(200)
      const replies = await call(`${base}/replies`)
      expect(replies.status).toBe(200)
      expect(replies.body.data.root.id).toBe(id)
      expect(replies.body.data.replies.map((r: { id: string }) => r.id)).toContain(
        reply.body.data.id,
      )
      expect(Array.isArray(replies.body.meta.hiddenRuns)).toBe(true)
      const repliesRead = await call(`${base}/replies/read`, { method: "POST" })
      expect(repliesRead.status).toBe(200)
      expect(repliesRead.body.data.ok).toBe(true)

      const deleted = await call(base, { method: "DELETE" })
      expect(deleted.status).toBe(200)
      expect(deleted.body.data.id).toBe(id)

      const gone = await call(base, { method: "PATCH", json: { content: "again" } })
      expectRefusal(gone, 404)
    })

    it("seats and removes a participant, marks read, sets the caller's flags", async () => {
      const seated = await call(`/api/threads/${THREAD}/participants`, {
        method: "POST",
        json: { userId: PEER },
      })
      expect(seated.status).toBe(200)
      expect(seated.body.data.added).toBe(true)
      const removed = await call(`/api/threads/${THREAD}/participants/${PEER}`, {
        method: "DELETE",
      })
      expect(removed.body.data).toEqual({ removed: true })
      const notSeated = await call(`/api/threads/${THREAD}/participants/${PEER}`, {
        method: "DELETE",
      })
      expectRefusal(notSeated)

      const read = await call(`/api/threads/${THREAD}/read`, { method: "PATCH", json: {} })
      expect(read.status).toBe(200)
      expect(read.body.data.ok).toBe(true)
      expect(typeof read.body.data.unreadCount).toBe("number")

      const state = await call(`/api/threads/${THREAD}/state`, {
        method: "PATCH",
        json: { isMuted: true },
      })
      expect(state.body.data).toEqual({ ok: true })
      await call(`/api/threads/${THREAD}/state`, { method: "PATCH", json: { isMuted: false } })
    })
  })

  describe("mentions and search", () => {
    it("lists members for the people picker", async () => {
      const members = await call("/api/mentions/members?q=Pierre")
      expect(members.status).toBe(200)
      expect(members.body.data.map((m: { id: string }) => m.id)).toContain(PEER)
      expect(members.body.meta.total).toBeGreaterThanOrEqual(1)
    })

    it("mention autocomplete and search answer a page, or 503 while the index is down", async () => {
      for (const path of [
        "/api/mentions?q=Pierre",
        "/api/search?q=Native",
        "/api/search/page?q=Native&limit=5",
      ]) {
        const res = await call(path)
        if (res.status === 503) expect(res.body.error.code).toBe("SEARCH_UNAVAILABLE")
        else {
          expect(res.status).toBe(200)
          expect(res.body.data).toBeDefined()
        }
      }
    })
  })

  describe("attention", () => {
    it("bulk-reads the items on screen and undoes it", async () => {
      const bulk = await call("/api/attention-items/mark-read-bulk", {
        method: "POST",
        json: { items: [{ app: "kernel", entityType: "thread", entityId: THREAD }] },
      })
      expect(bulk.status).toBe(200)
      expect(typeof bulk.body.data.marked).toBe("number")
      const undo = await call("/api/attention-items/mark-unread", {
        method: "POST",
        json: { eventIds: [MISSING] },
      })
      expect(undo.body.data).toEqual({ restored: 0 })
    })
  })

  describe("sessions on the owner's computers", () => {
    it("lists the caller's sessions; another's or a missing one is a 404 not_found", async () => {
      const list = await call("/api/me/node-sessions?group=running&v=2")
      expect(list.status).toBe(200)
      expect(list.body.data).toEqual({ sessions: [], nextCursor: null })
      for (const [path, init] of [
        [`/api/me/node-sessions/${MISSING}`, {}],
        [`/api/me/node-sessions/${MISSING}/events?after=0`, {}],
        [
          `/api/me/node-sessions/${MISSING}/commands`,
          { method: "POST", json: { type: "stop", payload: {} } },
        ],
      ] as const) {
        const res = await call(path, init)
        expectRefusal(res, 404)
        expect(res.body.error.code).toBe("not_found")
      }
    })
  })

  describe("starting a session on the owner's computers", () => {
    it("lists the caller's computers and refuses a start no computer can run", async () => {
      const nodes = await call("/api/nodes/me")
      expect(nodes.status).toBe(200)
      expect(nodes.body.data).toEqual({ nodes: [], queuedJobs: 0 })
      const start = await call("/api/me/node-sessions", {
        method: "POST",
        json: { prompt: "Fix the failing export test", model: "claude-sonnet-4-5" },
      })
      expectRefusal(start, 409)
      expect(start.body.error.code).toBe("no_node")
      // The start body is strict: an unknown field is a validation error, never a start.
      expectRefusal(
        await call("/api/me/node-sessions", {
          method: "POST",
          json: { prompt: "x", model: "m", folderPath: "/Users/x" },
        }),
        400,
      )
    })
  })

  describe("bug reports", () => {
    it("answers forwarding, the drafts, and refuses a missing draft", async () => {
      const forwarding = await call("/api/bug-reports/forwarding")
      expect(forwarding.status).toBe(200)
      expect(typeof forwarding.body.data.available).toBe("boolean")
      const drafts = await call("/api/bug-reports/drafts")
      expect(drafts.body.data).toEqual([])
      expectRefusal(await call(`/api/bug-reports/drafts/${MISSING}`), 404)
      expectRefusal(await call(`/api/bug-reports/drafts/${MISSING}`, { method: "DELETE" }), 404)
      expectRefusal(
        await call(`/api/bug-reports/drafts/${MISSING}/send`, {
          method: "POST",
          json: { digest: "a".repeat(64) },
        }),
      )
    })

    it("files a report, and previews a forward or refuses it when forwarding is off", async () => {
      const filed = await call("/api/bug-reports", {
        method: "POST",
        json: { description: "The send button does nothing", context: { appVersion: "2.0.0" } },
      })
      if (filed.status === 200) expect(typeof filed.body.data.attachmentsPersisted).toBe("number")
      else expectRefusal(filed)
      const preview = await call("/api/bug-reports/forward-preview", {
        method: "POST",
        json: { description: "The send button does nothing" },
      })
      if (preview.status === 200) expect(typeof preview.body.data.digest).toBe("string")
      else expectRefusal(preview, 409)
    })
  })

  describe("home", () => {
    it("answers a null brief when the caller has no morning-brief routine", async () => {
      const brief = await call("/api/home/brief")
      expect(brief.status).toBe(200)
      expect(brief.body.data).toBeNull()
    })
  })

  describe("dictation", () => {
    it("answers capabilities, and refuses audio it cannot read in the envelope", async () => {
      const caps = await call("/api/assist/capabilities")
      expect(caps.status).toBe(200)
      expect(typeof caps.body.data.dictation).toBe("boolean")
      const transcribe = await call("/api/assist/transcribe", {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: "not audio",
      })
      expectRefusal(transcribe, 415)
      expect(transcribe.body.error.code).toBe("unsupported_format")
      const clean = await call("/api/assist/clean-dictation", { method: "POST", json: {} })
      expectRefusal(clean, 400)
    })

    it("proofreads: blank text comes back untouched, a bad body is refused", async () => {
      // Blank text short-circuits before any model call, so the answer is deterministic.
      const blank = await call("/api/assist/proofread", {
        method: "POST",
        json: { text: "   ", format: "text" },
      })
      expect(blank.status).toBe(200)
      expect(blank.body.data).toEqual({ text: "   " })
      const bad = await call("/api/assist/proofread", {
        method: "POST",
        json: { text: "teh", format: "markdown" },
      })
      expectRefusal(bad, 400)
    })
  })

  describe("access and secret request cards", () => {
    it("lists, reads and denies an access request", async () => {
      const created = await call("/api/scope-requests", {
        method: "POST",
        json: { scopes: ["kernel:files:read"], reason: "To open the shared files" },
      })
      expect(created.status).toBe(201)
      const id = created.body.data.id as string
      const inbox = await call("/api/scope-requests?status=pending")
      expect(inbox.status).toBe(200)
      expect(inbox.body.data.map((r: { id: string }) => r.id)).toContain(id)
      const one = await call(`/api/scope-requests/${id}`)
      expect(one.status).toBe(200)
      expect(one.body.data.status).toBe("pending")
      const denied = await call(`/api/scope-requests/${id}/decide`, {
        method: "POST",
        json: { decision: "deny", reason: "Not now" },
      })
      expect(denied.status).toBe(200)
      expect(denied.body.data.status).toBe("denied")
      expectRefusal(await call(`/api/scope-requests/${MISSING}`), 404)
    })

    it("a missing secret request is a 404 envelope on read, complete, authorize and cancel", async () => {
      for (const [path, init] of [
        [`/api/secret-requests/${MISSING}`, {}],
        [`/api/secret-requests/${MISSING}/complete`, { method: "POST" }],
        [`/api/secret-requests/${MISSING}/authorize`, { method: "POST", json: {} }],
        [`/api/secret-requests/${MISSING}/cancel`, { method: "POST" }],
      ] as const) {
        expectRefusal(await call(path, init), 404)
      }
    })
  })
})
