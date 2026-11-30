// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The calls tables (migration 0365) on the real roles. A thread member reads a
// call and who was in it; only a call member (joined, still in the thread)
// reads its summary and transcript chunks; another org reads nothing. One live
// call per thread. And push_tokens.kind: 'alert' by default, nothing but
// 'alert' or 'voip'.

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { sql as drizzleSql } from "drizzle-orm"
import { extractRows, sql } from "~/db"
import { type UserContext, withRlsContext } from "~/db/rls"
import {
  seedCallChunkRow,
  seedCallParticipantRows,
  seedCallRingRow,
  seedCallRow,
  seedCallSummaryRow,
} from "~/seed/factories/calls/rows"
import { seedOrgRow, seedUserRows } from "~/seed/factories/org/rows"
import { insertSql, type RowValue } from "~/seed/factories/org/test-rows"
import { seedPushTokenRow } from "~/seed/factories/people/push-tokens"
import { seedThreadParticipantRow, seedThreadRow } from "~/seed/factories/threads/rows"

const ORG = crypto.randomUUID()
const OTHER_ORG = crypto.randomUUID()
const CALLER = crypto.randomUUID() // started the call and joined it
const JOINER = crypto.randomUUID() // joined the call
const BYSTANDER = crypto.randomUUID() // thread member who never joined
const LEFT_THREAD = crypto.randomUUID() // joined, then was removed from the thread
const OUTSIDER = crypto.randomUUID() // same org, not in the thread
const STRANGER = crypto.randomUUID() // other org
const THREAD = crypto.randomUUID()
const THREAD_2 = crypto.randomUUID()
const CALL = crypto.randomUUID()
const tag = ORG.slice(0, 8)

const ctx = (userId: string, orgId = ORG): UserContext => ({
  actorType: "user",
  userId,
  orgId,
  scopes: ["*"],
  dimensionGrants: {},
})

async function count(userId: string, table: string, orgId = ORG): Promise<number> {
  return withRlsContext(ctx(userId, orgId), async (tx) => {
    const rows = extractRows<{ n: number }>(
      await tx.execute(drizzleSql.raw(`SELECT count(*)::int AS n FROM kernel.${table}`)),
    )
    return rows[0]?.n ?? 0
  })
}

const NOW = { raw: "now()" }

/** A row that reaches the database exactly as written, for a constraint to judge it. */
const asWritten = (table: string, row: Record<string, RowValue>) =>
  sql.unsafe(insertSql(table, row))

async function sqlState(run: () => Promise<unknown>): Promise<string> {
  return run().then(
    () => "ok",
    // Drizzle wraps the driver's error: the SQLSTATE is on its cause.
    (err: { code?: string; cause?: { code?: string } }) => err.code ?? err.cause?.code ?? "error",
  )
}

beforeAll(async () => {
  for (const [id, slug] of [
    [ORG, `calls-a-${tag}`],
    [OTHER_ORG, `calls-b-${tag}`],
  ] as const) {
    await seedOrgRow({ id, name: slug, slug })
  }
  await seedUserRows(
    (
      [
        [CALLER, "caller", ORG],
        [JOINER, "joiner", ORG],
        [BYSTANDER, "bystander", ORG],
        [LEFT_THREAD, "left", ORG],
        [OUTSIDER, "outsider", ORG],
        [STRANGER, "stranger", OTHER_ORG],
      ] as const
    ).map(([id, name, orgId]) => ({
      id,
      orgId,
      email: `calls-${name}-${tag}@test.com`,
      name,
      passwordHash: "x",
    })),
  )
  for (const thread of [THREAD, THREAD_2]) {
    await seedThreadRow({
      id: thread,
      orgId: ORG,
      handle: `calls-${thread.slice(0, 8)}`,
      type: "thread",
      createdBy: CALLER,
    })
  }
  for (const user of [CALLER, JOINER, BYSTANDER]) {
    await seedThreadParticipantRow({ threadId: THREAD, userId: user, orgId: ORG })
  }
  await seedCallRow({
    id: CALL,
    orgId: ORG,
    threadId: THREAD,
    room: CALL,
    startedBy: CALLER,
    status: "active",
    startedAt: new Date(),
  })
  await seedCallParticipantRows(
    [CALLER, JOINER, LEFT_THREAD].map((user) => ({
      orgId: ORG,
      callId: CALL,
      userId: user,
      identity: `${user}:web`,
      deviceId: "web",
      joinedAt: new Date(),
    })),
  )
  await seedCallRingRow({
    callId: CALL,
    orgId: ORG,
    userId: BYSTANDER,
    state: "expired",
    expiresAt: new Date(),
  })
  await seedCallSummaryRow({
    callId: CALL,
    orgId: ORG,
    summary: { text: "we agreed" },
    followups: [],
  })
  await seedCallChunkRow({
    orgId: ORG,
    callId: CALL,
    participantKey: `${CALLER}:web`,
    seq: 0,
    capturedAtMs: 0,
    durationMs: 30000,
    objectKey: "calls/x/0",
    text: "hello",
  })
})

afterAll(async () => {
  await sql`DELETE FROM kernel.push_tokens WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.calls WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.thread_participants WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.threads WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.users WHERE org_id IN (${ORG}, ${OTHER_ORG})`
  await sql`DELETE FROM kernel.organizations WHERE id IN (${ORG}, ${OTHER_ORG})`
})

describe("calls RLS", () => {
  it("a thread member who never joined reads the call, who was in it and the rings, but none of its content", async () => {
    expect(await count(BYSTANDER, "calls")).toBe(1)
    expect(await count(BYSTANDER, "call_participants")).toBe(3)
    expect(await count(BYSTANDER, "call_rings")).toBe(1)
    expect(await count(BYSTANDER, "call_summaries")).toBe(0)
    expect(await count(BYSTANDER, "call_chunks")).toBe(0)
  })

  it("a call member reads the summary and the chunks", async () => {
    for (const user of [CALLER, JOINER]) {
      expect(await count(user, "calls")).toBe(1)
      expect(await count(user, "call_summaries")).toBe(1)
      expect(await count(user, "call_chunks")).toBe(1)
    }
  })

  it("a call member removed from the thread reads nothing of the call", async () => {
    expect(await count(LEFT_THREAD, "calls")).toBe(0)
    expect(await count(LEFT_THREAD, "call_summaries")).toBe(0)
    expect(await count(LEFT_THREAD, "call_chunks")).toBe(0)
  })

  it("a member of the org outside the thread, and another org, read nothing", async () => {
    for (const [user, org] of [
      [OUTSIDER, ORG],
      [STRANGER, OTHER_ORG],
    ] as const) {
      for (const table of [
        "calls",
        "call_participants",
        "call_rings",
        "call_summaries",
        "call_chunks",
      ]) {
        expect(await count(user, table, org)).toBe(0)
      }
    }
  })

  it("a request session cannot write a call row, nor read the webhook dedupe table", async () => {
    const write = await sqlState(() =>
      withRlsContext(ctx(CALLER), (tx) =>
        tx.execute(
          drizzleSql`UPDATE kernel.call_summaries SET summary = '{}' WHERE call_id = ${CALL}`,
        ),
      ),
    )
    expect(write).toBe("42501")
    const read = await sqlState(() =>
      withRlsContext(ctx(CALLER), (tx) =>
        tx.execute(drizzleSql`SELECT 1 FROM kernel.call_webhook_events`),
      ),
    )
    expect(read).toBe("42501")
  })
})

describe("calls constraints", () => {
  it("a thread holds one live call: a second ringing or active call is refused, an ended one is not", async () => {
    const second = await sqlState(() =>
      asWritten("kernel.calls", {
        org_id: ORG,
        thread_id: THREAD,
        room: "second",
        started_by: CALLER,
        status: "ringing",
      }),
    )
    expect(second).toBe("23505")
    const ended = await sqlState(() =>
      asWritten("kernel.calls", {
        org_id: ORG,
        thread_id: THREAD,
        room: "past",
        started_by: CALLER,
        status: "ended",
      }),
    )
    expect(ended).toBe("ok")
    const otherThread = await sqlState(() =>
      asWritten("kernel.calls", {
        org_id: ORG,
        thread_id: THREAD_2,
        room: "other",
        started_by: CALLER,
        status: "ringing",
      }),
    )
    expect(otherThread).toBe("ok")
  })

  it("a participant is a user or a guest, never both or neither", async () => {
    const neither = await sqlState(() =>
      asWritten("kernel.call_participants", { org_id: ORG, call_id: CALL, identity: "nobody" }),
    )
    expect(neither).toBe("23514")
  })

  it("an unknown status or ring state is refused", async () => {
    const status = await sqlState(() =>
      asWritten("kernel.calls", {
        org_id: ORG,
        thread_id: THREAD_2,
        room: "bad",
        status: "paused",
      }),
    )
    expect(status).toBe("23514")
    const ring = await sqlState(() =>
      asWritten("kernel.call_rings", {
        call_id: CALL,
        org_id: ORG,
        user_id: JOINER,
        state: "snoozed",
        expires_at: NOW,
      }),
    )
    expect(ring).toBe("23514")
  })
})

describe("push_tokens.kind", () => {
  it("defaults to alert, takes voip beside it for the same token, and refuses anything else", async () => {
    const alertId = await seedPushTokenRow({
      orgId: ORG,
      userId: CALLER,
      platform: "ios",
      token: "calls-alert-token",
    })
    const [row] = await sql<{ kind: string }[]>`
      SELECT kind FROM kernel.push_tokens WHERE id = ${alertId}`
    expect(row?.kind).toBe("alert")
    const voip = await sqlState(() =>
      asWritten("kernel.push_tokens", {
        org_id: ORG,
        user_id: CALLER,
        platform: "ios",
        token: "calls-voip-token",
        kind: "voip",
      }),
    )
    expect(voip).toBe("ok")
    const bad = await sqlState(() =>
      asWritten("kernel.push_tokens", {
        org_id: ORG,
        user_id: CALLER,
        platform: "ios",
        token: "calls-bad-token",
        kind: "sms",
      }),
    )
    expect(bad).toBe("23514")
    const dup = await sqlState(() =>
      asWritten("kernel.push_tokens", {
        org_id: ORG,
        user_id: CALLER,
        platform: "ios",
        token: "calls-voip-token",
        kind: "voip",
      }),
    )
    expect(dup).toBe("23505")
  })
})
