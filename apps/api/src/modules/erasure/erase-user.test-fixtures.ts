// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Shared by erase-user.test.ts and erase-user-cascade.test.ts: a fresh org and its first user for
// each case, and the helpers that seed what an erasure must delete, anonymize or keep.

import { afterAll, beforeAll, beforeEach } from "bun:test"
import crypto from "node:crypto"
import { sql as drizzleSql, type SQL } from "drizzle-orm"
import { extractRows } from "~/db"
import { withSystemDb } from "~/db/privileged"
import { ensureAppsForOrg } from "~/modules/apps/init"
import { IndexWriterTestAccess } from "~/modules/search/index-writer"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

export let orgId: string
export let userId: string

export async function seedUserWithAppData(): Promise<{ userId: string; orgId: string }> {
  const ticketId = crypto.randomUUID()
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  await withSystemDb("erase-seed", async (tx) => {
    await tx.execute(drizzleSql`
      INSERT INTO app_tickets.tickets (
        id, org_id, handle, subject, status, priority, channel, team, sensitivity,
        reply_token, sla_target_seconds, sla_deadline, sla_active_started_at,
        sla_elapsed_seconds, message_count, created_at, updated_at
      ) VALUES (
        ${ticketId}, ${orgId}, ${`tk-${suffix}`}, 'Subj', 'open', 'normal', 'manual',
        'support-eu', 'internal', ${`TK${suffix.replace(/[^A-Za-z0-9]/g, "").slice(0, 14)}`},
        3600, now() + interval '1 hour', now(), 0, 0, now(), now()
      )`)
    // NOT NULL anonymize column: app_tickets.api_keys.created_by is declared
    // userRef + onErase:"anonymize" and is NOT NULL — the exact path C1
    // proved the no-op cascade left un-erased. Post-erase the userId must be
    // gone from this column (re-pointed to the per-org sentinel user).
    await tx.execute(drizzleSql`
      INSERT INTO app_tickets.api_keys (
        id, org_id, key_hash, key_prefix, label, created_by, created_at, updated_at
      ) VALUES (
        ${crypto.randomUUID()}, ${orgId}, ${`kh-${suffix}`}, ${`kp-${suffix.slice(0, 6)}`},
        'erase-test-key', ${userId}, now(), now()
      )`)
    // anonymize-strategy: createdBy attribution on a shared ticket message
    await tx.execute(drizzleSql`
      INSERT INTO app_tickets.messages (
        id, org_id, ticket_id, kind, sent_at, created_by, created_at
      ) VALUES (
        ${crypto.randomUUID()}, ${orgId}, ${ticketId}, 'note', now(), ${userId}, now()
      )`)
    // delete-strategy: a read marker that IS the user's activity
    await tx.execute(drizzleSql`
      INSERT INTO app_tickets.ticket_reads (
        org_id, ticket_id, user_id, read_at
      ) VALUES (
        ${orgId}, ${ticketId}, ${userId}, now()
      )`)
  })
  return { userId, orgId }
}

export async function seedBareUser(): Promise<{ userId: string; orgId: string }> {
  return { userId, orgId }
}

/**
 * Seed the kernel-schema personal + shared data the erasure-001 fix must handle:
 * personal rows (agent_memory, user_preferences, routines, attention subs)
 * that must be DELETED, and shared/org content (skills, saved_views) whose author
 * link must be ANONYMIZED to NULL. The bootstrap admin already carries a
 * user_roles assignment, which must be DELETED too.
 */
export async function seedUserWithKernelData(): Promise<void> {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  await withSystemDb("erase-kernel-seed", async (tx) => {
    await tx.execute(drizzleSql`
      INSERT INTO kernel.agent_memory (org_id, user_id, type, name, description, content, required_scopes)
      VALUES (${orgId}, ${userId}, 'user', ${`mem-${suffix}`}, 'profile', 'likes terse replies', '{}'::text[])
    `)
    await tx.execute(drizzleSql`
      INSERT INTO kernel.user_preferences (user_id) VALUES (${userId})
    `)
    await tx.execute(drizzleSql`
      INSERT INTO kernel.attention_subscriptions (user_id, source, kinds)
      VALUES (${userId}, 'shopify', ARRAY['mention']::text[])
    `)
    // Personal routine (owner_user_id) — DELETE. Holds a personal prompt.
    await tx.execute(drizzleSql`
      INSERT INTO kernel.routines (
        org_id, owner_user_id, name, description, kind, cron, timezone,
        prompt, scopes, created_by_user_id, created_by_actor_type
      ) VALUES (
        ${orgId}, ${userId}, ${`rt-${suffix}`}, 'desc', 'recurring', '0 9 * * *', 'UTC',
        'my private prompt', ARRAY[]::text[], ${userId}, 'user'
      )
    `)
    // Shared skill authored by the user (author_user_id + created_by_user_id) —
    // ANONYMIZE to NULL; the skill body survives as org content.
    await tx.execute(drizzleSql`
      INSERT INTO kernel.skills (
        org_id, author_user_id, name, description, body,
        created_by_user_id, created_by_actor_type
      ) VALUES (
        ${orgId}, ${userId}, ${`sk-${suffix}`}, 'shared skill', 'do the thing',
        ${userId}, 'user'
      )
    `)
    // Saved view owned by the user — ANONYMIZE owner to NULL.
    await tx.execute(drizzleSql`
      INSERT INTO kernel.saved_views (org_id, app, view_id, name, payload, owner_user_id)
      VALUES (${orgId}, 'tickets', 'inbox', ${`view-${suffix}`}, '{}'::jsonb, ${userId})
    `)
  })
}

/**
 * The memory slice's own rows for the erased user: a personal agent with a
 * memory tree, a supersession chain, a checkpoint of a thread, and a message of
 * theirs that reached the search index.
 */
export async function seedAgentMemoryTree(): Promise<{
  agentId: string
  threadId: string
  messageId: string
  checkpointId: string
  oldMemoryId: string
  newMemoryId: string
}> {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return withSystemDb("erase-4m-seed", async (tx) => {
    const agentId = extractRows<{ id: string }>(
      await tx.execute(drizzleSql`
        INSERT INTO kernel.agents (org_id, kind, handle, display_name, owner_user_id, scope_ceiling)
        VALUES (${orgId}, 'personal', ${`erase4m${suffix.replace(/[^a-z0-9]/g, "")}`},
          'Erase Mem', ${userId}, '["*"]'::jsonb)
        RETURNING id`),
    )[0].id
    const threadId = extractRows<{ id: string }>(
      await tx.execute(drizzleSql`
        INSERT INTO kernel.threads (org_id, handle, created_by)
        VALUES (${orgId}, ${`erase4m-${suffix}`}, ${userId}) RETURNING id`),
    )[0].id
    await tx.execute(drizzleSql`
      INSERT INTO kernel.thread_participants (thread_id, user_id, org_id)
      VALUES (${threadId}, ${userId}, ${orgId})`)
    const messageId = extractRows<{ id: string }>(
      await tx.execute(drizzleSql`
        INSERT INTO kernel.messages (thread_id, org_id, author_id, content, required_scopes)
        VALUES (${threadId}, ${orgId}, ${userId}, 'indexed by the erased user', '{}'::text[])
        RETURNING id`),
    )[0].id
    const checkpointId = extractRows<{ id: string }>(
      await tx.execute(drizzleSql`
        INSERT INTO kernel.agent_thread_checkpoints
          (org_id, agent_id, thread_id, upto_message_id, summary, required_scopes, token_estimate, version)
        VALUES (${orgId}, ${agentId}, ${threadId}, ${messageId}, 'A summary.', '{}'::text[], 4, 1)
        RETURNING id`),
    )[0].id
    const oldMemoryId = extractRows<{ id: string }>(
      await tx.execute(drizzleSql`
        INSERT INTO kernel.agent_memory
          (org_id, user_id, owner_agent_id, type, name, description, content, path,
           required_scopes, source_kind, source_thread_id, source_message_id,
           superseded_at, last_confirmed_at, last_recalled_at, recall_count,
           episode_from_message_id, episode_to_message_id)
        VALUES (${orgId}, ${userId}, ${agentId}, 'user', ${`old-${suffix}`}, 'the old fact',
          'It was 40.', ${`user/old-${suffix}.md`}, '{}'::text[], 'consolidation',
          ${threadId}, ${messageId}, now(), now(), now(), 2, ${messageId}, ${messageId})
        RETURNING id`),
    )[0].id
    const newMemoryId = extractRows<{ id: string }>(
      await tx.execute(drizzleSql`
        INSERT INTO kernel.agent_memory
          (org_id, user_id, owner_agent_id, type, name, description, content, path,
           required_scopes, source_kind, supersedes_id, last_confirmed_at)
        VALUES (${orgId}, ${userId}, ${agentId}, 'user', ${`new-${suffix}`}, 'the new fact',
          'It is 65.', ${`user/new-${suffix}.md`}, '{}'::text[], 'consolidation',
          ${oldMemoryId}, now())
        RETURNING id`),
    )[0].id
    return { agentId, threadId, messageId, checkpointId, oldMemoryId, newMemoryId }
  })
}

/**
 * Seed the erased user into every user-id column slice 2b added, next to a
 * second, surviving user: kernel.audit_log.requester_user_id,
 * room_member_snapshot and disclosure_list on an agent-turn row, and
 * kernel.messages.disclosure_list on a scoped message in a shared thread.
 */
export async function seedSlice2bUserIdColumns(): Promise<{
  otherUserId: string
  auditId: string
  messageId: string
}> {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return withSystemDb("erase-2b-seed", async (tx) => {
    const otherUserId = extractRows<{ id: string }>(
      await tx.execute(drizzleSql`
        INSERT INTO kernel.users (org_id, email, name)
        VALUES (${orgId}, ${`other-2b-${suffix}@t.co`}, 'Other')
        RETURNING id
      `),
    )[0].id
    const threadId = extractRows<{ id: string }>(
      await tx.execute(drizzleSql`
        INSERT INTO kernel.threads (org_id, handle, created_by)
        VALUES (${orgId}, ${`erase-2b-${suffix}`}, ${otherUserId})
        RETURNING id
      `),
    )[0].id
    for (const uid of [userId, otherUserId]) {
      await tx.execute(drizzleSql`
        INSERT INTO kernel.thread_participants (thread_id, user_id, org_id)
        VALUES (${threadId}, ${uid}, ${orgId})
      `)
    }
    const messageId = extractRows<{ id: string }>(
      await tx.execute(drizzleSql`
        INSERT INTO kernel.messages (
          thread_id, org_id, author_id, content, required_scopes, disclosure_list
        ) VALUES (
          ${threadId}, ${orgId}, ${otherUserId}, 'disclosed', ARRAY['erase:2b']::text[],
          ARRAY[${userId}, ${otherUserId}]::uuid[]
        )
        RETURNING id
      `),
    )[0].id
    const auditId = extractRows<{ id: string }>(
      await tx.execute(drizzleSql`
        INSERT INTO kernel.audit_log (
          org_id, actor_type, action, requester_user_id, room_member_snapshot, disclosure_list
        ) VALUES (
          ${orgId}, 'agent', 'share_anyway', ${userId},
          ${JSON.stringify([userId, otherUserId])}::text::jsonb,
          ARRAY[${userId}, ${otherUserId}]::uuid[]
        )
        RETURNING id
      `),
    )[0].id
    return { otherUserId, auditId, messageId }
  })
}

export function readSlice2bColumns(
  auditId: string,
  messageId: string,
): Promise<{
  requesterUserId: string | null
  roomMemberSnapshot: string[] | null
  auditDisclosure: string[] | null
  messageDisclosure: string[] | null
}> {
  return withSystemDb("erase-2b-read", async (tx) => {
    const audit = extractRows<{
      requesterUserId: string | null
      roomMemberSnapshot: string[] | null
      auditDisclosure: string[] | null
    }>(
      await tx.execute(drizzleSql`
        SELECT requester_user_id AS "requesterUserId",
               room_member_snapshot AS "roomMemberSnapshot",
               disclosure_list::text[] AS "auditDisclosure"
        FROM kernel.audit_log WHERE id = ${auditId}
      `),
    )[0]
    const message = extractRows<{ messageDisclosure: string[] | null }>(
      await tx.execute(drizzleSql`
        SELECT disclosure_list::text[] AS "messageDisclosure"
        FROM kernel.messages WHERE id = ${messageId}
      `),
    )[0]
    return { ...audit, messageDisclosure: message.messageDisclosure }
  })
}

export const SLICE_2B_USER_COLUMNS = [
  "audit_log.requester_user_id",
  "audit_log.room_member_snapshot",
  "audit_log.disclosure_list",
  "messages.disclosure_list",
] as const

export function kernelCounts(uid: string): Promise<{
  memory: number
  prefs: number
  routines: number
  attnSubs: number
  userRoles: number
  skillsAuthored: number
  savedViewsOwned: number
}> {
  return withSystemDb("erase-kernel-counts", async (tx) => {
    const one = async (q: SQL) => extractRows<{ n: number }>(await tx.execute(q))[0].n
    return {
      memory: await one(
        drizzleSql`SELECT count(*)::int AS n FROM kernel.agent_memory WHERE user_id = ${uid}`,
      ),
      prefs: await one(
        drizzleSql`SELECT count(*)::int AS n FROM kernel.user_preferences WHERE user_id = ${uid}`,
      ),
      routines: await one(
        drizzleSql`SELECT count(*)::int AS n FROM kernel.routines WHERE owner_user_id = ${uid} OR created_by_user_id = ${uid}`,
      ),
      attnSubs: await one(
        drizzleSql`SELECT count(*)::int AS n FROM kernel.attention_subscriptions WHERE user_id = ${uid}`,
      ),
      userRoles: await one(
        drizzleSql`SELECT count(*)::int AS n FROM kernel.user_roles WHERE user_id = ${uid}`,
      ),
      skillsAuthored: await one(
        drizzleSql`SELECT count(*)::int AS n FROM kernel.skills WHERE author_user_id = ${uid} OR created_by_user_id = ${uid}`,
      ),
      savedViewsOwned: await one(
        drizzleSql`SELECT count(*)::int AS n FROM kernel.saved_views WHERE owner_user_id = ${uid}`,
      ),
    }
  })
}

export function countUserPiiAcrossAppSchemas(uid: string): Promise<number> {
  return withSystemDb("erase-count-pii", async (tx) => {
    const reads = extractRows<{ n: number }>(
      await tx.execute(
        drizzleSql`SELECT count(*)::int AS n FROM app_tickets.ticket_reads WHERE user_id = ${uid}`,
      ),
    )
    const msgs = extractRows<{ n: number }>(
      await tx.execute(
        drizzleSql`SELECT count(*)::int AS n FROM app_tickets.messages WHERE created_by = ${uid}`,
      ),
    )
    // NOT NULL anonymize column — the C1 regression guard. A no-op cascade
    // leaves the userId here and this count stays > 0.
    const apiKeys = extractRows<{ n: number }>(
      await tx.execute(
        drizzleSql`SELECT count(*)::int AS n FROM app_tickets.api_keys WHERE created_by = ${uid}`,
      ),
    )
    return reads[0].n + msgs[0].n + apiKeys[0].n
  })
}

export function readUserRow(uid: string): Promise<{ email: string; name: string } | null> {
  return withSystemDb("erase-read-user", async (tx) => {
    const rows = extractRows<{ email: string; name: string }>(
      await tx.execute(drizzleSql`SELECT email, name FROM kernel.users WHERE id = ${uid}`),
    )
    return rows[0] ?? null
  })
}

export function auditEntriesFor(
  oid: string,
  action: string,
  uid: string,
): Promise<Array<{ actorType: string }>> {
  return withSystemDb("erase-audit", async (tx) =>
    extractRows<{ actorType: string }>(
      await tx.execute(
        drizzleSql`SELECT actor_type AS "actorType" FROM kernel.audit_log
                   WHERE org_id = ${oid} AND action = ${action} AND entity_id = ${uid}`,
      ),
    ),
  )
}

export function auditCount(): Promise<number> {
  return withSystemDb("erase-audit-count", async (tx) => {
    const rows = extractRows<{ n: number }>(
      await tx.execute(drizzleSql`SELECT count(*)::int AS n FROM kernel.audit_log`),
    )
    return rows[0].n
  })
}

/** Hold the test lock for the file and give each case a fresh org and its first user. */
export function useEraseUserWorld(): void {
  beforeAll(async () => {
    await acquireTestLock()
    // A rebuild waits out twice the writers' "is a rebuild running" cache window
    // before reading and before dropping the old index; 100 ms instead of 1 s.
    IndexWriterTestAccess.setRebuildStateCacheMs(100)
  })
  afterAll(async () => {
    IndexWriterTestAccess.setRebuildStateCacheMs()
    await releaseTestLock()
  })

  beforeEach(async () => {
    orgId = (await createTestOrg()).id
    await ensureAppsForOrg(orgId)
    userId = await withSystemDb("erase-test-user", async (tx) => {
      const rows = extractRows<{ id: string }>(
        await tx.execute(
          drizzleSql`SELECT id FROM kernel.users WHERE org_id = ${orgId} ORDER BY created_at ASC LIMIT 1`,
        ),
      )
      return rows[0].id
    })
  })
}
