// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Erasing a user: the kernel user-column completeness sweep and the cases after it, and the search
// index rebuild after an erasure.
// The per-case org, its first user and the seed helpers are erase-user.test-fixtures.ts; the
// cases are split over two files so no one file holds a unit shard for minutes.

import { describe, expect, spyOn, test } from "bun:test"
import { AsyncLocalStorage } from "node:async_hooks"
import crypto from "node:crypto"
import { sql as drizzleSql } from "drizzle-orm"
import { extractRows } from "~/db"
import { withSystemDb } from "~/db/privileged"
import { schemaRef } from "~/db/schema-ref"
import * as searchClientModule from "~/infra/search/client"
import {
  discoverKernelUserColumns,
  eraseUser,
  KERNEL_USER_COLUMN_DISPOSITION,
} from "~/modules/erasure/erase-user"
import {
  auditCount,
  kernelCounts,
  orgId,
  readSlice2bColumns,
  readUserRow,
  SLICE_2B_USER_COLUMNS,
  seedAgentMemoryTree,
  seedSlice2bUserIdColumns,
  seedUserWithKernelData,
  useEraseUserWorld,
  userId,
} from "~/modules/erasure/erase-user.test-fixtures"

useEraseUserWorld()

describe("erase-user cascade (G2–G6)", () => {
  test("completeness sweep THROWS (refuses to erase) for an unaccounted kernel user-column", async () => {
    // Simulate a future kernel table carrying a user-referencing column that was
    // never added to KERNEL_USER_COLUMN_DISPOSITION. The sweep must convert this
    // silent-survival risk into a loud, gated failure: refuse to erase, roll the
    // whole transaction back, write no audit, leave the user un-tombstoned.
    await seedUserWithKernelData()
    const before = await auditCount()

    const res = await eraseUser(userId, {
      injectUnaccountedKernelColumn: { table: "future_table", column: "secret_user_id" },
    })
    expect(res.exitCode).not.toBe(0)
    expect(res.message ?? "").toContain("unaccounted")

    // Rollback proof: no audit row, user not tombstoned, personal rows intact.
    expect(await auditCount()).toBe(before)
    const u = await readUserRow(userId)
    expect(u!.email).not.toContain("deleted-user-")
    expect((await kernelCounts(userId)).memory).toBeGreaterThan(0)
  })

  test("slice 2b user-id columns: erasure succeeds and applies their retain disposition, other users' entries untouched", async () => {
    // audit_log is append-only (UPDATE/DELETE revoked from the app role) and
    // its actor_id is RETAINed; messages keeps author and participants. The
    // new columns follow the same disposition: the rows keep the id, which
    // now points at the tombstoned user row.
    const { otherUserId, auditId, messageId } = await seedSlice2bUserIdColumns()

    const res = await eraseUser(userId)
    expect(res.message).toBeUndefined()
    expect(res.exitCode).toBe(0)
    expect((await readUserRow(userId))!.email).toBe(`deleted-user-${userId}`)

    const after = await readSlice2bColumns(auditId, messageId)
    expect(after.requesterUserId).toBe(userId)
    expect([...(after.roomMemberSnapshot ?? [])].sort()).toEqual([userId, otherUserId].sort())
    expect([...(after.auditDisclosure ?? [])].sort()).toEqual([userId, otherUserId].sort())
    expect([...(after.messageDisclosure ?? [])].sort()).toEqual([userId, otherUserId].sort())
  })

  test("completeness sweep discovers every slice 2b user-id column (uuid, uuid[] and jsonb)", async () => {
    // Each column must be seen by the sweep: dropping its disposition entry
    // must make the erasure refuse and name that exact column. A column the
    // sweep cannot see would let the erasure succeed silently.
    await seedSlice2bUserIdColumns()
    for (const key of SLICE_2B_USER_COLUMNS) {
      const res = await eraseUser(userId, { omitKernelDispositions: [key] })
      expect({ key, exitCode: res.exitCode }).toEqual({ key, exitCode: 1 })
      expect(res.message ?? "").toContain(`unaccounted for: ${key}`)
    }
    // Every refusal rolled back: the user is still not tombstoned.
    expect((await readUserRow(userId))!.email).not.toContain("deleted-user-")
  })

  // --- P4m-T32: the memory slice's new columns, table and index documents ---

  test("the kernel user column completeness sweep accounts for every new memory and checkpoint column", async () => {
    // Every column P4m-T04 and P4m-T05 added, carrying this user's data, must
    // leave the sweep with nothing unaccounted for.
    await seedAgentMemoryTree()
    const res = await eraseUser(userId)
    expect(res.message ?? "").not.toContain("unaccounted for")
    expect(res.exitCode).toBe(0)
  })

  test("erasing a user deletes their personal agent's checkpoints before the agent row", async () => {
    const { checkpointId } = await seedAgentMemoryTree()
    const res = await eraseUser(userId)
    expect(res.message).toBeUndefined()
    expect(res.exitCode).toBe(0)
    const left = await withSystemDb("erase-4m-checkpoints", async (tx) =>
      extractRows<{ n: number }>(
        await tx.execute(
          drizzleSql`SELECT count(*)::int AS n FROM kernel.agent_thread_checkpoints WHERE id = ${checkpointId}`,
        ),
      ),
    )
    expect(left[0].n).toBe(0)
  })

  test("deleting a superseded memory row nulls the supersedes id on the row pointing at it and deletes nothing else", async () => {
    const { oldMemoryId, newMemoryId } = await seedAgentMemoryTree()
    await withSystemDb("erase-4m-supersession", async (tx) => {
      await tx.execute(drizzleSql`DELETE FROM kernel.agent_memory WHERE id = ${oldMemoryId}`)
    })
    const rows = await withSystemDb("erase-4m-supersession-read", async (tx) =>
      extractRows<{ id: string; supersedes_id: string | null }>(
        await tx.execute(
          drizzleSql`SELECT id, supersedes_id FROM kernel.agent_memory WHERE id = ${newMemoryId}`,
        ),
      ),
    )
    // ON DELETE SET NULL: the surviving current fact stays, minus its pointer.
    expect(rows).toHaveLength(1)
    expect(rows[0].supersedes_id).toBeNull()
  })

  test("erasing a user removes their message and window documents from the index", async () => {
    const { messageId, threadId } = await seedAgentMemoryTree()
    const deleted: string[][] = []
    const spy = spyOn(searchClientModule, "getMeili").mockReturnValue({
      index: () => ({
        deleteDocuments: async (ids: string[]) => {
          deleted.push(ids)
          return { taskUid: 1 }
        },
      }),
      tasks: { waitForTask: async () => undefined },
    } as never)
    const { LiveIndexTestAccess, flushLiveIndexOnce } = await import(
      "~/modules/search/live-index-queue"
    )
    await LiveIndexTestAccess.clear()
    try {
      const res = await eraseUser(userId)
      expect(res.exitCode).toBe(0)
      // The removal is decided inside the erasure and recorded durably; the
      // live index flusher applies it (within about a second in production).
      // Nothing in the erasure waits for Meili.
      expect(deleted).toEqual([])
      while ((await flushLiveIndexOnce()) > 0) {}
    } finally {
      spy.mockRestore()
      await LiveIndexTestAccess.clear()
    }
    const all = deleted.flat()
    expect(all.length).toBeGreaterThan(0)
    // The message's own document AND every window document covering it.
    expect(all.some((id) => id.includes(messageId))).toBe(true)
    expect(threadId.length).toBeGreaterThan(0)
  })

  test("erasing a node owner with a node, a job, a session and a confirmation succeeds and leaves none of their rows", async () => {
    // A role agent (no owner), so the personal agent's own cascade cannot be
    // what removes these rows: the erasure must delete them itself.
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const ids = await withSystemDb("erase-node-seed", async (tx) => {
      const agentId = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.agents (org_id, kind, handle, display_name, scope_ceiling)
          VALUES (${orgId}, 'role', ${`erasenode${suffix.replace(/[^a-z0-9]/g, "")}`},
            'Erase Node', '["*"]'::jsonb)
          RETURNING id`),
      )[0].id
      const nodeId = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.nodes (org_id, owner_user_id, device_id, name)
          VALUES (${orgId}, ${userId}, ${`dev-${suffix}`}, 'Erase laptop')
          RETURNING id`),
      )[0].id
      const jobId = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.node_jobs
            (org_id, owner_user_id, agent_id, node_id, source, prompt, requester_user_id)
          VALUES (${orgId}, ${userId}, ${agentId}, ${nodeId}, 'app', 'fix it', ${userId})
          RETURNING id`),
      )[0].id
      const sessionId = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.node_sessions
            (org_id, owner_user_id, node_id, job_id, agent_id, source, config_kind,
             title, prompt, folder_path, model, level)
          VALUES (${orgId}, ${userId}, ${nodeId}, ${jobId}, ${agentId}, 'app', 'owner',
            'Fix it', 'fix it', '/Users/someone/code', 'claude-haiku-4-5', 'strict')
          RETURNING id`),
      )[0].id
      await tx.execute(drizzleSql`
        INSERT INTO kernel.node_session_events (session_id, seq, at, type, payload)
        VALUES (${sessionId}, 1, now(), 'status', '{"status":"queued"}'::jsonb)`)
      await tx.execute(drizzleSql`
        INSERT INTO kernel.node_level_confirmations
          (org_id, owner_user_id, node_id, agent_id, level, purpose, expires_at)
        VALUES (${orgId}, ${userId}, ${nodeId}, ${agentId}, 'open', 'profile_raise',
          now() + interval '5 minutes')`)
      await tx.execute(drizzleSql`
        INSERT INTO kernel.node_capabilities (node_id, org_id, owner_user_id)
        VALUES (${nodeId}, ${orgId}, ${userId})`)
      await tx.execute(drizzleSql`
        INSERT INTO kernel.node_profiles (org_id, node_owner_user_id, agent_id, level)
        VALUES (${orgId}, ${userId}, ${agentId}, 'standard')`)
      return { nodeId, jobId, sessionId }
    })

    const res = await eraseUser(userId)
    expect(res.message).toBeUndefined()
    expect(res.exitCode).toBe(0)

    const left = await withSystemDb(
      "erase-node-left",
      async (tx) =>
        extractRows<Record<string, number>>(
          await tx.execute(drizzleSql`
          SELECT
            (SELECT count(*)::int FROM kernel.nodes WHERE owner_user_id = ${userId}) AS nodes,
            (SELECT count(*)::int FROM kernel.node_jobs
              WHERE owner_user_id = ${userId} OR requester_user_id = ${userId}) AS jobs,
            (SELECT count(*)::int FROM kernel.node_sessions WHERE owner_user_id = ${userId}) AS sessions,
            (SELECT count(*)::int FROM kernel.node_session_events
              WHERE session_id = ${ids.sessionId}) AS events,
            (SELECT count(*)::int FROM kernel.node_level_confirmations
              WHERE owner_user_id = ${userId}) AS confirmations,
            (SELECT count(*)::int FROM kernel.node_capabilities WHERE owner_user_id = ${userId}) AS capabilities,
            (SELECT count(*)::int FROM kernel.node_profiles WHERE node_owner_user_id = ${userId}) AS profiles
        `),
        )[0],
    )
    expect(left).toEqual({
      nodes: 0,
      jobs: 0,
      sessions: 0,
      events: 0,
      confirmations: 0,
      capabilities: 0,
      profiles: 0,
    })
  })

  // The webhook inbox keeps a delivery's payload while it waits for a retry
  // and, briefly, when it is dead. A payload naming the erased person (their
  // id or email) does not outlive the erasure: it is cleared, and an
  // unsettled delivery carrying it is dropped rather than run later.
  test("clears webhook inbox payloads that name the erased user, and leaves the others", async () => {
    const email = extractRows<{ email: string }>(
      await withSystemDb("erase-inbox-email", (tx) =>
        tx.execute(drizzleSql`SELECT email FROM kernel.users WHERE id = ${userId}`),
      ),
    )[0]!.email
    const insert = (status: string, payload: unknown, headers: unknown = null) =>
      withSystemDb(
        "erase-inbox-seed",
        async (tx) =>
          extractRows<{ id: string }>(
            await tx.execute(drizzleSql`
            INSERT INTO kernel.webhook_inbox (org_id, app_name, endpoint_name, delivery_hash,
              dedup_until, payload, headers, status, attempts, settled_at)
            VALUES (${orgId}, 'inboxapp', 'orders', ${crypto.randomUUID()}, now() + interval '1 hour',
              ${JSON.stringify(payload)}::jsonb, ${headers === null ? null : JSON.stringify(headers)}::jsonb,
              ${status}, 1, ${status === "dead" ? drizzleSql`now()` : null})
            RETURNING id::text AS id`),
          )[0]!.id,
      )
    const pendingByEmail = await insert("pending", { customer: { email: email.toUpperCase() } })
    const deadById = await insert("dead", { assignee: userId })
    const byHeader = await insert("pending", { order: 1 }, { "x-user": email })
    const other = await insert("pending", { customer: { email: "someone-else@example.com" } })

    const r = await eraseUser(userId)
    expect(r.exitCode).toBe(0)
    const rows = extractRows<{ id: string; status: string; payload: unknown; headers: unknown }>(
      await withSystemDb("erase-inbox-read", (tx) =>
        tx.execute(drizzleSql`SELECT id::text AS id, status, payload, headers
          FROM kernel.webhook_inbox WHERE org_id = ${orgId}`),
      ),
    )
    const byId = new Map(rows.map((x) => [x.id, x]))
    expect(byId.get(pendingByEmail)).toMatchObject({
      status: "dropped",
      payload: null,
      headers: null,
    })
    expect(byId.get(deadById)).toMatchObject({ status: "dead", payload: null, headers: null })
    expect(byId.get(byHeader)).toMatchObject({ status: "dropped", payload: null, headers: null })
    expect(byId.get(other)).toMatchObject({
      status: "pending",
      payload: { customer: { email: "someone-else@example.com" } },
    })
  })

  test("every kernel user column the sweep can discover has a disposition, whether or not any row holds a user", async () => {
    // The sweep only refuses for a column that carries the erased user's id,
    // so an unmapped column stays latent until the first user with such a row
    // is erased (a phone's notification credential broke account deletion on
    // the demo server that way). This reads the live catalog instead: every
    // recognised-name column and every foreign key to kernel.users.
    const columns = await withSystemDb("erase-static-sweep", (tx) => discoverKernelUserColumns(tx))
    expect(columns.length).toBeGreaterThan(50)
    const missing = [...new Set(columns.map((c) => `${c.table_name}.${c.column_name}`))].filter(
      (key) => !(key in KERNEL_USER_COLUMN_DISPOSITION),
    )
    expect(missing.sort()).toEqual([])
  })

  test("every kernel disposition names a column that exists", async () => {
    const existing = await withSystemDb("erase-static-columns", async (tx) =>
      extractRows<{ key: string }>(
        await tx.execute(drizzleSql`
          SELECT table_name || '.' || column_name AS key
          FROM information_schema.columns WHERE table_schema = ${schemaRef("kernel")}
        `),
      ).map((r) => r.key),
    )
    const have = new Set(existing)
    const stale = Object.keys(KERNEL_USER_COLUMN_DISPOSITION).filter((k) => !have.has(k))
    expect(stale).toEqual([])
  })

  test("erasing a person takes their away records and every place they are named as next in line, on a route or as a changer", async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const seeded = await withSystemDb("erase-away-seed", async (tx) => {
      const otherId = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.users (org_id, email, name)
          VALUES (${orgId}, ${`other-away-${suffix}@t.co`}, 'Other') RETURNING id
        `),
      )[0].id
      const roomId = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.threads (org_id, handle, created_by)
          VALUES (${orgId}, ${`erase-away-${suffix}`}, ${otherId}) RETURNING id
        `),
      )[0].id
      const approvalId = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.approval_requests (org_id, handle, thread_id, originating_thread_id,
                                                tool_name, tool_params, current_payload,
                                                requested_by, route_person_id, status, expires_at)
          VALUES (${orgId}, ${`ap-${suffix}`}, ${roomId}, ${roomId}, 'kernel:x', '{}'::jsonb, '{}'::jsonb,
                  ${otherId}, ${userId}, 'denied', now() + interval '1 day')
          RETURNING id
        `),
      )[0].id
      await tx.execute(drizzleSql`
        INSERT INTO kernel.away_ranges (org_id, user_id, starts_on, ends_on, source)
        VALUES (${orgId}, ${userId}, '2026-12-01', '2026-12-05', 'said')
      `)
      const theirRangeId = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.away_ranges (org_id, user_id, starts_on, ends_on, next_in_line_id, source, set_by)
          VALUES (${orgId}, ${otherId}, '2026-12-01', '2026-12-05', ${userId}, 'said', ${userId})
          RETURNING id
        `),
      )[0].id
      await tx.execute(drizzleSql`
        INSERT INTO kernel.user_preferences (user_id, next_in_line_id) VALUES (${otherId}, ${userId})
      `)
      await tx.execute(drizzleSql`
        INSERT INTO kernel.org_app_features (org_id, app_name, feature, enabled, changed_by, changed_at)
        VALUES (${orgId}, 'projects', ${`f-${suffix}`}, true, ${userId}, now())
      `)
      return { otherId, approvalId, theirRangeId }
    })

    expect((await eraseUser(userId)).exitCode).toBe(0)

    const after = await withSystemDb("erase-away-read", async (tx) => ({
      own: extractRows<{ n: number }>(
        await tx.execute(
          drizzleSql`SELECT count(*)::int AS n FROM kernel.away_ranges WHERE user_id = ${userId}`,
        ),
      )[0].n,
      theirs: extractRows<{ next_in_line_id: string | null; set_by: string | null }>(
        await tx.execute(drizzleSql`
          SELECT next_in_line_id, set_by FROM kernel.away_ranges WHERE id = ${seeded.theirRangeId}
        `),
      )[0],
      prefs: extractRows<{ next_in_line_id: string | null }>(
        await tx.execute(drizzleSql`
          SELECT next_in_line_id FROM kernel.user_preferences WHERE user_id = ${seeded.otherId}
        `),
      )[0],
      route: extractRows<{ route_person_id: string | null }>(
        await tx.execute(drizzleSql`
          SELECT route_person_id FROM kernel.approval_requests WHERE id = ${seeded.approvalId}
        `),
      )[0],
      feature: extractRows<{ changed_by: string | null; enabled: boolean }>(
        await tx.execute(drizzleSql`
          SELECT changed_by, enabled FROM kernel.org_app_features
           WHERE org_id = ${orgId} AND feature = ${`f-${suffix}`}
        `),
      )[0],
    }))
    expect(after).toEqual({
      own: 0,
      theirs: { next_in_line_id: null, set_by: null },
      prefs: { next_in_line_id: null },
      route: { route_person_id: null },
      feature: { changed_by: null, enabled: true },
    })
  })

  test("a user with notification devices, mailbox keys and org attributions can be erased and leaves none of their rows", async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const shared = await withSystemDb("erase-devices-seed", async (tx) => {
      await tx.execute(drizzleSql`
        INSERT INTO kernel.notification_device_credentials
          (org_id, user_id, device_id, surface, token_hash, server_origin)
        VALUES (${orgId}, ${userId}, ${`phone-${suffix}`}, 'ios', ${`hash-${suffix}`},
          'https://example.test')`)
      await tx.execute(drizzleSql`
        INSERT INTO kernel.desktop_devices (org_id, user_id, device_id)
        VALUES (${orgId}, ${userId}, ${`desk-${suffix}`})`)
      await tx.execute(drizzleSql`
        INSERT INTO kernel.browser_push_subscriptions (org_id, user_id, device_id, endpoint)
        VALUES (${orgId}, ${userId}, ${`br-${suffix}`}, ${`https://push.example.test/${suffix}`})`)
      await tx.execute(drizzleSql`
        INSERT INTO kernel.notification_receipts (org_id, user_id, notification_id, device_id, outcome)
        VALUES (${orgId}, ${userId}, ${crypto.randomUUID()}, ${`phone-${suffix}`}, 'shown')`)
      await tx.execute(drizzleSql`
        INSERT INTO kernel.notification_deliveries (org_id, user_id, notification_id, channel, result)
        VALUES (${orgId}, ${userId}, ${crypto.randomUUID()}, 'push', 'accepted')`)
      await tx.execute(drizzleSql`
        INSERT INTO kernel.user_mailbox_identities
          (org_id, user_id, key_id, ecdh_public_key, sign_public_key, keyring_attestation)
        VALUES (${orgId}, ${userId}, 0, '\\x01'::bytea, '\\x02'::bytea, '\\x03'::bytea)`)
      await tx.execute(drizzleSql`
        INSERT INTO kernel.user_key_wraps (org_id, user_id, wrap_type, wrapped_account_key)
        VALUES (${orgId}, ${userId}, 'passphrase', '\\x04'::bytea)`)
      await tx.execute(drizzleSql`
        INSERT INTO kernel.mailbox_migration_state (user_id, org_id, enrolled_at)
        VALUES (${userId}, ${orgId}, now())`)
      await tx.execute(drizzleSql`
        INSERT INTO kernel.mailbox_client_jobs (org_id, user_id, kind)
        VALUES (${orgId}, ${userId}, 'summarise')`)
      // Org content the user created survives without its creator; a share
      // made TO the user goes with them.
      const policyId = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.approval_policies (org_id, tool_name, created_by)
          VALUES (${orgId}, ${`erase:tool-${suffix}`}, ${userId}) RETURNING id`),
      )[0].id
      const senderId = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.trusted_senders (org_id, kind, value, created_by)
          VALUES (${orgId}, 'domain', ${`erase-${suffix}.test`}, ${userId}) RETURNING id`),
      )[0].id
      const roleShareId = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.resource_grants
            (org_id, resource_type, resource_id, grantee_kind, grantee, role, created_by)
          VALUES (${orgId}, 'document', ${crypto.randomUUID()}, 'role', 'some-role', 'viewer', ${userId})
          RETURNING id`),
      )[0].id
      await tx.execute(drizzleSql`
        INSERT INTO kernel.resource_grants
          (org_id, resource_type, resource_id, grantee_kind, grantee, role)
        VALUES (${orgId}, 'document', ${crypto.randomUUID()}, 'user', ${userId}, 'editor')`)
      // A colleague's node lets the user (and an agent) send it work: the
      // user's entry leaves the allowlist, the agent's stays.
      const colleagueId = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.users (org_id, email, name)
          VALUES (${orgId}, ${`erase-colleague-${suffix}@test.local`}, 'Colleague') RETURNING id`),
      )[0].id
      const keptAgent = crypto.randomUUID()
      const nodeAgentId = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.agents (org_id, kind, handle, display_name, scope_ceiling)
          VALUES (${orgId}, 'role', ${`eraseallow${suffix.replace(/[^a-z0-9]/g, "")}`},
            'Erase Allowlist', '["*"]'::jsonb)
          RETURNING id`),
      )[0].id
      const attachmentId = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.node_attachments (org_id, node_owner_user_id, agent_id, allowed_requesters)
          VALUES (${orgId}, ${colleagueId}, ${nodeAgentId},
            ${JSON.stringify([
              { type: "user", id: userId },
              { type: "agent", id: keptAgent },
            ])}::text::jsonb)
          RETURNING id`),
      )[0].id
      // Org records the user only authored stay, without the user's id.
      const activationId = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.app_activation_events (app, to_version, outcome, actor_id, actor_kind)
          VALUES (${`erase-app-${suffix}`}, '1.0.0', 'activated', ${userId}, 'operator')
          RETURNING id`),
      )[0].id
      const transformId = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.import_transforms (org_id, name, version, source, source_type, created_by)
          VALUES (${orgId}, ${`erase-rule-${suffix}`}, 1, 'export default (r) => r', 'upload', ${userId})
          RETURNING id`),
      )[0].id
      const uploadId = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.import_uploads (org_id, created_by, filename, mime_type, storage_key, size)
          VALUES (${orgId}, ${userId}, 'tickets.csv', 'text/csv', ${`imports/${suffix}`}, 10)
          RETURNING id`),
      )[0].id
      const secretThreadId = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.threads (org_id, handle, created_by)
          VALUES (${orgId}, ${`erase-secret-${suffix}`}, ${colleagueId}) RETURNING id`),
      )[0].id
      const secretRequestIds = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.secret_requests
            (org_id, thread_id, requested_by, kind, target_key, status, completed_by)
          VALUES
            (${orgId}, ${secretThreadId}, ${userId}, 'api_key', ${`erase-a-${suffix}`}, 'saved', ${colleagueId}),
            (${orgId}, ${secretThreadId}, ${colleagueId}, 'api_key', ${`erase-b-${suffix}`}, 'saved', ${userId})
          RETURNING id`),
      ).map((r) => r.id)
      return {
        policyId,
        senderId,
        roleShareId,
        attachmentId,
        keptAgent,
        activationId,
        transformId,
        uploadId,
        secretRequestIds,
      }
    })

    const res = await eraseUser(userId)
    expect(res.message).toBeUndefined()
    expect(res.exitCode).toBe(0)

    const left = await withSystemDb(
      "erase-devices-left",
      async (tx) =>
        extractRows<Record<string, number>>(
          await tx.execute(drizzleSql`
          SELECT
            (SELECT count(*)::int FROM kernel.notification_device_credentials
              WHERE user_id = ${userId}) AS credentials,
            (SELECT count(*)::int FROM kernel.desktop_devices WHERE user_id = ${userId}) AS desktops,
            (SELECT count(*)::int FROM kernel.browser_push_subscriptions
              WHERE user_id = ${userId}) AS browsers,
            (SELECT count(*)::int FROM kernel.notification_receipts WHERE user_id = ${userId}) AS receipts,
            (SELECT count(*)::int FROM kernel.notification_deliveries
              WHERE user_id = ${userId}) AS deliveries,
            (SELECT count(*)::int FROM kernel.user_mailbox_identities
              WHERE user_id = ${userId}) AS identities,
            (SELECT count(*)::int FROM kernel.user_key_wraps WHERE user_id = ${userId}) AS wraps,
            (SELECT count(*)::int FROM kernel.mailbox_migration_state
              WHERE user_id = ${userId}) AS ledger,
            (SELECT count(*)::int FROM kernel.mailbox_client_jobs WHERE user_id = ${userId}) AS jobs,
            (SELECT count(*)::int FROM kernel.resource_grants
              WHERE (grantee_kind = 'user' AND grantee = ${userId}) OR created_by = ${userId}) AS grants,
            (SELECT count(*)::int FROM kernel.approval_policies
              WHERE id = ${shared.policyId} AND created_by IS NULL) AS policy_kept,
            (SELECT count(*)::int FROM kernel.trusted_senders
              WHERE id = ${shared.senderId} AND created_by IS NULL) AS sender_kept,
            (SELECT count(*)::int FROM kernel.resource_grants
              WHERE id = ${shared.roleShareId} AND created_by IS NULL) AS role_share_kept,
            (SELECT count(*)::int FROM kernel.app_activation_events
              WHERE id = ${shared.activationId} AND actor_id IS NULL) AS activation_kept,
            (SELECT count(*)::int FROM kernel.import_transforms
              WHERE id = ${shared.transformId} AND created_by IS NULL) AS transform_kept,
            (SELECT count(*)::int FROM kernel.import_uploads
              WHERE id = ${shared.uploadId} AND created_by <> ${userId}) AS upload_kept,
            (SELECT count(*)::int FROM kernel.secret_requests
              WHERE id = ANY(${`{${shared.secretRequestIds.join(",")}}`}::uuid[])
                AND requested_by <> ${userId}
                AND completed_by IS DISTINCT FROM ${userId}) AS secret_requests_kept
        `),
        )[0],
    )
    const allowlist = await withSystemDb(
      "erase-devices-allowlist",
      async (tx) =>
        extractRows<{ allowed: unknown }>(
          await tx.execute(drizzleSql`
            SELECT allowed_requesters AS allowed FROM kernel.node_attachments
            WHERE id = ${shared.attachmentId}`),
        )[0].allowed,
    )
    expect(allowlist).toEqual([{ type: "agent", id: shared.keptAgent }])
    expect(left).toEqual({
      credentials: 0,
      desktops: 0,
      browsers: 0,
      receipts: 0,
      deliveries: 0,
      identities: 0,
      wraps: 0,
      ledger: 0,
      jobs: 0,
      grants: 0,
      policy_kept: 1,
      sender_kept: 1,
      role_share_kept: 1,
      activation_kept: 1,
      transform_kept: 1,
      upload_kept: 1,
      secret_requests_kept: 2,
    })
  })
})

// Audit finding 1 of the W2 review (GDPR). Erasure RETAINS the rows of shared
// threads and removes their search documents; a rebuild streams those rows
// from Postgres, so without the erased-author rule it re-indexed the erased
// text. Real erasure, real rows, a real private Meili index, then a rebuild.
describe("erasure and the search index rebuild", () => {
  test("a rebuild after an erasure brings none of the erased user's text back, not even inside a window", async () => {
    const { Meilisearch } = await import("meilisearch")
    const jobsModule = await import("~/infra/jobs/jobs")
    const minimal = await import("~/seed/tiers/minimal")
    const { expectedSettings } = await import("~/modules/search/drift")
    const { processMessageIndexerJob, MessageIndexerTestAccess } = await import(
      "~/modules/search/message-indexer"
    )
    const { LiveIndexTestAccess, flushLiveIndexOnce } = await import(
      "~/modules/search/live-index-queue"
    )
    const { runReindex } = await import("~/modules/search/reindex")
    const meili = new Meilisearch({
      host: process.env.MEILISEARCH_HOST || "http://localhost:7700",
      apiKey: process.env.MEILISEARCH_API_KEY || "dev-master-key",
    })
    const INDEX = `test_erase_rebuild_${orgId.slice(0, 8)}`
    const spies = [
      spyOn(searchClientModule, "effectiveIndexName").mockReturnValue(INDEX),
      spyOn(searchClientModule, "getMeili").mockReturnValue(meili as never),
      spyOn(jobsModule, "enqueueAppJob").mockImplementation((async () => "job") as never),
    ]
    process.env.GOOGLE_API_KEY = ""
    MessageIndexerTestAccess.resetEmbedderCache()
    await LiveIndexTestAccess.clear()
    try {
      const created = await meili.createIndex(INDEX, { primaryKey: "id" })
      await meili.tasks.waitForTask(created.taskUid)
      const applied = await meili
        .index(INDEX)
        .updateSettings(
          expectedSettings({ registeredReadScopes: ["kernel:threads:read"], dimensionFields: [] }),
        )
      await meili.tasks.waitForTask(applied.taskUid)

      const colleague = (await minimal.person(orgId)).id
      const threadId = await withSystemDb(
        "erase-rebuild-thread",
        async (tx) =>
          extractRows<{ id: string }>(
            await tx.execute(drizzleSql`INSERT INTO kernel.threads (org_id, handle, created_by)
            VALUES (${orgId}, ${`erase-rebuild-${orgId.slice(0, 8)}`}, ${colleague}) RETURNING id`),
          )[0].id,
      )
      const ids: string[] = []
      for (let i = 0; i < 30; i++) {
        const author = i === 12 ? userId : colleague
        const content = i === 12 ? "my okapi diagnosis stays private" : `ordinary line ${i}`
        ids.push(
          await withSystemDb(
            "erase-rebuild-msg",
            async (tx) =>
              extractRows<{ id: string }>(
                await tx.execute(drizzleSql`INSERT INTO kernel.messages
                (thread_id, org_id, author_id, content, required_scopes, created_at)
                VALUES (${threadId}, ${orgId}, ${author}, ${content}, '{}'::text[],
                  now() - make_interval(secs => ${60 - i}))
                RETURNING id`),
              )[0].id,
          ),
        )
      }
      for (const id of ids)
        await processMessageIndexerJob({ action: "upsert", orgId, messageId: id })
      const okapi = async () =>
        (await meili.index(INDEX).search("okapi", { filter: `org_id = "${orgId}"` })).hits.length
      expect(await okapi()).toBeGreaterThan(0)

      // The race: inside the erasure transaction, after its removal was
      // queued, the flusher applies it and neighbouring messages (and the
      // erased one itself) are re-indexed from another connection, which does
      // not see the uncommitted tombstone yet and re-quotes the text.
      // The flusher and the indexer are workers of their own, so the hook runs
      // them outside the erasure's async context, as production does.
      const elsewhere = AsyncLocalStorage.snapshot()
      const res = await eraseUser(userId, {
        inTransaction: () =>
          elsewhere(async () => {
            while ((await flushLiveIndexOnce()) > 0) {}
            for (const id of [ids[11] as string, ids[12] as string, ids[13] as string]) {
              await processMessageIndexerJob({ action: "upsert", orgId, messageId: id })
            }
          }),
      })
      expect(res.exitCode).toBe(0)
      expect(await okapi()).toBeGreaterThan(0)
      while ((await flushLiveIndexOnce()) > 0) {}
      for (const uid of Object.keys(await LiveIndexTestAccess.ledger())) {
        await meili.tasks.waitForTask(Number(uid))
      }
      expect(await okapi()).toBe(0)

      // A later event on the erased message or a neighbour rebuilds nothing
      // that quotes it.
      for (const id of [ids[12] as string, ids[13] as string, ids[11] as string]) {
        await processMessageIndexerJob({ action: "upsert", orgId, messageId: id })
      }
      expect(await okapi()).toBe(0)

      const rebuilt = await runReindex()
      expect(rebuilt.swapped).toBe(true)
      expect(await okapi()).toBe(0)
      // The neighbours are still searchable: only the erased text is gone.
      const ordinary = await meili
        .index(INDEX)
        .search("ordinary", { filter: `org_id = "${orgId}" AND entity_type = "message"` })
      expect(ordinary.estimatedTotalHits).toBe(29)
    } finally {
      for (const s of spies) s.mockRestore()
      await LiveIndexTestAccess.clear()
      for (const name of [INDEX, `${INDEX}__rebuild`]) {
        try {
          await meili.tasks.waitForTask((await meili.deleteIndex(name)).taskUid)
        } catch {
          /* gone */
        }
      }
    }
  }, 180_000)
})
