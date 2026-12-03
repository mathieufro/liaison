// SPDX-License-Identifier: FSL-1.1-ALv2
//
// What a read of a restricted agreement touches stays with its list. The kernel stamps the turn
// with `restricted:agreements.agreement:<id>` after the read returns (from its own lookup of the
// returned ids), no grant holds that scope (`*` included), and the existing taint rules then
// park a post others could not read, decided by the person who asked, while the same summary in
// their own direct messages runs and is read by the list only.

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { sql as dsql } from "drizzle-orm"
import { app } from "~/app"
import { sql } from "~/db"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import { type UserContext, withRlsContext } from "~/db/rls"
import { ownerCanSeeEventEntity } from "~/infra/jobs/event-routine-gate"
import { type RunContext, runContextStore } from "~/modules/agent/runtime/run-context"
import { restrictedStampOf } from "~/modules/agent/scopes/restricted-room-floor"
import { withoutRoomWithheldResourceReads } from "~/modules/agent/scopes/room-resource-history"
import { roomWithheldHint, roomWithheldSentence } from "~/modules/agent/scopes/room-withheld"
import { taintApprovalAudienceGapDetail } from "~/modules/agent/scopes/taint-approval-audience"
import { createTurnScopeAccumulator } from "~/modules/agent/scopes/turn-scope-accumulator"
import { registerKernelAgentTools } from "~/modules/agent/tools/kernel-tools"
import { decideApproval } from "~/modules/approvals/decide"
import { mayDecideApproval } from "~/modules/approvals/decider"
import { approvalPayloadHash } from "~/modules/approvals/payload-hash"
import { toolRegistry } from "~/modules/apps/app-registries"
import { createApprovalRequestInBundle, executeToolCore } from "~/modules/apps/execute-tool"
import { ensureAppsForOrg } from "~/modules/apps/init"
import { forgetOrgApps, primeOrgApps } from "~/modules/apps/org-apps"
import { registerApps } from "~/modules/apps/runtime"
import { initSandboxPool, shutdownSandboxPool } from "~/modules/apps/sandbox/pool"
import { initWorkerPool, shutdownWorkerPool } from "~/modules/apps/sandbox/worker-pool"
import {
  kernelTranslations,
  RESTRICTED_REQUESTS_WITHDRAWN,
} from "~/modules/attention/kernel-translations"
import { keepRestrictedReaders } from "~/modules/attention/restricted-recipients"
import { followRestrictedAccess } from "~/modules/client-actions/restricted-follow"
import { readLinkedRecords } from "~/modules/contacts/activity"
import { loadEffectivePermissions } from "~/modules/permissions/permissions"
import { restrictedScope } from "~/modules/permissions/restricted-scope"
import { sendMessage } from "~/modules/threads/message"
import { seedPersonalAgent } from "~/seed/factories/agent/agents"
import { insertAppRow } from "~/seed/factories/app-tables"
import * as minimal from "~/seed/tiers/minimal"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"
import { insertClientAction } from "~/tests/security/portal-doors/fixture"
import agreementsManifest from "../../../../../bundled-apps/agreements/app.manifest.json"

let orgId = ""
let listedId = ""
let adminId = ""
let memberId = ""
let closedId = ""
let openId = ""
let scope = ""

function agreements() {
  return {
    ...agreementsManifest,
    trusted: false,
    // The in-tree app, as init.ts installs it: its `readOnly` reads count as reads.
    _firstParty: true,
    _format: "manifest" as const,
    _bundlePath: new URL(
      `../../../../../bundled-apps/agreements/${agreementsManifest.version}/bundle.js`,
      import.meta.url,
    ).pathname,
  } as unknown as Parameters<typeof registerApps>[0][number]
}

async function held(userId: string): Promise<UserContext> {
  const perms = await withSystemDb("restricted-taint-perms", (tx) =>
    loadEffectivePermissions(tx as never, userId, orgId),
  )
  return {
    actorType: "user",
    userId,
    orgId,
    scopes: perms.scopes,
    dimensionGrants: perms.dimensionGrants ?? {},
    roles: perms.roles,
  }
}

type Outcome = Record<string, any>
type Call = (toolName: string, params: Record<string, unknown>) => Promise<Outcome>

/** One agent turn of `userId` in `threadId`: every call shares the turn's taint. */
async function turn<T>(
  userId: string,
  threadId: string,
  steps: (call: Call, taint: () => string[], frame: RunContext) => Promise<T>,
  frameExtra: Partial<RunContext> = {},
): Promise<T> {
  const actor = await held(userId)
  const accumulator = createTurnScopeAccumulator({ orgId })
  const runId = crypto.randomUUID()
  const call: Call = (toolName, params) =>
    executeToolCore({
      toolName,
      orgId,
      actor,
      params,
      threadId,
      origin: "in-app-agent",
    } as never) as Promise<Outcome>
  const ctx = {
    runId,
    parentRunId: null,
    rootRunId: runId,
    nestingDepth: 0,
    effectiveScope: actor.scopes,
    turnScopeAccumulator: accumulator,
    humanTurn: true,
    ...frameExtra,
  } as unknown as RunContext
  return runContextStore.run(ctx, () => steps(call, () => accumulator.snapshot(), ctx))
}

async function postedIn(threadId: string, marker: string): Promise<number> {
  const [row] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM kernel.messages
     WHERE thread_id = ${threadId}::uuid AND content LIKE ${`%${marker}%`}`
  return row?.n ?? 0
}

/** How many messages of `threadId` this reader sees under row-level security. */
async function readable(userId: string, threadId: string, marker: string): Promise<number> {
  const actor = await held(userId)
  return withRlsContext(actor, async (tx) => {
    const rows = (await tx.execute(
      dsql`SELECT count(*)::int AS n FROM kernel.messages WHERE thread_id = ${threadId}::uuid AND content LIKE ${`%${marker}%`}`,
    )) as unknown as Array<{ n: number }>
    return Number(rows[0]?.n ?? 0)
  })
}

beforeAll(async () => {
  await acquireTestLock()
  process.env.LIAISON_BUNDLED_APPS_FROM_SOURCE = "1"
  orgId = (await createTestOrg()).id
  listedId = (await minimal.adminSession(orgId)).userId
  adminId = (await minimal.session(orgId, { role: "admin" })).userId
  memberId = (await minimal.session(orgId, { role: "member" })).userId
  await ensureAppsForOrg(orgId)
  await initSandboxPool()
  await initWorkerPool()
  const { failedApps } = await registerApps([agreements()], orgId)
  expect(failedApps).toEqual([])
  await primeOrgApps(orgId, 0)
  await registerKernelAgentTools(orgId)
  closedId = crypto.randomUUID()
  openId = crypto.randomUUID()
  await withPrivilegedDb(orgId, "test:restricted-agreements", async (tx) => {
    await insertAppRow(tx, "agreements", "agreements", {
      org_id: orgId,
      id: closedId,
      number: "AG-2026-101",
      kind: "nda",
      title: "Closed supplier terms",
      org_access: "none",
    })
    await insertAppRow(tx, "agreements", "agreement_shares", {
      org_id: orgId,
      agreement_id: closedId,
      user_id: listedId,
      role: "editor",
    })
    await insertAppRow(tx, "agreements", "agreements", {
      org_id: orgId,
      id: openId,
      number: "AG-2026-102",
      kind: "nda",
      title: "Open supplier terms",
      org_access: "editor",
    })
  })
  scope = restrictedScope("agreements", "agreement", closedId)
}, 240_000)

afterAll(async () => {
  forgetOrgApps(orgId)
  await shutdownWorkerPool()
  await shutdownSandboxPool()
  await sql`DELETE FROM kernel.apps WHERE org_id = ${orgId}`.catch(() => {})
  await releaseTestLock()
})

describe("a read of a restricted agreement stamps the turn", () => {
  it("the kernel's lookup names each restricted id a result returns, and only those", async () => {
    const stamp = await restrictedStampOf(
      orgId,
      { kind: "agreements.agreement", idPath: "items[].id" },
      { items: [{ id: closedId }, { id: openId }, { id: crypto.randomUUID() }] },
    )
    expect(stamp).toEqual([scope])
  })

  it("a search by a person on the list adds the restricted scope; one by an admin off the list finds nothing to add", async () => {
    const dm = await minimal.agentDm(orgId, listedId)
    await turn(listedId, dm, async (call, taint) => {
      const read = await call("agreements:agreements_search", {})
      expect(JSON.stringify(read)).toContain("AG-2026-101")
      expect(taint()).toContain(scope)
    })
    const adminDm = await minimal.agentDm(orgId, adminId)
    await turn(adminId, adminDm, async (call, taint) => {
      const read = await call("agreements:agreements_search", {})
      expect(JSON.stringify(read)).not.toContain("AG-2026-101")
      expect(taint()).not.toContain(scope)
    })
  })
})

// A member of the room who holds the app's read scope but is on no closed agreement's list.
let bystanderId = ""

describe("the agent's answer in a conversation never carries a record someone there is off the list of", () => {
  beforeAll(async () => {
    bystanderId = (await minimal.session(orgId, { role: "member" })).userId
    await minimal.grantScope(bystanderId, "agreements:agreements:read")
  })

  // Both people of the room hold the app's read scope: only the record's list tells them apart.
  it("a read of a closed agreement is withheld by the room when someone there is off its list", async () => {
    const room = await minimal.thread(orgId, listedId, {
      title: "Supplier terms",
      participantIds: [bystanderId],
    })
    const { out, frame, taint } = await turn(
      listedId,
      room,
      async (call, taint, frame) => ({
        out: await call("agreements:agreement_get", { id: closedId }),
        frame,
        taint: taint(),
      }),
      { roomPeople: [listedId, bystanderId] },
    )
    expect(out.data).toBeUndefined()
    expect(out.error?.code).toBe("E_ROOM_WITHHELD_RESOURCE")
    expect(JSON.stringify(out)).not.toContain("Closed supplier terms")
    // Withheld by the room like a floored scope: the asker's card offers a DM or Share anyway,
    // in the record kind's words, never the restricted scope.
    expect(frame.withheld).toEqual(["agreements:agreements:read"])
    // The model never saw the record, so nothing of it stamps the turn.
    expect(taint).not.toContain(scope)
  })

  it("the same read runs when everyone there is on its list, or the record is open to the organization", async () => {
    const sharedId = crypto.randomUUID()
    await withPrivilegedDb(orgId, "test:restricted-agreements-room", async (tx) => {
      await insertAppRow(tx, "agreements", "agreements", {
        org_id: orgId,
        id: sharedId,
        number: "AG-2026-103",
        kind: "nda",
        title: "Shared supplier terms",
        org_access: "none",
      })
      for (const userId of [listedId, bystanderId]) {
        await insertAppRow(tx, "agreements", "agreement_shares", {
          org_id: orgId,
          agreement_id: sharedId,
          user_id: userId,
          role: "viewer",
        })
      }
    })
    const room = await minimal.thread(orgId, listedId, {
      title: "Supplier terms, both listed",
      participantIds: [bystanderId],
    })
    const both = await turn(
      listedId,
      room,
      async (call, taint, frame) => ({
        listed: await call("agreements:agreement_get", { id: sharedId }),
        open: await call("agreements:agreement_get", { id: openId }),
        frame,
        taint: taint(),
      }),
      { roomPeople: [listedId, bystanderId] },
    )
    expect(both.listed.error).toBeUndefined()
    expect(JSON.stringify(both.listed)).toContain("Shared supplier terms")
    expect(both.open.error).toBeUndefined()
    expect(JSON.stringify(both.open)).toContain("Open supplier terms")
    expect(both.frame.withheld ?? []).toEqual([])
    expect(both.taint).toContain(restrictedScope("agreements", "agreement", sharedId))
  })
})

describe("the room floor holds back only what someone there is off the list of, on any result", () => {
  async function closedAgreement(
    number: string,
    title: string,
    readers: string[],
  ): Promise<string> {
    const id = crypto.randomUUID()
    await withPrivilegedDb(orgId, "test:restricted-agreements-room", async (tx) => {
      await insertAppRow(tx, "agreements", "agreements", {
        org_id: orgId,
        id,
        number,
        kind: "nda",
        title,
        org_access: "none",
      })
      for (const userId of readers) {
        await insertAppRow(tx, "agreements", "agreement_shares", {
          org_id: orgId,
          agreement_id: id,
          user_id: userId,
          role: "editor",
        })
      }
    })
    return id
  }

  async function inRoom<T>(
    steps: (call: Call, taint: () => string[], frame: RunContext) => Promise<T>,
  ) {
    const room = await minimal.thread(orgId, listedId, {
      title: "Supplier terms, mixed list",
      participantIds: [bystanderId],
    })
    return turn(listedId, room, steps, { roomPeople: [listedId, bystanderId] })
  }

  it("a search keeps the rows everyone there may read, and neither a count nor a note tells that more exist", async () => {
    const { out, frame, taint } = await inRoom(async (call, taint, frame) => ({
      out: await call("agreements:agreements_search", {}),
      frame,
      taint: taint(),
    }))
    const text = JSON.stringify(out)
    expect(out.error).toBeUndefined()
    expect(text).toContain("AG-2026-102")
    expect(text).not.toContain("AG-2026-101")
    expect(text).not.toContain(closedId)
    const items = (out.data?.items ?? []) as Array<{ id: string }>
    expect(items.some((i) => i.id === openId)).toBe(true)
    // No total or summary computed over the held-back rows, and no count of them.
    expect(out.data?.total).toBeUndefined()
    expect(out.data?.message).toBeUndefined()
    expect(out.data?.withheldByRoom).toBeUndefined()
    expect(String(out.data?.roomNote)).toContain("direct message")
    expect(frame.withheld).toEqual(["agreements:agreements:read"])
    expect(taint).not.toContain(scope)
  })

  it("the same search where everyone may read every row carries the same note and no total", async () => {
    const room = await minimal.thread(orgId, listedId, { title: "Open terms only" })
    const { out, frame } = await turn(
      listedId,
      room,
      async (call, _taint, frame) => ({
        out: await call("agreements:agreements_search", { query: "Open supplier" }),
        frame,
      }),
      { roomPeople: [listedId, bystanderId] },
    )
    expect(JSON.stringify(out)).toContain("AG-2026-102")
    expect(out.data?.total).toBeUndefined()
    expect(out.data?.message).toBeUndefined()
    expect(String(out.data?.roomNote)).toContain("direct message")
    expect(frame.withheld ?? []).toEqual([])
  })

  it("an approved write's result posted into the room never carries a record someone there is off the list of", async () => {
    const { agentId } = await seedPersonalAgent(orgId, listedId, "assistant")
    const actor = await held(listedId)
    async function approvedIn(
      people: string[],
      number: string,
    ): Promise<{
      notice: { metadata: Record<string, unknown>; required_scopes: string[] }
      id: string
    }> {
      const id = await closedAgreement(number, `Terms ${number}`, people)
      const room = await minimal.thread(orgId, listedId, {
        title: `Access ${number}`,
        participantIds: [bystanderId],
      })
      // The agent's call parks for a person (an agent never changes who can see a record alone).
      const parked = await turn(
        listedId,
        room,
        (call) =>
          call("agreements:agreement_update", {
            id,
            org_access: "none",
            shares: people.map((user_id) => ({ user_id, role: "editor" })),
          }),
        { roomPeople: [listedId, bystanderId], agentId } as Partial<RunContext>,
      )
      const parkedText = JSON.stringify(parked)
      if (people.includes(bystanderId)) expect(parkedText).toContain(number)
      else expect(parkedText).not.toContain(number)
      const approvalId = String(parked.data?.approval_id ?? parked.blocked?.approvalRequestId ?? "")
      expect(approvalId).not.toBe("")
      const [row] = await sql<{ tool_name: string; current_payload: unknown }[]>`
        SELECT tool_name, current_payload FROM kernel.approval_requests WHERE id = ${approvalId}::uuid`
      const decided = await decideApproval({
        orgId,
        requestId: approvalId,
        actor,
        decision: "approve",
        payloadHash: approvalPayloadHash(row?.tool_name as string, row?.current_payload),
      })
      expect((decided as { status?: string }).status).toBe("approved")
      const [notice] = await sql<
        { metadata: Record<string, unknown>; required_scopes: string[] }[]
      >`
        SELECT metadata, required_scopes FROM kernel.messages
         WHERE thread_id = ${room}::uuid AND metadata->>'type' = 'approval-result'`
      if (!notice) throw new Error("no approval-result notice")
      return { notice, id }
    }

    const off = await approvedIn([listedId], "AG-2026-130")
    const offText = String(off.notice.metadata.result)
    expect(offText).not.toContain("AG-2026-130")
    expect(offText).not.toContain("Terms AG-2026-130")
    expect(offText).toContain("Do not run it again")
    expect(off.notice.required_scopes.some((s) => s.startsWith("restricted:"))).toBe(false)

    const on = await approvedIn([listedId, bystanderId], "AG-2026-131")
    expect(String(on.notice.metadata.result)).toContain("AG-2026-131")
    expect(on.notice.required_scopes).toContain(restrictedScope("agreements", "agreement", on.id))
  })

  it("a contact read in the room lists no closed agreement someone there is off the list of", async () => {
    const contactId = await minimal.contact(orgId, "linked-terms@example.test", {
      name: "Linked Terms",
    })
    await withPrivilegedDb(orgId, "test:linked-agreements", async (tx) => {
      for (const [number, access] of [
        ["AG-2026-140", "none"],
        ["AG-2026-141", "editor"],
      ] as const) {
        const id = crypto.randomUUID()
        await insertAppRow(tx, "agreements", "agreements", {
          org_id: orgId,
          id,
          number,
          kind: "nda",
          title: `Linked ${number}`,
          status: "signed",
          signed_at: new Date().toISOString(),
          contact_id: contactId,
          org_access: access,
        })
        if (access === "none") {
          await insertAppRow(tx, "agreements", "agreement_shares", {
            org_id: orgId,
            agreement_id: id,
            user_id: listedId,
            role: "editor",
          })
        }
      }
    })
    const actor = await held(listedId)
    const room = await minimal.thread(orgId, listedId, { title: "Linked terms" })
    const read = (people: string[]) =>
      turn(listedId, room, () => readLinkedRecords({ orgId, actor, contactId }), {
        roomPeople: people,
      }).then((r) => JSON.stringify(r))
    const mixed = await read([listedId, bystanderId])
    expect(mixed).toContain("AG-2026-141")
    expect(mixed).not.toContain("AG-2026-140")
    const listed = await read([listedId])
    expect(listed).toContain("AG-2026-140")
  })

  it("the stamp of a parked send names the record it is about", async () => {
    const pending = { status: "pending_approval", approval_id: crypto.randomUUID() }
    const decl = (tool: string) => {
      const entry = toolRegistry.get([orgId, "agreements", tool])
      if (!entry?.restrictedRows) throw new Error(`${tool} declares no restricted rows`)
      return entry.restrictedRows
    }
    // A change request names its parent in its arguments, before the change request exists.
    expect(
      await restrictedStampOf(orgId, decl("change_request_send"), pending, {
        parent_agreement_id: closedId,
      }),
    ).toEqual([scope])
    // A parked send, reminder or new link names the agreement in its result.
    for (const tool of ["agreement_send", "agreement_reminder_send", "agreement_new_link"]) {
      expect(
        await restrictedStampOf(orgId, decl(tool), { ...pending, agreement: { id: closedId } }, {}),
      ).toEqual([scope])
    }
  })

  it("a read of an install nobody vouched for (its readOnly dropped) is held back all the same", async () => {
    // Unvouched (a boot that could not check the install), runtime.ts registers it without
    // `readOnly`: the same entry, that flag dropped.
    const key: [string, string, string] = [orgId, "agreements", "agreement_get"]
    const vouched = toolRegistry.get(key)
    if (!vouched) throw new Error("agreement_get is not registered")
    expect(vouched.readOnly).toBe(true)
    const { readOnly: _dropped, ...unvouched } = vouched
    toolRegistry.set(key, unvouched)
    try {
      const { out, frame } = await inRoom(async (call, _taint, frame) => ({
        out: await call("agreements:agreement_get", { id: closedId }),
        frame,
      }))
      const text = JSON.stringify(out)
      expect(text).not.toContain("Closed supplier terms")
      expect(text).not.toContain("AG-2026-101")
      expect(out.data?.done).toBe(true)
      expect(String(out.data?.resultWithheld)).toContain("Do not run it again")
      expect(text).not.toContain("Retry")
      expect(frame.withheld).toEqual(["agreements:agreements:read"])
    } finally {
      toolRegistry.set(key, vouched)
    }
  })

  it("a write on a record someone there is off the list of stands, reported done without the record", async () => {
    const id = await closedAgreement("AG-2026-104", "Before the room write", [listedId])
    const { out, frame, taint } = await inRoom(async (call, taint, frame) => ({
      out: await call("agreements:agreement_update", { id, title: "After the room write" }),
      frame,
      taint: taint(),
    }))
    const text = JSON.stringify(out)
    expect(out.error).toBeUndefined()
    expect(out.blocked).toBeUndefined()
    expect(out.data?.done).toBe(true)
    expect(text).not.toContain("AG-2026-104")
    expect(text).not.toContain("After the room write")
    expect(text).not.toContain("Retry")
    expect(String(out.data?.resultWithheld)).toContain("reader list")
    expect(frame.withheld).toEqual(["agreements:agreements:read"])
    expect(taint).not.toContain(restrictedScope("agreements", "agreement", id))
    const [row] = await sql<{ title: string }[]>`
      SELECT title FROM app_agreements.agreements WHERE id = ${id}::uuid`
    expect(row?.title).toBe("After the room write")
  })

  it("an earlier turn that read the record leaves the history once someone off its list is in the room", async () => {
    const earlier = { id: "m1", requiredScopes: [scope], metadata: {} }
    const plain = { id: "m2", requiredScopes: ["agreements:agreements:read"], metadata: {} }
    const mixed = await withoutRoomWithheldResourceReads(
      orgId,
      [earlier, plain],
      [listedId, bystanderId],
    )
    expect(mixed.map((r) => r.id)).toEqual(["m2"])
    const listed = await withoutRoomWithheldResourceReads(orgId, [earlier, plain], [listedId])
    expect(listed.map((r) => r.id)).toEqual(["m1", "m2"])
  })

  it("the reason given is the record's reader list, never missing access", async () => {
    const actor = await held(listedId)
    const hint = await roomWithheldHint({
      orgId,
      requesterId: listedId,
      actorScopes: actor.scopes,
      missing: ["agreements:agreements:read"],
      frame: { roomPeople: [listedId, bystanderId], withheld: ["agreements:agreements:read"] },
    })
    expect(hint?.basis).toBe("record_readers")
    const sentence = roomWithheldSentence(hint as NonNullable<typeof hint>)
    expect(sentence).toContain("not on its reader list")
    expect(sentence).not.toContain("do not")
    expect(sentence).toContain("direct conversation")
  })
})

describe("a write on a restricted agreement stamps the turn too", () => {
  it("a save on the agreement by a person on the list adds its restricted scope, as a read does", async () => {
    const dm = await minimal.agentDm(orgId, listedId)
    await turn(listedId, dm, async (call, taint) => {
      const out = await call("agreements:agreement_update", { id: closedId })
      expect(JSON.stringify(out)).toContain("AG-2026-101")
      expect(taint()).toContain(scope)
    })
  })
})

describe("what the turn writes next stays with the list", () => {
  it("a summary posted into a thread with an admin off the list parks, owner-routed to the person who asked", async () => {
    const dm = await minimal.agentDm(orgId, listedId)
    const room = await minimal.thread(orgId, listedId, {
      title: "Suppliers",
      participantIds: [adminId],
    })
    const out = await turn(listedId, dm, async (call) => {
      await call("agreements:agreements_search", {})
      return call("kernel:threads_reply", { threadId: room, content: "Terms summary (mixed-case)" })
    })
    expect("data" in out).toBe(false)
    expect(await postedIn(room, "mixed-case")).toBe(0)
    const approvalId = out.blocked?.approvalRequestId as string | undefined
    expect(typeof approvalId).toBe("string")
    const [row] = await sql<{ resource_owner_id: string | null; requested_by: string }[]>`
      SELECT resource_owner_id, requested_by FROM kernel.approval_requests WHERE id = ${approvalId as string}::uuid`
    expect(row?.resource_owner_id).toBe(listedId)
  })

  it("the same summary in the person's own direct messages runs, and is read by the list only", async () => {
    const dm = await minimal.agentDm(orgId, listedId)
    const own = await minimal.thread(orgId, listedId, { title: "My notes" })
    const out = await turn(listedId, dm, async (call) => {
      await call("agreements:agreements_search", {})
      return call("kernel:threads_reply", { threadId: own, content: "Terms summary (dm-case)" })
    })
    expect(out.error).toBeUndefined()
    expect(out.blocked).toBeUndefined()
    expect(await postedIn(own, "dm-case")).toBe(1)
    const [row] = await sql<{ required_scopes: string[]; disclosure_list: string[] | null }[]>`
      SELECT required_scopes, disclosure_list FROM kernel.messages
       WHERE thread_id = ${own}::uuid AND content LIKE '%dm-case%'`
    expect(row?.required_scopes).toContain(scope)
    expect(row?.disclosure_list).toEqual([listedId])
    expect(await readable(listedId, own, "dm-case")).toBe(1)
  })

  it("an admin holding every scope, in the conversation but off the list, reads no such message", async () => {
    const room = await minimal.thread(orgId, listedId, {
      title: "Suppliers again",
      participantIds: [adminId],
    })
    const actor = await held(listedId)
    await withRlsContext(actor, (tx) =>
      sendMessage(
        tx as never,
        {
          orgId,
          userId: listedId,
          threadId: room,
          content: "Restricted note (stamped-case)",
          authorType: "user",
          requiredScopes: [scope],
        } as never,
      ),
    )
    expect(await postedIn(room, "stamped-case")).toBe(1)
    expect(await readable(adminId, room, "stamped-case")).toBe(0)
    expect(await readable(listedId, room, "stamped-case")).toBe(1)
  })

  it("the approval audience judges a restricted scope by the list, never by a grant", async () => {
    expect(
      await taintApprovalAudienceGapDetail({
        orgId,
        requesterUserId: listedId,
        requesterScopes: ["*"],
        taintScopes: [scope],
      }),
    ).toBeNull()
    const gap = await taintApprovalAudienceGapDetail({
      orgId,
      requesterUserId: adminId,
      requesterScopes: ["*"],
      taintScopes: [scope],
    })
    expect(gap?.audience).toBe("requester")
    expect(gap?.missingScopes).toEqual([scope])
    // A member who holds nothing is no more on the list than the admin.
    const member = await taintApprovalAudienceGapDetail({
      orgId,
      requesterUserId: memberId,
      requesterScopes: [],
      taintScopes: [scope],
    })
    expect(member?.audience).toBe("requester")
  })

  it("once the agreement is open again its scope asks nothing of anyone", async () => {
    await withPrivilegedDb(orgId, "test:reopen", (tx) =>
      tx.execute(
        dsql`UPDATE app_agreements.agreements SET org_access = 'viewer' WHERE id = ${closedId}::uuid` as never,
      ),
    )
    try {
      expect(
        await taintApprovalAudienceGapDetail({
          orgId,
          requesterUserId: adminId,
          requesterScopes: ["*"],
          taintScopes: [scope],
        }),
      ).toBeNull()
    } finally {
      await withPrivilegedDb(orgId, "test:reclose", (tx) =>
        tx.execute(
          dsql`UPDATE app_agreements.agreements SET org_access = 'none' WHERE id = ${closedId}::uuid` as never,
        ),
      )
    }
  })
})

describe("a task written after a restricted read stays with the list", () => {
  let projectId = ""

  beforeAll(async () => {
    const dm = await minimal.agentDm(orgId, listedId)
    const out = await turn(listedId, dm, (call) =>
      call("projects:createProject", { name: "Supplier follow-ups" }),
    )
    projectId = String(out.data?.project?.id ?? out.data?.id ?? "")
    expect(projectId).not.toBe("")
  })

  async function tasksTitled(title: string): Promise<number> {
    const [row] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM app_projects.tasks
       WHERE org_id = ${orgId}::uuid AND title = ${title}`
    return row?.n ?? 0
  }

  it("a task titled from a closed agreement parks for the person who asked, and no task is written", async () => {
    const dm = await minimal.agentDm(orgId, listedId)
    const out = await turn(listedId, dm, async (call, taint) => {
      await call("agreements:agreement_get", { id: closedId })
      expect(taint()).toContain(scope)
      return call("projects:create", { title: "Chase: Closed supplier terms", projectId })
    })
    expect(out.data).toBeUndefined()
    expect(await tasksTitled("Chase: Closed supplier terms")).toBe(0)
    const approvalId = out.blocked?.approvalRequestId as string | undefined
    expect(typeof approvalId).toBe("string")
    const [row] = await sql<
      { resource_owner_id: string | null; status: string; summary: unknown }[]
    >`SELECT resource_owner_id, status, summary FROM kernel.approval_requests
       WHERE id = ${approvalId as string}::uuid`
    expect(row?.status).toBe("pending")
    expect(row?.resource_owner_id).toBe(listedId)
    // The card says approving shares it, in the app's words, never a table name.
    const card = JSON.stringify(row?.summary ?? "")
    expect(card).toContain("approving shares it with them")
    expect(card).toContain("agreements data")
    expect(card).not.toContain("app_projects")
    expect(card).not.toContain("restricted")
    // The same line rides on its own, so a card shows it on its face.
    expect((row?.summary as { consent?: string } | null)?.consent).toContain(
      "approving shares it with them",
    )
  })

  it("the same task after reading an agreement open to the organization runs", async () => {
    const dm = await minimal.agentDm(orgId, listedId)
    const out = await turn(listedId, dm, async (call, taint) => {
      await call("agreements:agreement_get", { id: openId })
      expect(taint().some((s) => s.startsWith("restricted:"))).toBe(false)
      return call("projects:create", { title: "Chase: Open supplier terms", projectId })
    })
    expect(out.error).toBeUndefined()
    expect(out.blocked).toBeUndefined()
    expect(await tasksTitled("Chase: Open supplier terms")).toBe(1)
  })
})

describe("sharing a restricted agreement with someone who cannot open the app", () => {
  it("the share is saved and its result names who cannot open it yet; a later save without a change says nothing", async () => {
    const sharedId = crypto.randomUUID()
    await withPrivilegedDb(orgId, "test:share-notice", (tx) =>
      Promise.all([
        insertAppRow(tx, "agreements", "agreements", {
          org_id: orgId,
          id: sharedId,
          number: "AG-2026-103",
          kind: "nda",
          title: "Shared supplier terms",
          org_access: "none",
        }),
        insertAppRow(tx, "agreements", "agreement_shares", {
          org_id: orgId,
          agreement_id: sharedId,
          user_id: listedId,
          role: "editor",
        }),
      ]),
    )
    const outsider = await minimal.person(orgId, { role: "member", name: "Noor Haddad" })
    const perms = await held(outsider.id)
    expect(perms.scopes.some((s) => s === "*" || s.startsWith("agreements:"))).toBe(false)
    const dm = await minimal.agentDm(orgId, listedId)
    const shares = [
      { user_id: listedId, role: "editor" },
      { user_id: outsider.id, role: "viewer" },
    ]
    const out = await turn(listedId, dm, (call) =>
      call("agreements:agreement_update", { id: sharedId, org_access: "none", shares }),
    )
    expect(out.error).toBeUndefined()
    const notice = String(out.data?.access_notice ?? "")
    expect(notice).toContain("Noor Haddad")
    expect(notice).toContain("cannot open it yet")
    expect(notice).toContain("agreements")
    // The share stands.
    const [row] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM app_agreements.agreement_shares
       WHERE agreement_id = ${sharedId}::uuid AND user_id = ${outsider.id}::uuid AND removed_at IS NULL`
    expect(row?.n).toBe(1)
    // Saving the same list again adds nobody, so it says nothing.
    const again = await turn(listedId, dm, (call) =>
      call("agreements:agreement_update", { id: sharedId, org_access: "none", shares }),
    )
    expect(again.data?.access_notice).toBeUndefined()
  })
})

describe("what is derived from a restricted agreement follows its list", () => {
  const signed = () => ({
    app: "agreements",
    entity: "agreement",
    action: "signed",
    orgId,
    entityId: closedId,
    data: { number: "AG-2026-101" },
  })

  it("a routine owned off the list gets no tick from its events; one owned on the list does", async () => {
    expect(await ownerCanSeeEventEntity(await held(adminId), signed())).toBe(false)
    expect(await ownerCanSeeEventEntity(await held(listedId), signed())).toBe(true)
    // An evidence event names the agreement beside its version id.
    const mismatch = {
      app: "agreements",
      entity: "evidence",
      action: "mismatch",
      orgId,
      entityId: crypto.randomUUID(),
      data: { agreement_id: closedId },
    }
    expect(await ownerCanSeeEventEntity(await held(adminId), mismatch)).toBe(false)
    expect(await ownerCanSeeEventEntity(await held(listedId), mismatch)).toBe(true)
    // An open agreement ticks for any owner who reads agreements.
    expect(
      await ownerCanSeeEventEntity(await held(adminId), { ...signed(), entityId: openId }),
    ).toBe(true)
  })

  it("its attention and notifications reach the people on its list only, whatever the recipient kind", async () => {
    const everyone = [listedId, adminId, memberId]
    expect(await keepRestrictedReaders(orgId, signed(), everyone)).toEqual([listedId])
    expect(await keepRestrictedReaders(orgId, { ...signed(), entityId: openId }, everyone)).toEqual(
      everyone,
    )
    expect(
      await keepRestrictedReaders(
        orgId,
        { app: "projects", entity: "task", entityId: closedId },
        everyone,
      ),
    ).toEqual(everyone)
  })

  it("an access change narrows the record's client actions to the list and drops an ex-reader from its discussion", async () => {
    const versionId = crypto.randomUUID()
    await withPrivilegedDb(orgId, "test:closed-version", (tx) =>
      insertAppRow(tx, "agreements", "agreement_versions", {
        org_id: orgId,
        id: versionId,
        agreement_id: closedId,
        number: 1,
        frozen_at: new Date().toISOString(),
      }),
    )
    const actionId = await insertClientAction(
      { orgId, clientA: { email: "signer@maison-roux.example", name: "Signer" } } as never,
      { company_id: null, target_id: versionId },
    )
    const discussion = await minimal.thread(orgId, listedId, {
      title: "Agreement discussion",
      participantIds: [adminId],
    })
    await sql`UPDATE kernel.threads SET handle = ${`entity:agreements:agreement:${closedId}`}
               WHERE id = ${discussion}::uuid`
    const followed = await followRestrictedAccess({
      app: "agreements",
      entity: "agreement",
      action: "access_changed",
      orgId,
      entityId: closedId,
      actorId: listedId,
      data: { org_access: "none", visible_to: [listedId], version_ids: [versionId] },
    })
    expect(followed).toBe(true)
    const [action] = await sql<{ visible_to: string[] | null }[]>`
      SELECT visible_to FROM kernel.client_actions WHERE id = ${actionId}::uuid`
    expect(action?.visible_to).toEqual([listedId])
    const seats = await sql<{ user_id: string }[]>`
      SELECT user_id::text AS user_id FROM kernel.thread_participants
       WHERE thread_id = ${discussion}::uuid AND user_id IS NOT NULL`
    expect(seats.map((r) => r.user_id)).toEqual([listedId])
    // Open again: the client actions are no longer narrowed. The follow reads the stored list.
    const setAccess = (access: string) =>
      withPrivilegedDb(orgId, "test:access", (tx) =>
        tx.execute(
          dsql`UPDATE app_agreements.agreements SET org_access = ${access} WHERE id = ${closedId}::uuid` as never,
        ),
      )
    await setAccess("editor")
    await followRestrictedAccess({
      app: "agreements",
      entity: "agreement",
      action: "access_changed",
      orgId,
      entityId: closedId,
      actorId: listedId,
      data: { org_access: "editor", visible_to: null, version_ids: [versionId] },
    })
    const [reopened] = await sql<{ visible_to: string[] | null }[]>`
      SELECT visible_to FROM kernel.client_actions WHERE id = ${actionId}::uuid`
    expect(reopened?.visible_to).toBeNull()
    await setAccess("none")
  })

  it("closing the record withdraws a pending card of someone off the list, and makes the list member's card theirs alone", async () => {
    const park = async (requestedBy: string, title: string) =>
      createApprovalRequestInBundle({
        orgId,
        threadId: await minimal.agentDm(orgId, requestedBy),
        toolName: "agreements:agreement_update",
        toolParams: { id: openId, title },
        requestedBy,
        summary: { kind: "agreements:agreement_update", title, lines: [] } as never,
        appName: "agreements",
        toolShortName: "agreement_update",
        requesterCanApprove: true,
        stepBundleId: null,
      })
    const offId = await park(adminId, "Renamed by someone off the list")
    const onId = await park(listedId, "Renamed by someone on the list")
    expect(typeof offId).toBe("string")
    expect(typeof onId).toBe("string")
    // The list closes on the person on it: the follow reads the stored list.
    await withPrivilegedDb(orgId, "test:close-open", async (tx) => {
      await tx.execute(
        dsql`UPDATE app_agreements.agreements SET org_access = 'none' WHERE id = ${openId}::uuid` as never,
      )
      await insertAppRow(tx, "agreements", "agreement_shares", {
        org_id: orgId,
        agreement_id: openId,
        user_id: listedId,
        role: "editor",
      })
    })
    await followRestrictedAccess({
      app: "agreements",
      entity: "agreement",
      action: "access_changed",
      orgId,
      entityId: openId,
      actorId: listedId,
      data: { org_access: "none", visible_to: [listedId], version_ids: [] },
    })
    const rows = await sql<{ id: string; status: string; resource_owner_id: string | null }[]>`
      SELECT id::text AS id, status, resource_owner_id::text AS resource_owner_id
        FROM kernel.approval_requests WHERE id IN (${offId as string}::uuid, ${onId as string}::uuid)`
    const byId = new Map(rows.map((r) => [r.id, r]))
    expect(byId.get(offId as string)?.status).toBe("cancelled")
    expect(byId.get(onId as string)?.status).toBe("pending")
    expect(byId.get(onId as string)?.resource_owner_id).toBe(listedId)
    // The list gets one Home line that the requests went away, naming nothing of the record.
    const lines = await sql<{ payload: { action: string; data: Record<string, unknown> } }[]>`
      SELECT payload FROM kernel.pending_events
       WHERE org_id = ${orgId}::uuid AND payload->>'entity' = 'restricted_record'
         AND payload->>'entityId' = ${openId}`
    expect(lines.map((l) => [l.payload.action, l.payload.data])).toEqual([
      ["requests_withdrawn", { targetUserIds: [listedId], count: 1 }],
    ])
    const home = kernelTranslations.find((t) => t.event === "restricted_record:requests_withdrawn")
    expect(home?.summary).toBe(RESTRICTED_REQUESTS_WITHDRAWN)
    expect(home?.recipients).toEqual({ kind: "participants", path: "data.targetUserIds" })
  })
})

describe("a write gated on its own, after a restricted read, keeps its deciding scope", () => {
  let lacksApprove = ""
  let holdsApprove = ""
  let listAdmin = ""
  let soloId = ""
  let voidableId = ""
  let voidScope = ""
  let taskId = ""

  async function decider(userId: string, approvalId: string): Promise<boolean> {
    const [row] = await sql<
      {
        tool_name: string
        approve_scope: string | null
        resource_owner_id: string | null
        requested_by: string
        notify_user_ids: string[] | null
        metadata: Record<string, unknown> | null
        dimension_constraint: { key: string; values: string[] } | null
      }[]
    >`SELECT tool_name, approve_scope, resource_owner_id::text AS resource_owner_id,
             requested_by::text AS requested_by, notify_user_ids::text[] AS notify_user_ids,
             metadata, dimension_constraint
        FROM kernel.approval_requests WHERE id = ${approvalId}::uuid`
    if (!row) throw new Error(`no approval ${approvalId}`)
    return withPrivilegedDb(orgId, "test:may-decide", (tx) =>
      mayDecideApproval({ orgId, userId, row, sharedSurface: false, tx: tx as never }),
    )
  }

  async function parkedBy(userId: string): Promise<number> {
    const [row] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM kernel.approval_requests
       WHERE org_id = ${orgId}::uuid AND requested_by = ${userId}::uuid
         AND tool_name = 'projects:delete'`
    return row?.n ?? 0
  }

  beforeAll(async () => {
    lacksApprove = (await minimal.person(orgId, { role: "member", name: "Ines Moreau" })).id
    holdsApprove = (await minimal.person(orgId, { role: "member", name: "Tomas Berg" })).id
    listAdmin = (await minimal.person(orgId, { role: "admin", name: "Lena Vogt" })).id
    for (const who of [lacksApprove, holdsApprove]) {
      await minimal.grantScope(who, "agreements:agreements:read")
      await minimal.grantScope(who, "projects:projects:read")
      await minimal.grantScope(who, "projects:tasks:read")
      await minimal.grantScope(who, "projects:tasks:write")
    }
    await minimal.grantScope(holdsApprove, "projects:approve")
    voidableId = crypto.randomUUID()
    await withPrivilegedDb(orgId, "test:voidable", async (tx) => {
      await insertAppRow(tx, "agreements", "agreements", {
        org_id: orgId,
        id: voidableId,
        number: "AG-2026-110",
        kind: "nda",
        title: "Closed distributor terms",
        org_access: "none",
      })
      for (const who of [lacksApprove, holdsApprove, listAdmin]) {
        await insertAppRow(tx, "agreements", "agreement_shares", {
          org_id: orgId,
          agreement_id: voidableId,
          user_id: who,
          role: "editor",
        })
      }
      // A record only the member without the approve scope may read: no approver reads it.
      soloId = crypto.randomUUID()
      await insertAppRow(tx, "agreements", "agreements", {
        org_id: orgId,
        id: soloId,
        number: "AG-2026-111",
        kind: "nda",
        title: "Closed reseller terms",
        org_access: "none",
      })
      await insertAppRow(tx, "agreements", "agreement_shares", {
        org_id: orgId,
        agreement_id: soloId,
        user_id: lacksApprove,
        role: "editor",
      })
    })
    voidScope = restrictedScope("agreements", "agreement", voidableId)
    const lacking = await held(lacksApprove)
    expect(lacking.scopes.some((s) => s === "*" || s === "projects:approve")).toBe(false)
    const admin = await held(listAdmin)
    expect(admin.scopes.some((s) => s === "*" || s === "projects:approve")).toBe(true)
    // A task to delete (a gated write: `projects:approve` decides it), made on a clean turn.
    const adminDm = await minimal.agentDm(orgId, listedId)
    taskId = await turn(listedId, adminDm, async (call) => {
      const project = await call("projects:createProject", { name: "Distributor follow-ups" })
      const projectId = String(project.data?.project?.id ?? project.data?.id ?? "")
      const task = await call("projects:create", { title: "Old distributor task", projectId })
      return String(task.data?.task?.id ?? task.data?.id ?? "")
    })
    expect(taskId).not.toBe("")
  }, 120_000)

  it("a member with the write scope only parks it for the approvers who read the record, never for themselves", async () => {
    const dm = await minimal.agentDm(orgId, lacksApprove)
    const out = await turn(lacksApprove, dm, async (call, taint) => {
      await call("agreements:agreement_get", { id: voidableId })
      expect(taint()).toContain(voidScope)
      return call("projects:delete", { taskId })
    })
    expect(out.error).toBeUndefined()
    const approvalId = out.blocked?.approvalRequestId as string | undefined
    expect(typeof approvalId).toBe("string")
    const [row] = await sql<
      {
        resource_owner_id: string | null
        notify_user_ids: string[]
        metadata: Record<string, unknown>
      }[]
    >`
      SELECT resource_owner_id::text AS resource_owner_id, notify_user_ids::text[] AS notify_user_ids,
             metadata
        FROM kernel.approval_requests WHERE id = ${approvalId as string}::uuid`
    expect(row?.resource_owner_id).toBeNull()
    expect(row?.metadata?.taintSources).toEqual({ restricted: [voidScope], resources: [] })
    // Notified: the requester and the approvers on the record's list; never an admin off it.
    expect(row?.notify_user_ids).toContain(listAdmin)
    expect(row?.notify_user_ids).not.toContain(adminId)
    expect(row?.notify_user_ids).not.toContain(listedId)
    expect(await decider(listAdmin, approvalId as string)).toBe(true)
    expect(await decider(lacksApprove, approvalId as string)).toBe(false)
    // Taken off the record's list, the admin may no longer decide it.
    await sql`DELETE FROM app_agreements.agreement_shares
               WHERE agreement_id = ${voidableId}::uuid AND user_id = ${listAdmin}::uuid`
    try {
      expect(await decider(listAdmin, approvalId as string)).toBe(false)
    } finally {
      await withPrivilegedDb(orgId, "test:relist", (tx) =>
        insertAppRow(tx, "agreements", "agreement_shares", {
          org_id: orgId,
          agreement_id: voidableId,
          user_id: listAdmin,
          role: "editor",
        }),
      )
    }
  })

  /** Whether `userId` reads the approval row under row-level security. */
  async function rowVisible(userId: string, approvalId: string): Promise<boolean> {
    const actor = await held(userId)
    return withRlsContext(actor, async (tx) => {
      const rows = (await tx.execute(
        dsql`SELECT id FROM kernel.approval_requests WHERE id = ${approvalId}::uuid`,
      )) as unknown as unknown[]
      return rows.length === 1
    })
  }

  /** What the approvals API shows `userId` of the card: in the pending list, and by its id. */
  async function apiShows(
    userId: string,
    approvalId: string,
  ): Promise<{ listed: boolean; status: number }> {
    const { bearer } = await minimal.sessionOf({ id: userId, orgId })
    const headers = { Authorization: `Bearer ${bearer}` }
    const list = await app.request("/api/approvals?status=pending&decidableByMe=true", { headers })
    expect(list.status).toBe(200)
    const body = (await list.json()) as { data: Array<{ id: string }> }
    const one = await app.request(`/api/approvals/${approvalId}`, { headers })
    return { listed: body.data.some((a) => a.id === approvalId), status: one.status }
  }

  it("an approvals admin off the record's list reads no such card; the deciders on it and the requester do", async () => {
    const dm = await minimal.agentDm(orgId, lacksApprove)
    const out = await turn(lacksApprove, dm, async (call) => {
      await call("agreements:agreement_get", { id: voidableId })
      return call("projects:delete", { taskId })
    })
    const approvalId = out.blocked?.approvalRequestId as string
    expect(typeof approvalId).toBe("string")
    // The admin holds every scope (approvals admin included) but is not on the record's list.
    expect(await rowVisible(adminId, approvalId)).toBe(false)
    expect(await apiShows(adminId, approvalId)).toEqual({ listed: false, status: 404 })
    // The decider admin on the list, and the requester, read it.
    expect(await rowVisible(listAdmin, approvalId)).toBe(true)
    expect(await apiShows(listAdmin, approvalId)).toEqual({ listed: true, status: 200 })
    expect(await rowVisible(lacksApprove, approvalId)).toBe(true)
    // Taken off the record's list, the decider no longer reads the card either.
    await sql`DELETE FROM app_agreements.agreement_shares
               WHERE agreement_id = ${voidableId}::uuid AND user_id = ${listAdmin}::uuid`
    try {
      expect(await rowVisible(listAdmin, approvalId)).toBe(false)
      expect(await apiShows(listAdmin, approvalId)).toEqual({ listed: false, status: 404 })
    } finally {
      await withPrivilegedDb(orgId, "test:relist", (tx) =>
        insertAppRow(tx, "agreements", "agreement_shares", {
          org_id: orgId,
          agreement_id: voidableId,
          user_id: listAdmin,
          role: "editor",
        }),
      )
    }
  })

  it("the same write after no restricted read stays readable by an approvals admin", async () => {
    // A task of its own: the same pending delete would be the waiting tainted card again.
    const otherTask = await turn(listedId, await minimal.agentDm(orgId, listedId), async (call) => {
      const project = await call("projects:createProject", { name: "Reseller follow-ups" })
      const projectId = String(project.data?.project?.id ?? project.data?.id ?? "")
      const task = await call("projects:create", { title: "Old reseller task", projectId })
      return String(task.data?.task?.id ?? task.data?.id ?? "")
    })
    const dm = await minimal.agentDm(orgId, lacksApprove)
    const out = await turn(lacksApprove, dm, (call) =>
      call("projects:delete", { taskId: otherTask }),
    )
    const approvalId = out.blocked?.approvalRequestId as string
    expect(typeof approvalId).toBe("string")
    const [row] = await sql<{ metadata: Record<string, unknown> | null }[]>`
      SELECT metadata FROM kernel.approval_requests WHERE id = ${approvalId}::uuid`
    expect(row?.metadata?.taintSources).toBeUndefined()
    expect(await rowVisible(adminId, approvalId)).toBe(true)
    expect(await apiShows(adminId, approvalId)).toEqual({ listed: true, status: 200 })
  })

  it("when no approver may read the record, nothing parks and the requester is told who must approve", async () => {
    const dm = await minimal.agentDm(orgId, lacksApprove)
    const before = await parkedBy(lacksApprove)
    const out = await turn(lacksApprove, dm, async (call) => {
      await call("agreements:agreement_get", { id: soloId })
      return call("projects:delete", { taskId })
    })
    expect(out.data).toBeUndefined()
    expect(out.blocked).toBeUndefined()
    expect(out.error?.code).toBe("E_SCOPE_TAINT_BLOCKED")
    expect(String(out.error?.message)).toContain("projects:approve")
    expect(String(out.error?.message)).toContain("kernel__request_scope")
    expect(await parkedBy(lacksApprove)).toBe(before)
  })

  it("a member on the list holding the approve scope may decide their own card, on live grants", async () => {
    const dm = await minimal.agentDm(orgId, holdsApprove)
    const out = await turn(holdsApprove, dm, async (call) => {
      await call("agreements:agreement_get", { id: voidableId })
      return call("projects:delete", { taskId })
    })
    const approvalId = out.blocked?.approvalRequestId as string | undefined
    expect(typeof approvalId).toBe("string")
    const [row] = await sql<
      { resource_owner_id: string | null; metadata: Record<string, unknown> }[]
    >`
      SELECT resource_owner_id::text AS resource_owner_id, metadata
        FROM kernel.approval_requests WHERE id = ${approvalId as string}::uuid`
    expect(row?.resource_owner_id).toBeNull()
    expect(row?.metadata?.requesterDecidesAlone).toBeUndefined()
    expect(await decider(holdsApprove, approvalId as string)).toBe(true)
    // The same card, once the approve scope is gone, is no longer theirs to decide.
    await minimal.revokeScope(holdsApprove, "projects:approve")
    try {
      expect(await decider(holdsApprove, approvalId as string)).toBe(false)
    } finally {
      await minimal.grantScope(holdsApprove, "projects:approve")
    }
  })

  it("an ungated write parked only for the read still goes to the requester alone, without the approve scope", async () => {
    const dm = await minimal.agentDm(orgId, lacksApprove)
    const room = await minimal.thread(orgId, lacksApprove, {
      title: "Distributors",
      participantIds: [adminId],
    })
    const out = await turn(lacksApprove, dm, async (call) => {
      await call("agreements:agreement_get", { id: voidableId })
      return call("kernel:threads_reply", { threadId: room, content: "Distributor note (g6-case)" })
    })
    expect(await postedIn(room, "g6-case")).toBe(0)
    const approvalId = out.blocked?.approvalRequestId as string | undefined
    expect(typeof approvalId).toBe("string")
    const [row] = await sql<
      { resource_owner_id: string | null; metadata: Record<string, unknown> }[]
    >`
      SELECT resource_owner_id::text AS resource_owner_id, metadata
        FROM kernel.approval_requests WHERE id = ${approvalId as string}::uuid`
    expect(row?.resource_owner_id).toBe(lacksApprove)
    expect(row?.metadata?.requesterDecidesAlone).toBe(true)
    expect(await decider(lacksApprove, approvalId as string)).toBe(true)
  })
})
