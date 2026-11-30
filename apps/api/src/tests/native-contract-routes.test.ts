// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Every route the native apps call for threads, the live agent turn, attention,
// approvals and files, called the way the apps call them (native headers, no
// browser signal) against the real handlers. The contract check runs on every
// answer in tests (success(), paginated(), middleware/native-contract-check.ts,
// the SSE writer), so a 500 here is a handler that broke its declared shape.
// Each route is reached on its success path where a seed allows it, and on a
// refusal (whose error envelope is checked too).
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { app } from "~/app"
import { sql } from "~/db"
import { env } from "~/lib/env"
import { signAccessToken } from "~/modules/auth/jwt"
import { seedOrgRow, seedUserRows, seedUserScopeGrantRow } from "~/seed/factories/org/rows"
import { seedThreadParticipantRow, seedThreadRow } from "~/seed/factories/threads/rows"
import { nativeRequest } from "~/tests/helpers/native-request"
import { clearRedisPatterns } from "~/tests/route-test-setup"

const ORG = "6a1b0000-0000-4000-8000-00000000c001"
const USER = "6a1b0000-0000-4000-8000-00000000c002"
const THREAD = "6a1b0000-0000-4000-8000-00000000c004"
const MISSING = "6a1b0000-0000-4000-8000-00000000cfff"

let token: string

/** The answer's status, after the contract check had its say (a violation is a 500). */
async function call(path: string, init: Parameters<typeof nativeRequest>[2] = {}) {
  const res = await nativeRequest(app, path, { token, ...init })
  const text = await res.text()
  if (res.status === 500) throw new Error(`${path} answered 500: ${text}`)
  return { status: res.status, body: text ? (JSON.parse(text) as any) : null }
}

describe("native contract routes, as the apps call them", () => {
  beforeAll(async () => {
    await clearRedisPatterns(["ratelimit:*", "bruteforce:*"])
    await seedOrgRow(
      { id: ORG, name: "Native Contract Org", slug: "native-contract-org" },
      { onConflict: "skip" },
    )
    await seedUserRows(
      [{ id: USER, orgId: ORG, email: "native-contract@t.com", name: "Native Contract" }],
      { onConflict: "skip" },
    )
    for (const scope of ["kernel", "kernel:threads:read", "kernel:threads:write"]) {
      await seedUserScopeGrantRow({ userId: USER, orgId: ORG, scope })
    }
    // A rerun on the same database starts from a fresh thread.
    await sql`DELETE FROM kernel.messages WHERE thread_id = ${THREAD}`
    await sql`DELETE FROM kernel.thread_participants WHERE thread_id = ${THREAD}`
    await sql`DELETE FROM kernel.threads WHERE id = ${THREAD}`
    await seedThreadRow({
      id: THREAD,
      orgId: ORG,
      handle: "native-contract",
      title: "Native contract",
      type: "thread",
      createdBy: USER,
    })
    await seedThreadParticipantRow({ threadId: THREAD, userId: USER, orgId: ORG, role: "admin" })
    token = await signAccessToken(
      {
        userId: USER,
        orgId: ORG,
        name: "Native Contract",
        authVersion: 1,
        permissionVersion: 1,
        scopes: ["kernel"],
      },
      env.JWT_SECRET,
    )
  })

  afterAll(async () => {
    await sql`DELETE FROM kernel.messages WHERE thread_id = ${THREAD}`
  })

  describe("threads and messages", () => {
    it("posts a message, then lists and reads the thread and its messages", async () => {
      const posted = await call(`/api/threads/${THREAD}/messages`, {
        method: "POST",
        json: { content: "Hello from a native app", correlationId: crypto.randomUUID() },
      })
      expect(posted.status).toBe(200)
      expect(posted.body.data.threadType).toBe("thread")

      const list = await call("/api/threads")
      expect(list.status).toBe(200)
      expect(list.body.data.some((t: { id: string }) => t.id === THREAD)).toBe(true)
      expect(list.body.meta).toHaveProperty("hasMore")

      const read = await call(`/api/threads/${THREAD}`)
      expect(read.status).toBe(200)
      expect(read.body.data.access).toBe("member")

      const messages = await call(`/api/threads/${THREAD}/messages`)
      expect(messages.status).toBe(200)
      expect(messages.body.data[0].content).toBe("Hello from a native app")
      expect(Array.isArray(messages.body.meta.hiddenRuns)).toBe(true)
    })

    it("refuses in the error envelope: an unknown thread, a DM with no personal agent", async () => {
      const unknown = await call(`/api/threads/${MISSING}`)
      expect(unknown.status).toBe(404)
      expect(typeof unknown.body.error.message).toBe("string")
      const dm = await call("/api/threads/dm", { method: "POST", json: {} })
      expect(dm.status).toBe(404)
      expect(dm.body.error.code).toBe("personal_agent_missing")
      const invalid = await call(`/api/threads/${THREAD}/messages`, { method: "POST", json: {} })
      expect(invalid.status).toBe(400)
      expect(invalid.body.error.code).toBe("VALIDATION_ERROR")
    })
  })

  describe("the live agent turn", () => {
    it("stream-state answers idle for a thread with no run", async () => {
      const state = await call(`/api/agent/stream-state/${THREAD}`)
      expect(state.status).toBe(200)
      expect(state.body.data).toEqual({ active: false })
    })

    it("re-attach to an unknown turn is a 404 envelope", async () => {
      const turn = await call(`/api/agent/turns/${MISSING}/events`)
      expect(turn.status).toBe(404)
      expect(typeof turn.body.error.message).toBe("string")
    })
  })

  describe("attention", () => {
    it("lists the feed and marks an item read", async () => {
      const feed = await call("/api/attention-items")
      expect(feed.status).toBe(200)
      expect(Array.isArray(feed.body.data.items)).toBe(true)
      const read = await call("/api/attention-items/mark-read", {
        method: "POST",
        json: { app: "kernel", entityType: "thread", entityId: THREAD },
      })
      expect(read.status).toBe(204)
    })

    it("a malformed mark-read is refused in the error envelope", async () => {
      const bad = await call("/api/attention-items/mark-read", {
        method: "POST",
        json: { app: "kernel", entityType: "thread" },
      })
      expect(bad.status).toBe(400)
      expect(bad.body.error.code).toBe("VALIDATION_ERROR")
    })
  })

  describe("approvals", () => {
    it("lists a thread's approvals (none)", async () => {
      const list = await call(`/api/approvals?threadId=${THREAD}`)
      expect(list.status).toBe(200)
      expect(list.body.data).toEqual([])
    })

    it("an unknown request is a 404 envelope on read, result, decide and payload", async () => {
      for (const [path, init] of [
        [`/api/approvals/${MISSING}`, {}],
        [`/api/approvals/${MISSING}/result`, {}],
        [
          `/api/approvals/${MISSING}/decide`,
          { method: "POST", json: { decision: "deny", reason: "no" } },
        ],
        [`/api/approvals/${MISSING}/payload`, { method: "POST", json: { fields: { a: 1 } } }],
      ] as const) {
        const res = await call(path, init)
        expect(res.status).toBe(404)
        expect(typeof res.body.error.message).toBe("string")
      }
    })
  })

  describe("files", () => {
    it("refusals of the upload and download routes are error envelopes", async () => {
      const upload = await call("/api/files/upload-url", {
        method: "POST",
        json: {
          app: "kernel",
          entityType: "message",
          entityId: MISSING,
          filename: "a.txt",
          mimeType: "text/plain",
          sizeBytes: 3,
        },
      })
      expect(upload.status).toBeGreaterThanOrEqual(400)
      expect(typeof upload.body.error.message).toBe("string")

      const confirm = await call("/api/files/confirm", {
        method: "POST",
        json: { fileToken: "not-a-token" },
      })
      expect(confirm.status).toBeGreaterThanOrEqual(400)
      expect(typeof confirm.body.error.message).toBe("string")

      for (const path of [`/api/files/${MISSING}/metadata`, `/api/files/${MISSING}/download-url`]) {
        const res = await call(path)
        expect(res.status).toBe(404)
        expect(typeof res.body.error.message).toBe("string")
      }

      // A composer drops a staged attachment with DELETE; a missing file is a 404 envelope.
      const removed = await call(`/api/files/${MISSING}`, { method: "DELETE" })
      expect(removed.status).toBe(404)
      expect(typeof removed.body.error.message).toBe("string")
    })

    it("opens a composer upload session on a thread message", async () => {
      const session = await call("/api/files/upload-sessions", {
        method: "POST",
        json: { targetApp: "kernel", targetEntityType: "message" },
      })
      // Whether this caller may stage onto kernel messages is the files rules' call;
      // either answer is checked against the contract (a violation is a 500).
      expect([200, 403, 404]).toContain(session.status)
      if (session.status === 200) expect(session.body.data.targetApp).toBe("kernel")
    })
  })
})
