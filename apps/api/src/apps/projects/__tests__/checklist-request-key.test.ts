// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The checklist add and the validations route run once per Idempotency-Key. A phone
// whose answer was lost sends the same request again with the same key: the items
// must not be added twice, and a Fail note must not be posted to the task's
// discussion twice.
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { sql } from "drizzle-orm"
import { app } from "~/app"
import { extractRows } from "~/db"
import { withSystemDb } from "~/db/privileged"
import * as minimal from "~/seed/tiers/minimal"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

let admin: minimal.Session

function call(path: string, init: { method?: string; body?: unknown; key?: string } = {}) {
  return app.request(path, {
    method: init.method ?? "POST",
    headers: {
      Authorization: `Bearer ${admin.bearer}`,
      "Content-Type": "application/json",
      ...(init.key ? { "Idempotency-Key": init.key } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  })
}

async function data(res: Response): Promise<any> {
  return ((await res.json()) as { data?: unknown }).data
}

async function newTask(): Promise<{ projectId: string; taskId: string; threadId: string }> {
  const project = await data(
    await call("/api/projects", { body: { name: `Checklist ${crypto.randomUUID().slice(0, 6)}` } }),
  )
  const levels = await call(`/api/projects/${project.id}/validation-levels`, {
    method: "PUT",
    body: { levels: [{ name: "QA" }] },
  })
  expect(levels.status).toBe(200)
  const task = await data(await call(`/api/projects/${project.id}/tasks`, { body: { title: "T" } }))
  return { projectId: project.id, taskId: task.id, threadId: task.threadId }
}

async function threadMessages(threadId: string, like: string): Promise<number> {
  const rows = await withSystemDb("checklist-request-key-test", (db) =>
    db.execute(sql`
      SELECT count(*)::int AS n FROM kernel.messages
      WHERE thread_id = ${threadId}::uuid AND content LIKE ${like}
    `),
  )
  return extractRows<{ n: number }>(rows)[0]?.n ?? 0
}

beforeAll(async () => {
  await acquireTestLock()
  admin = await minimal.adminSession((await createTestOrg()).id)
}, 120_000)

afterAll(releaseTestLock)

describe("projects checklist writes take a request key", () => {
  it("an add sent again with the same key adds the items once", async () => {
    const { projectId, taskId } = await newTask()
    const base = `/api/projects/${projectId}/tasks/${taskId}/checklist`
    const key = crypto.randomUUID()
    const body = { items: [{ title: "Check the invoice VAT" }] }
    const first = await call(base, { body, key })
    expect(first.status).toBe(200)
    const again = await call(base, { body, key })
    expect(again.status).toBe(200)
    expect(again.headers.get("Idempotent-Replay")).toBe("true")

    const view = await data(await call(base, { method: "GET" }))
    expect((view.items as { title: string }[]).map((i) => i.title)).toEqual([
      "Check the invoice VAT",
    ])

    // A new key is a new add.
    expect((await call(base, { body, key: crypto.randomUUID() })).status).toBe(200)
    const after = await data(await call(base, { method: "GET" }))
    expect(after.items).toHaveLength(2)
  }, 60_000)

  it("a Fail with a note sent again with the same key posts the note once", async () => {
    const { projectId, taskId, threadId } = await newTask()
    const base = `/api/projects/${projectId}/tasks/${taskId}/checklist`
    const added = await data(await call(base, { body: { items: [{ title: "Rates" }] } }))
    const itemId = (added.items as { id: string }[])[0]!.id
    const key = crypto.randomUUID()
    const body = { itemId, level: "QA", state: "fail", note: "Wrong rate on line 3" }
    const first = await call(`${base}/validations`, { body, key })
    expect(first.status).toBe(200)
    const again = await call(`${base}/validations`, { body, key })
    expect(again.status).toBe(200)
    expect(again.headers.get("Idempotent-Replay")).toBe("true")
    expect(await threadMessages(threadId, "%Wrong rate on line 3%")).toBe(1)

    // The same key with another body is refused and runs nothing.
    const other = await call(`${base}/validations`, {
      body: { ...body, note: "Another note" },
      key,
    })
    expect(other.status).toBe(422)
    expect(await threadMessages(threadId, "%Another note%")).toBe(0)
  }, 60_000)
})
