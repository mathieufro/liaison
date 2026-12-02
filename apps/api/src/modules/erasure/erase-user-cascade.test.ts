// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Erasing a user: the cascade's delete, anonymize, tombstone and audit rules, sessions, apps and
// kernel rows, and the OAuth grants it revokes.
// The per-case org, its first user and the seed helpers are erase-user.test-fixtures.ts; the
// cases are split over two files so no one file holds a unit shard for minutes.

import { afterAll, beforeEach, describe, expect, test } from "bun:test"
import crypto from "node:crypto"
import { ERASED_USER_DISPLAY_NAME } from "@liaison/shared"
import { sql as drizzleSql } from "drizzle-orm"
import { extractRows } from "~/db"
import { withSystemDb } from "~/db/privileged"
import { CryptoContext, encryptSecret } from "~/lib/crypto"
import { env } from "~/lib/env"
import { OutboundFetchTestAccess } from "~/lib/outbound-fetch"
import { appBridgeManifestRegistry, manifestRegistry } from "~/modules/apps/app-registries"
import { invalidateAuthCache, isUserAuthCurrent } from "~/modules/auth/auth-state"
import { eraseUser } from "~/modules/erasure/erase-user"
import {
  auditCount,
  auditEntriesFor,
  countUserPiiAcrossAppSchemas,
  kernelCounts,
  orgId,
  readUserRow,
  seedBareUser,
  seedUserWithAppData,
  seedUserWithKernelData,
  useEraseUserWorld,
  userId,
} from "~/modules/erasure/erase-user.test-fixtures"
import { seedContext } from "~/seed/context"
import { seedSubRuns } from "~/seed/factories/agent/sub-runs"
import { actorFor } from "~/seed/factories/people/actors"
import * as minimal from "~/seed/tiers/minimal"

useEraseUserWorld()

describe("erase-user cascade (G2–G6)", () => {
  test("deletes delete-strategy rows and anonymizes anonymize-strategy fields (G2,G4)", async () => {
    const seeded = await seedUserWithAppData()
    const res = await eraseUser(seeded.userId)
    expect(res.exitCode).toBe(0)
    expect(await countUserPiiAcrossAppSchemas(seeded.userId)).toBe(0)
  })

  test("contacts the person owns: unused private ones go, used ones go to an admin, org ones lose their owner", async () => {
    const tag = crypto.randomUUID().slice(0, 8)
    const ids = await withSystemDb("erase-contacts-seed", async (tx) => {
      // A second admin to hand used contacts to.
      const [admin] = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.users (id, org_id, email, name, status, password_hash)
          VALUES (gen_random_uuid(), ${orgId}, ${`admin2-${tag}@x.example`}, 'Admin Two', 'active', 'h')
          RETURNING id`),
      )
      await tx.execute(drizzleSql`
        INSERT INTO kernel.user_roles (user_id, role_id, org_id)
        SELECT ${admin.id}::uuid, r.id, r.org_id FROM kernel.roles r
         WHERE r.org_id = ${orgId}::uuid AND r.name = 'admin'`)
      const insert = async (key: string, access: string) =>
        extractRows<{ id: string }>(
          await tx.execute(drizzleSql`
            INSERT INTO kernel.contacts (org_id, handle, email, org_access, owner_user_id)
            VALUES (${orgId}, ${`@${key}-${tag}`}, ${`${key}-${tag}@x.example`}, ${access}, ${userId})
            RETURNING id`),
        )[0].id
      const unused = await insert("unused", "none")
      // Its discussion, which only the person ever opened: it goes with it.
      const [discussion] = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.threads (org_id, handle, type, hidden_from_list, created_by)
          VALUES (${orgId}, ${`contact-primary:${unused}`}, 'thread', true, ${userId}) RETURNING id`),
      )
      await tx.execute(drizzleSql`
        INSERT INTO kernel.thread_participants (thread_id, user_id, org_id) VALUES (${discussion.id}, ${userId}, ${orgId})`)
      await tx.execute(drizzleSql`
        INSERT INTO kernel.thread_references (thread_id, org_id, app, entity_type, entity_id, added_by)
        VALUES (${discussion.id}, ${orgId}, 'kernel', 'contact', ${unused}, ${userId})`)
      await tx.execute(drizzleSql`
        INSERT INTO kernel.messages (thread_id, org_id, author_id, content, required_scopes)
        VALUES (${discussion.id}, ${orgId}, ${userId}, 'Met at the fair', '{}'::text[])`)
      // Only the person's own traces point at this one: a file they attached,
      // a reference from a thread nobody else is in. Not an org use.
      const ownOnly = await insert("ownonly", "none")
      await tx.execute(drizzleSql`
        INSERT INTO kernel.files (org_id, app, entity_type, entity_id, filename, mime_type, size_bytes, storage_key, uploaded_by)
        VALUES (${orgId}, 'kernel', 'contact', ${ownOnly}, 'note.txt', 'text/plain', 1, ${`k/${tag}`}, ${userId})`)
      const [thread] = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.threads (org_id, handle, type, created_by)
          VALUES (${orgId}, ${`own-${tag}`}, 'agent_chat', ${userId}) RETURNING id`),
      )
      await tx.execute(drizzleSql`
        INSERT INTO kernel.thread_participants (thread_id, user_id, org_id) VALUES (${thread.id}, ${userId}, ${orgId})`)
      await tx.execute(drizzleSql`
        INSERT INTO kernel.thread_references (thread_id, org_id, app, entity_type, entity_id, added_by)
        VALUES (${thread.id}, ${orgId}, 'kernel', 'contact', ${ownOnly}, ${userId})`)
      const used = await insert("used", "none")
      const orgWide = await insert("orgwide", "editor")
      await tx.execute(drizzleSql`
        INSERT INTO app_tickets.tickets (
          id, org_id, handle, subject, status, priority, channel, sensitivity, reply_token,
          sla_target_seconds, sla_deadline, sla_elapsed_seconds, message_count, contact_id,
          created_at, updated_at
        ) VALUES (
          gen_random_uuid(), ${orgId}, ${`tk-c-${tag}`}, 'S', 'open', 'normal', 'manual', 'internal',
          ${`RT${tag}`}, 3600, now(), 0, 0, ${used}, now(), now()
        )`)
      return { admin: admin.id, unused, used, orgWide, ownOnly, discussion: discussion.id }
    })

    expect((await eraseUser(userId)).exitCode).toBe(0)

    const rows = await withSystemDb("erase-contacts-read", async (tx) =>
      extractRows<{ id: string; owner: string | null; acl: string[] }>(
        await tx.execute(drizzleSql`
          SELECT id::text AS id, owner_user_id::text AS owner, acl_user_ids AS acl
            FROM kernel.contacts WHERE org_id = ${orgId}::uuid AND handle LIKE ${`%-${tag}`}`),
      ),
    )
    const byId = new Map(rows.map((r) => [r.id, r]))
    expect(byId.has(ids.unused)).toBe(false)
    expect(byId.has(ids.ownOnly)).toBe(false)
    expect(byId.get(ids.used)).toMatchObject({ owner: ids.admin, acl: [ids.admin] })
    expect(byId.get(ids.orgWide)?.owner).toBeNull()
    const discussions = await withSystemDb("erase-contacts-discussion", async (tx) =>
      extractRows<{ n: number }>(
        await tx.execute(drizzleSql`
          SELECT count(*)::int AS n FROM kernel.threads WHERE id = ${ids.discussion}::uuid`),
      ),
    )
    expect(discussions[0].n).toBe(0)
    // The hand-over is announced (audited) as a share.
    const events = await withSystemDb("erase-contacts-events", async (tx) =>
      extractRows<{ n: number }>(
        await tx.execute(drizzleSql`
          SELECT count(*)::int AS n FROM kernel.pending_events
           WHERE org_id = ${orgId}::uuid AND payload->>'entity' = 'contact'
             AND payload->>'action' = 'share' AND payload->>'entityId' = ${ids.used}`),
      ),
    )
    expect(events[0].n).toBe(1)
    // And the FK is RESTRICT: a hard delete of an owner is refused, never silent.
    await expect(
      withSystemDb("erase-contacts-restrict", (tx) =>
        tx.execute(drizzleSql`DELETE FROM kernel.users WHERE id = ${ids.admin}::uuid`),
      ),
    ).rejects.toThrow()
  })

  test("tombstones kernel.users, not hard-delete (G3)", async () => {
    await seedUserWithAppData()
    await eraseUser(userId)
    const u = await readUserRow(userId)
    expect(u).not.toBeNull()
    expect(u!.email).toBe(`deleted-user-${userId}`)
    expect(u!.name).toBe(ERASED_USER_DISPLAY_NAME)
  })

  test("writes exactly one system audit entry (G5)", async () => {
    const { orgId: oid } = await seedUserWithAppData()
    await eraseUser(userId)
    const entries = await auditEntriesFor(oid, "user.erased", userId)
    expect(entries).toHaveLength(1)
    expect(entries[0].actorType).toBe("system")
  })

  test("unknown userId: non-zero exit, no mutation, no audit (G6)", async () => {
    const before = await auditCount()
    const res = await eraseUser("00000000-0000-0000-0000-000000000000")
    expect(res.exitCode).not.toBe(0)
    expect(await auditCount()).toBe(before)
  })

  test("re-running on an already-erased user is idempotent: exit 0, no second audit entry", async () => {
    const { orgId: oid } = await seedUserWithAppData()
    await eraseUser(userId)
    const res = await eraseUser(userId)
    expect(res.exitCode).toBe(0)
    expect(await auditEntriesFor(oid, "user.erased", userId)).toHaveLength(1)
  })

  test("a strategy failure mid-transaction rolls back entirely and writes no audit", async () => {
    await seedUserWithAppData()
    const res = await eraseUser(userId, { injectMissingColumnApp: true })
    expect(res.exitCode).not.toBe(0)
    const u = await readUserRow(userId)
    expect(u!.email).not.toContain("deleted-user-")
  })

  test("user with no app data: only tombstone + one audit entry (boundary)", async () => {
    const { orgId: oid } = await seedBareUser()
    const res = await eraseUser(userId)
    expect(res.exitCode).toBe(0)
    expect(await auditEntriesFor(oid, "user.erased", userId)).toHaveLength(1)
  })

  test("NOT NULL anonymize column: userId is gone, FK re-pointed to sentinel (C1/G4)", async () => {
    // app_tickets.api_keys.created_by is userRef + onErase:"anonymize" + NOT
    // NULL — the exact class C1 proved the old no-op cascade left un-erased.
    const { orgId: oid } = await seedUserWithAppData()
    const res = await eraseUser(userId)
    expect(res.exitCode).toBe(0)

    const after = await withSystemDb("erase-c1-check", async (tx) => {
      const erased = extractRows<{ n: number }>(
        await tx.execute(
          drizzleSql`SELECT count(*)::int AS n FROM app_tickets.api_keys
                     WHERE org_id = ${oid} AND created_by = ${userId}`,
        ),
      )[0].n
      // The row must still exist (anonymize, not delete) but attributed to a
      // retained sentinel user — never the erased id.
      const total = extractRows<{ n: number }>(
        await tx.execute(
          drizzleSql`SELECT count(*)::int AS n FROM app_tickets.api_keys
                     WHERE org_id = ${oid} AND label = 'erase-test-key'`,
        ),
      )[0].n
      const sentinelRetained = extractRows<{ n: number }>(
        await tx.execute(drizzleSql`
          SELECT count(*)::int AS n FROM kernel.users u
          WHERE u.id = (
            SELECT created_by FROM app_tickets.api_keys
            WHERE org_id = ${oid} AND label = 'erase-test-key' LIMIT 1
          )
        `),
      )[0].n
      return { erased, total, sentinelRetained }
    })
    expect(after.erased).toBe(0) // userId fully gone from the app schema (G4)
    expect(after.total).toBe(1) // row preserved (anonymize, not delete)
    expect(after.sentinelRetained).toBe(1) // FK still valid → sentinel user row
  })

  test("revokes the erased user's sessions and rejects an already-issued token (B2)", async () => {
    await seedUserWithAppData()

    // Capture the auth-version claims an access token issued just before erasure
    // would carry, and seed a refresh-token session for the user.
    const { authVersion, permissionVersion } = await withSystemDb("erase-b2-claims", async (tx) => {
      const rows = extractRows<{ authVersion: number; permissionVersion: number }>(
        await tx.execute(drizzleSql`
          SELECT auth_version AS "authVersion", permission_version AS "permissionVersion"
          FROM kernel.users WHERE id = ${userId}
        `),
      )
      await tx.execute(drizzleSql`
        INSERT INTO kernel.sessions (org_id, user_id, refresh_token_hash, expires_at)
        VALUES (${orgId}, ${userId}, ${`rt-${crypto.randomUUID()}`}, now() + interval '30 days')
      `)
      return rows[0]
    })

    // Pre-erasure: a token with these claims authenticates.
    invalidateAuthCache(userId)
    expect(await isUserAuthCurrent({ userId, orgId, authVersion, permissionVersion })).toBe(true)

    const res = await eraseUser(userId)
    expect(res.exitCode).toBe(0)

    // Post-erasure: the same already-issued token is rejected (status flipped to
    // deactivated + auth/permission versions bumped), and the session is gone.
    invalidateAuthCache(userId)
    expect(await isUserAuthCurrent({ userId, orgId, authVersion, permissionVersion })).toBe(false)

    const sessionCount = await withSystemDb(
      "erase-b2-sessions",
      async (tx) =>
        extractRows<{ n: number }>(
          await tx.execute(
            drizzleSql`SELECT count(*)::int AS n FROM kernel.sessions WHERE user_id = ${userId}`,
          ),
        )[0].n,
    )
    expect(sessionCount).toBe(0)

    // Residual re-auth material + PII are cleared: recovery codes and TOTP are
    // credentials that could otherwise re-authenticate the erased user;
    // settings/timezone/locale may carry personal data.
    const tombstone = await withSystemDb(
      "erase-b2-tombstone",
      async (tx) =>
        extractRows<{
          totpSecret: string | null
          totpEnabled: boolean
          recoveryCodes: unknown
          timezone: string | null
          locale: string | null
          settings: unknown
          passwordHash: string | null
        }>(
          await tx.execute(drizzleSql`
          SELECT totp_secret AS "totpSecret", totp_enabled AS "totpEnabled",
                 recovery_codes AS "recoveryCodes", timezone, locale, settings,
                 password_hash AS "passwordHash"
          FROM kernel.users WHERE id = ${userId}
        `),
        )[0],
    )
    expect(tombstone.totpSecret).toBeNull()
    expect(tombstone.totpEnabled).toBe(false)
    expect(tombstone.recoveryCodes).toBeNull()
    expect(tombstone.timezone).toBeNull()
    expect(tombstone.locale).toBeNull()
    expect(tombstone.settings).toEqual({})
    expect(tombstone.passwordHash).toBeNull()
  })

  test("erases userRef columns of a registry-installed app NOT in the old hardcoded list (B1)", async () => {
    // Register a lightweight manifest into the LIVE registries — the same source
    // the cascade now enumerates. An app like this (outside the former 6
    // hardcoded in-tree manifests) is exactly what the old MANIFESTS array
    // missed. Its userRef column must be erased.
    const appName = "erasuretest"
    const appSchema = `app_${appName}`
    await withSystemDb("erase-b1-setup", async (tx) => {
      await tx.execute(drizzleSql.raw(`CREATE SCHEMA IF NOT EXISTS "${appSchema}"`))
      await tx.execute(
        drizzleSql.raw(`CREATE TABLE IF NOT EXISTS "${appSchema}".notes (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          org_id UUID NOT NULL,
          author_id UUID,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )`),
      )
    })
    manifestRegistry.set([orgId, appName], { name: appName, uiBundleUrl: null })
    appBridgeManifestRegistry.set([orgId, appName], {
      name: appName,
      schema: {
        notes: {
          fields: {
            authorId: { type: "uuid", userRef: true, onErase: "delete" },
          },
        },
      },
    })

    try {
      await withSystemDb("erase-b1-seed", async (tx) => {
        await tx.execute(drizzleSql`
          INSERT INTO ${drizzleSql.raw(`"${appSchema}".notes`)} (org_id, author_id)
          VALUES (${orgId}, ${userId})
        `)
      })

      const res = await eraseUser(userId)
      expect(res.exitCode).toBe(0)

      const remaining = await withSystemDb(
        "erase-b1-check",
        async (tx) =>
          extractRows<{ n: number }>(
            await tx.execute(drizzleSql`
            SELECT count(*)::int AS n FROM ${drizzleSql.raw(`"${appSchema}".notes`)}
            WHERE author_id = ${userId}
          `),
          )[0].n,
      )
      expect(remaining).toBe(0)
    } finally {
      manifestRegistry.delete([orgId, appName])
      appBridgeManifestRegistry.delete([orgId, appName])
      await withSystemDb("erase-b1-teardown", async (tx) => {
        await tx.execute(drizzleSql.raw(`DROP SCHEMA IF EXISTS "${appSchema}" CASCADE`))
      })
    }
  })

  test("deletes personal kernel rows and anonymizes shared kernel content (erasure-001)", async () => {
    // Before erasure: the tombstone (UPDATE of kernel.users) leaves every FK to
    // users.id pointing at a retained row, so ON DELETE CASCADE never fires and
    // these kernel rows previously SURVIVED erasure. Assert they're now handled.
    await seedUserWithKernelData()
    const before = await kernelCounts(userId)
    expect(before.memory).toBeGreaterThan(0)
    expect(before.prefs).toBeGreaterThan(0)
    expect(before.routines).toBeGreaterThan(0)
    expect(before.attnSubs).toBeGreaterThan(0)
    expect(before.userRoles).toBeGreaterThan(0) // bootstrap admin role assignment
    expect(before.skillsAuthored).toBeGreaterThan(0)
    expect(before.savedViewsOwned).toBeGreaterThan(0)

    const res = await eraseUser(userId)
    expect(res.exitCode).toBe(0)

    const after = await kernelCounts(userId)
    // DELETE — clearly personal, user-owned.
    expect(after.memory).toBe(0)
    expect(after.prefs).toBe(0)
    expect(after.routines).toBe(0)
    expect(after.attnSubs).toBe(0)
    // DELETE — role assignment rows (the user no longer exists).
    expect(after.userRoles).toBe(0)
    // ANONYMIZE — shared/org content survives but the PII link is severed.
    expect(after.skillsAuthored).toBe(0)
    expect(after.savedViewsOwned).toBe(0)

    // The shared skill ROW itself must still exist (anonymized, not deleted).
    const skillsSurviving = await withSystemDb(
      "erase-skill-survive",
      async (tx) =>
        extractRows<{ n: number }>(
          await tx.execute(
            drizzleSql`SELECT count(*)::int AS n FROM kernel.skills WHERE org_id = ${orgId}`,
          ),
        )[0].n,
    )
    expect(skillsSurviving).toBeGreaterThan(0)
  })

  test("deletes the personal agent outright, and its owned routine and skill follow agent-ownership semantics (agents slice)", async () => {
    // Every user gets a personal agent at bootstrap (kind='personal',
    // owner_user_id = the user). Find it, then give it a routine it owns
    // (owner_agent_id) and a skill it owns (owner_agent_id) plus authors
    // (author_user_id) — the two FKs that RESTRICT the agent's delete unless
    // the erasure cascade clears them first.
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const agentId = await withSystemDb("erase-agent-seed", async (tx) => {
      const rows = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          SELECT id FROM kernel.agents WHERE owner_user_id = ${userId} AND kind = 'personal'
        `),
      )
      const personalAgentId = rows[0].id

      // owner_user_id is a NOT NULL provenance column, distinct from ownership
      // (owner_agent_id). Point it at a SURVIVING second user so the existing
      // `DELETE ... WHERE owner_user_id = erasedUserId` statement cannot catch
      // this routine by coincidence — only the new owner_agent_id-keyed
      // statement can, which is exactly the hole this test proves closed.
      const survivorRows = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.users (org_id, email, name)
          VALUES (${orgId}, ${`survivor-${suffix}@t.co`}, 'Survivor')
          RETURNING id
        `),
      )
      const survivorUserId = survivorRows[0].id

      await tx.execute(drizzleSql`
        INSERT INTO kernel.routines (
          org_id, owner_agent_id, owner_user_id, name, description, kind, cron, timezone,
          prompt, scopes, created_by_user_id, created_by_actor_type
        ) VALUES (
          ${orgId}, ${personalAgentId}, ${survivorUserId}, ${`rt-${suffix}`}, 'desc', 'recurring',
          '0 9 * * *', 'UTC', 'agent owned prompt', ARRAY[]::text[], ${userId}, 'user'
        )
      `)
      await tx.execute(drizzleSql`
        INSERT INTO kernel.skills (
          org_id, owner_agent_id, author_user_id, name, description, body,
          created_by_user_id, created_by_actor_type
        ) VALUES (
          ${orgId}, ${personalAgentId}, ${userId}, ${`sk-agent-${suffix}`}, 'agent owned skill',
          'do the thing', ${userId}, 'user'
        )
      `)
      // Memory row owned via owner_agent_id only (rekey, migration 0055):
      // user_id points at the SURVIVING second user so the existing
      // `DELETE ... WHERE user_id = erasedUserId` statement cannot catch it
      // by coincidence — only the new owner_agent_id-keyed statement can,
      // mirroring the routine case above.
      await tx.execute(drizzleSql`
        INSERT INTO kernel.agent_memory (
          org_id, owner_agent_id, user_id, type, name, description, content
        , required_scopes) VALUES (
          ${orgId}, ${personalAgentId}, ${survivorUserId}, 'user', ${`mem-agent-${suffix}`},
          'agent owned memory', 'owned via owner_agent_id only'
        , '{}'::text[])
      `)
      return personalAgentId
    })

    const res = await eraseUser(userId)
    expect(res.exitCode).toBe(0)

    const after = await withSystemDb("erase-agent-check", async (tx) => {
      const agentRows = extractRows<{ n: number }>(
        await tx.execute(
          drizzleSql`SELECT count(*)::int AS n FROM kernel.agents WHERE id = ${agentId}`,
        ),
      )
      const routineRows = extractRows<{ n: number }>(
        await tx.execute(
          drizzleSql`SELECT count(*)::int AS n FROM kernel.routines WHERE owner_agent_id = ${agentId}`,
        ),
      )
      const skillRows = extractRows<{ ownerAgentId: string | null; authorUserId: string | null }>(
        await tx.execute(drizzleSql`
          SELECT owner_agent_id AS "ownerAgentId", author_user_id AS "authorUserId"
          FROM kernel.skills WHERE name = ${`sk-agent-${suffix}`}
        `),
      )
      const memoryRows = extractRows<{ n: number }>(
        await tx.execute(
          drizzleSql`SELECT count(*)::int AS n FROM kernel.agent_memory WHERE owner_agent_id = ${agentId}`,
        ),
      )
      return {
        agentCount: agentRows[0].n,
        routineCount: routineRows[0].n,
        skill: skillRows[0] ?? null,
        memoryCount: memoryRows[0].n,
      }
    })

    expect(after.agentCount).toBe(0) // personal agent row is GONE
    expect(after.routineCount).toBe(0) // the agent-owned routine is GONE
    expect(after.skill).not.toBeNull() // the skill SURVIVES (anonymize, not delete)
    expect(after.skill!.ownerAgentId).toBeNull()
    expect(after.skill!.authorUserId).toBeNull()
    expect(after.memoryCount).toBe(0) // the agent-owned memory row is GONE
  })

  test("erasing a user whose personal agent ran keeps the runs and only forgets which agent ran them", async () => {
    // agent_runs.agent_id has a composite (agent_id, org_id) foreign key to
    // kernel.agents. Deleting the personal agent must null agent_id alone: a
    // SET NULL over both columns would null the NOT NULL org_id and fail the
    // whole erasure.
    const agentId = await withSystemDb("erase-runs-agent", async (tx) => {
      const rows = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          SELECT id FROM kernel.agents WHERE owner_user_id = ${userId} AND kind = 'personal'
        `),
      )
      return rows[0].id
    })
    const ctx = seedContext({ orgId, now: new Date() })
    const parentThreadId = await minimal.thread(orgId, userId)
    const [runId] = await seedSubRuns(ctx, [
      {
        key: `erase-run-${crypto.randomUUID()}`,
        parentThreadId,
        agentId,
        requester: await actorFor(ctx, userId),
        subagentType: "research",
        prompt: "look something up",
        summary: "looked it up",
        startedAt: new Date(),
        durationMs: 1000,
        promptTokens: 10,
        completionTokens: 5,
      },
    ])

    const res = await eraseUser(userId)
    expect(res.exitCode).toBe(0)

    const after = await withSystemDb("erase-runs-check", async (tx) => {
      const agents = extractRows<{ n: number }>(
        await tx.execute(
          drizzleSql`SELECT count(*)::int AS n FROM kernel.agents WHERE id = ${agentId}`,
        ),
      )
      const runs = extractRows<{ orgId: string; agentId: string | null }>(
        await tx.execute(drizzleSql`
          SELECT org_id::text AS "orgId", agent_id::text AS "agentId"
          FROM kernel.agent_runs WHERE id = ${runId}
        `),
      )
      return { agentCount: agents[0].n, runs }
    })
    expect(after.agentCount).toBe(0)
    expect(after.runs).toEqual([{ orgId, agentId: null }])
  })
})

describe("erase-user revokes the user's OAuth grants", () => {
  async function seedGmailConnection(
    forOrg: string,
    ownerId: string,
    identifier: string,
  ): Promise<string> {
    return withSystemDb("erase-revoke-seed", async (tx) => {
      const rows = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.connected_accounts
            (org_id, app_name, connection_name, owner_type, owner_id, provider_type, identifier,
             refresh_token_encrypted, status, created_by)
          VALUES (${forOrg}, 'mail', 'gmail', 'user', ${ownerId}, 'oauth2', ${identifier},
                  ${encryptSecret(`refresh-of-${identifier}`, env.ENCRYPTION_KEY, CryptoContext.connectedAccountRefreshToken)},
                  'active', ${ownerId})
          RETURNING id`),
      )
      return rows[0].id
    })
  }

  async function connectionExists(id: string): Promise<boolean> {
    return withSystemDb(
      "erase-revoke-check",
      async (tx) =>
        extractRows<{ n: number }>(
          await tx.execute(
            drizzleSql`SELECT count(*)::int AS n FROM kernel.connected_accounts WHERE id = ${id}`,
          ),
        )[0].n > 0,
    )
  }

  const calls: Array<{ url: string; token: string | null; rowStillThere: boolean }> = []
  let connectionId = ""
  let fail = false

  beforeEach(() => {
    calls.length = 0
    fail = false
    OutboundFetchTestAccess.setFetch((async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push({
        url,
        token: new URLSearchParams(String(init?.body ?? "")).get("token"),
        rowStillThere: await connectionExists(connectionId),
      })
      if (fail) throw new Error("provider unreachable")
      return new Response("{}", { status: 200 })
    }) as typeof fetch)
  })
  afterAll(() => OutboundFetchTestAccess.setFetch(null))

  test("revokes the user's grant at the provider after the erasure commits", async () => {
    connectionId = await seedGmailConnection(orgId, userId, `erase-${orgId}@example.com`)
    const res = await eraseUser(userId)
    expect(res.exitCode).toBe(0)
    expect(calls).toEqual([
      {
        url: "https://oauth2.googleapis.com/revoke",
        token: `refresh-of-erase-${orgId}@example.com`,
        // The row (and its tokens) were already deleted when the provider was called.
        rowStillThere: false,
      },
    ])
  })

  test("keeps a grant another org of the instance still uses", async () => {
    const identifier = `shared-${orgId}@example.com`
    connectionId = await seedGmailConnection(orgId, userId, identifier)
    // Another org of the same instance (createTestOrg would truncate this one).
    const { otherOrg, otherUser } = await withSystemDb("erase-revoke-other-org", async (tx) => {
      const org = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.organizations (id, name, slug)
          VALUES (gen_random_uuid(), 'Other org', ${`other-${crypto.randomUUID()}`})
          RETURNING id`),
      )[0].id
      const user = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          INSERT INTO kernel.users
            (id, org_id, email, name, status, password_hash, auth_version, permission_version)
          VALUES (gen_random_uuid(), ${org}, ${`other-${crypto.randomUUID()}@example.com`}, 'Other',
                  'active', 'h', 1, 1)
          RETURNING id`),
      )[0].id
      return { otherOrg: org, otherUser: user }
    })
    await seedGmailConnection(otherOrg, otherUser, identifier.toUpperCase())

    const res = await eraseUser(userId)
    expect(res.exitCode).toBe(0)
    expect(calls).toEqual([])
    expect(await connectionExists(connectionId)).toBe(false)
  })

  test("a revoke failure does not fail the erasure", async () => {
    fail = true
    connectionId = await seedGmailConnection(orgId, userId, `fail-${orgId}@example.com`)
    const res = await eraseUser(userId)
    expect(res.exitCode).toBe(0)
    expect(calls).toHaveLength(1)
    expect(await connectionExists(connectionId)).toBe(false)
  })
})
