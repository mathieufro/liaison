// SPDX-License-Identifier: FSL-1.1-ALv2
//
// WHO A TAINTED GATED WRITE'S APPROVAL WOULD BE SHOWN TO (scope-taint.ts, consequence 2).
//
// A gated call on a tainted turn does not execute: it parks an approval whose payload carries
// what the turn read. That approval is itself a place the data lands, so it may be staged only
// when everyone it surfaces to holds every scope the turn read:
//
//   - the REQUESTER, who watches and may withdraw it (and whose DM is the common case);
//   - every HUMAN MEMBER of the conversation it surfaces in, where its card is posted;
//   - the APPROVERS it is routed to. That third set is not judged here: it is NARROWED at
//     creation (`createApprovalRequest`) to the approvers holding every scope, so it never
//     widens the audience.
//
// The room members come from the same resolver the room floor uses (`resolveRoomFloor`), so
// "who is in this conversation" has one answer. A thread the resolver cannot place (missing,
// a hidden sub-run thread) fails CLOSED: the write is refused as before.

import { and, eq, inArray, isNotNull, sql } from "drizzle-orm"
import { extractRows, type PrivilegedDb } from "~/db"
import { withPrivilegedDb, withPrivilegedReadReusingHeld } from "~/db/privileged"
import { resourceGrants, threadParticipants, userRoles, users } from "~/db/schema/kernel"
import { schemaRef } from "~/db/schema-ref"
import { quoteIdent } from "~/lib/sql-utils"
import { currentRunContext } from "~/modules/agent/runtime/run-context"
import { resolveRoomFloor } from "~/modules/agent/scopes/room-floor"
import { isScopeCovered } from "~/modules/agent/scopes/scope-coverage"
import { UNKNOWN_TURN_TAINT } from "~/modules/agent/scopes/scope-taint"
import { readerScopesOf } from "~/modules/agent/scopes/taint-read-scopes"
import { appScopeAliasProviders } from "~/modules/apps/runtime-helpers"
import { hasScope, loadEffectivePermissions } from "~/modules/permissions/permissions"
import {
  isRestrictedScope,
  restrictedAsReadScopes,
  restrictedScope,
} from "~/modules/permissions/restricted-scope"
import { SHAREABLE_RESOURCES } from "~/modules/sharing/service"

/**
 * The lists behind the restricted scopes of a taint (`restricted:<app>.<entity>:<id>`): the ids
 * of the people who may read that record, or null when the record is no longer restricted (the
 * scope then asks nothing of anyone). A record that cannot be found has an empty list.
 */
export type RestrictedLists = ReadonlyMap<string, ReadonlySet<string> | null>

/** Who is judged, for the restricted scopes of a taint: their id and the resolved lists. */
export interface RestrictedReader {
  userId: string
  lists: RestrictedLists
}

const NO_LISTS: RestrictedLists = new Map()

/**
 * Reads the list of each restricted scope in `taintScopes` through the one SECURITY DEFINER
 * function (`kernel.restricted_readers`). No restricted scope, no query. A failed lookup throws:
 * every caller judges inside its own fail-closed catch.
 */
export async function restrictedListsFor(
  orgId: string,
  taintScopes: readonly string[],
): Promise<RestrictedLists> {
  const wanted = [...new Set(taintScopes.filter(isRestrictedScope))]
  if (wanted.length === 0) return NO_LISTS
  // A read: from inside a privileged write (an approved call's notice) it reuses that slot.
  return withPrivilegedReadReusingHeld(orgId, "restricted-scope-lists", (db) =>
    restrictedListsOn(db, orgId, wanted),
  )
}

/** `restrictedListsFor` on a transaction the caller already holds. */
async function restrictedListsOn(
  db: PrivilegedDb,
  orgId: string,
  taintScopes: readonly string[],
): Promise<RestrictedLists> {
  const wanted = [...new Set(taintScopes.filter(isRestrictedScope))]
  if (wanted.length === 0) return NO_LISTS
  // One statement for every record, however many a result or a history holds. The column is
  // the record's restricted scope (`restricted:<kind>:<id>`), never a tool's scopes.
  const rows = extractRows<{ record_scope: string; readers: string[] | null }>(
    await db.execute(
      sql`SELECT w.record_scope, ${sql.raw(quoteIdent(schemaRef("kernel")))}.restricted_readers(${orgId}::uuid, w.record_scope) AS readers
            FROM unnest(ARRAY[${sql.join(
              wanted.map((scope) => sql`${scope}`),
              sql`, `,
            )}]::text[]) AS w(record_scope)`,
    ),
  )
  const out = new Map<string, ReadonlySet<string> | null>()
  for (const row of rows) {
    out.set(String(row.record_scope), row.readers == null ? null : new Set(row.readers.map(String)))
  }
  return out
}

/**
 * The restricted scopes among `ids` of one record kind: `restricted:<kind>:<id>` for each whose
 * row is closed to the organization, by the kernel's lookup (`kernel.restricted_among`, 0331),
 * never by the handler or the model.
 */
export async function restrictedAmong(
  orgId: string,
  kind: string,
  ids: readonly string[],
): Promise<string[]> {
  const wanted = [...new Set(ids)]
  if (wanted.length === 0) return []
  const [app, entity] = kind.split(".") as [string, string]
  const rows = await withPrivilegedDb(orgId, "restricted-rows-stamp", async (db) =>
    extractRows<{ ids: string[] | null }>(
      await db.execute(
        sql`SELECT ${sql.raw(quoteIdent(schemaRef("kernel")))}.restricted_among(${orgId}::uuid, ${kind}, ARRAY[${sql.join(
          wanted.map((id) => sql`${id}`),
          sql`, `,
        )}]::text[]) AS ids`,
      ),
    ),
  )
  return (rows[0]?.ids ?? []).map((id) => restrictedScope(app, entity, String(id))).sort()
}

/** Is `scope`, a restricted record's scope, held by this reader? Only through the list. */
function onRestrictedList(scope: string, reader: RestrictedReader | undefined): boolean {
  if (!reader?.userId) return false
  if (!reader.lists.has(scope)) return false
  const list = reader.lists.get(scope)
  return list === null || (list?.has(reader.userId) ?? false)
}

/**
 * True when `grants` cover every scope in `taintScopes`, by the agent-side coverage rule
 * (`isScopeCovered`: `*`, `:*` globs and parents, but an exact-only scope only by its exact
 * grant, as row security checks it). A restricted record's scope is covered by no grant, `*`
 * included: only by the reader's place on that record's list (`reader`, resolved by
 * `restrictedListsFor`). Without a reader it is never held.
 */
export function holdsEveryScope(
  grants: readonly string[],
  taintScopes: readonly string[],
  reader?: RestrictedReader,
): boolean {
  const granted = [...grants]
  return taintScopes.every((scope) =>
    isRestrictedScope(scope) ? onRestrictedList(scope, reader) : isScopeCovered([scope], granted),
  )
}

/**
 * Who a refused write would have disclosed to, for the refusal the model reads: the taint
 * scopes they lack and how many of them lack them (never who). `lacking` is null when it could
 * not be counted (an unknown taint, a failed lookup), which the message says as such.
 */
export type TaintAudienceGap = { missingScopes: string[]; lacking: number | null }

const UNCOUNTED_GAP: TaintAudienceGap = { missingScopes: [], lacking: null }

/** The taint scopes `grants` (and, for restricted ones, the reader's list places) do not cover. */
function missingFrom(
  grants: readonly string[],
  taintScopes: readonly string[],
  reader?: RestrictedReader,
): string[] {
  return taintScopes.filter((scope) => !holdsEveryScope(grants, [scope], reader))
}

/** Accumulates the people lacking scopes into one gap (null while nobody lacks any). */
function gapCollector() {
  const missing = new Set<string>()
  let lacking = 0
  return {
    add(
      grants: readonly string[],
      taintScopes: readonly string[],
      reader?: RestrictedReader,
    ): void {
      const lacks = missingFrom(grants, taintScopes, reader)
      if (lacks.length === 0) return
      lacking += 1
      for (const scope of lacks) missing.add(scope)
    },
    gap(): TaintAudienceGap | null {
      return lacking === 0 ? null : { missingScopes: [...missing].sort(), lacking }
    },
  }
}

/** What is missing and how many members lack it, or null when the approval may be staged. */
export async function taintApprovalAudienceGapDetail(opts: {
  orgId: string
  threadId?: string
  requesterUserId: string
  requesterScopes: readonly string[]
  taintScopes: readonly string[]
}): Promise<({ audience: "requester" | "member" } & TaintAudienceGap) | null> {
  if (opts.taintScopes.some((s) => UNKNOWN_TURN_TAINT.includes(s))) {
    return { audience: "requester", ...UNCOUNTED_GAP }
  }
  // Inside a routine tick the turn's scopes are the ROUTINE's ceiling, while the card goes to
  // the owner, a person: judge that person by their own grants (as rule 6d does), or a routine
  // holding only a write scope could never stage a draft (its taint is the read sibling).
  let requesterScopes: readonly string[] = opts.requesterScopes
  if (currentRunContext()?.routineId && opts.requesterUserId) {
    try {
      const [member] = await loadOrgMemberGrants(opts.orgId, { userIds: [opts.requesterUserId] })
      if (member) requesterScopes = member.scopes
    } catch {
      // Keep the turn's scopes: the stricter answer.
    }
  }
  let lists: RestrictedLists
  try {
    lists = await restrictedListsFor(opts.orgId, opts.taintScopes)
  } catch {
    return { audience: "requester", ...UNCOUNTED_GAP }
  }
  const requesterMissing = missingFrom(requesterScopes, opts.taintScopes, {
    userId: opts.requesterUserId,
    lists,
  })
  if (requesterMissing.length > 0) {
    return { audience: "requester", missingScopes: requesterMissing, lacking: 1 }
  }
  if (!opts.threadId) return null
  const threadId = opts.threadId
  try {
    const floor = await withPrivilegedDb(opts.orgId, "scope-taint-approval-audience", (db) =>
      resolveRoomFloor(db, opts.orgId, threadId, opts.requesterUserId),
    )
    if (floor.kind === "routine_tick") return null
    const collector = gapCollector()
    floor.memberGrants.forEach((grants, i) => {
      collector.add(grants, opts.taintScopes, { userId: floor.memberIds[i] ?? "", lists })
    })
    const gap = collector.gap()
    return gap ? { audience: "member", ...gap } : null
  } catch {
    return { audience: "member", ...UNCOUNTED_GAP }
  }
}

/**
 * The grants under which a declared sink's rows can be READ: `readerScopesOf`, the one
 * statement of the read/write sibling rule (taint-read-scopes.ts). Kept under this name for
 * the sink-readers judgement.
 */
export function sinkReaderScopes(sinkReadScope: string): string[] {
  return readerScopesOf(sinkReadScope)
}

/**
 * THE ONE AUDIENCE RULE FOR A TAINTED WRITE (scope-taint.ts, rule 6). Null when every user of
 * the org who can read what the write lands in (holds any of `readerScopes`) also holds every
 * scope the turn read, else the scopes they lack and how many of them lack them.
 *
 * A reader is judged on the grants the app really runs with: each user's effective grants
 * (`loadEffectivePermissions`: role and direct grants, the resolution the room floor and the
 * token issuer use), widened by the app's own scope aliases (`appScopeAliasProviders`, the
 * aliases the runtime applies before any of the app's handlers runs, so a granular holder of
 * that app who reads an `internal` table through its tools counts as its reader). `app` is the
 * namespace of the first reader scope. Every user of the org counts, whatever their status: a
 * suspended or deactivated account that is reactivated reads the sink as it then stands.
 *
 * What this cannot see, by construction:
 *   - It is POINT IN TIME. A read-scope grant made later (a new role, a new member, an
 *     accepted invitation) exposes rows written before it to someone who did not hold the
 *     turn's scopes; granting a read scope is an admin's disclosure decision.
 *   - It ignores DIMENSION grants and per-row ownership. A sink whose RLS also filters rows by
 *     a dimension or an owner makes some readers see fewer rows than counted here, which only
 *     over-counts readers (refuses more).
 *
 * An unknown taint is held by nobody, and a lookup that fails answers an uncounted gap: the
 * write is refused as before. Cost: one permission load per org user, on a tainted write only.
 */
export async function readersTaintGap(opts: {
  orgId: string
  readerScopes: readonly string[]
  taintScopes: readonly string[]
}): Promise<TaintAudienceGap | null> {
  if (opts.taintScopes.some((s) => UNKNOWN_TURN_TAINT.includes(s))) return UNCOUNTED_GAP
  const app = opts.readerScopes[0]?.split(":")[0] ?? ""
  const alias = appScopeAliasProviders.get(app)
  try {
    return await withPrivilegedDb(opts.orgId, "scope-taint-sink-readers", async (db) => {
      const members = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.orgId, opts.orgId), eq(users.userType, "member")))
      const lists = await restrictedListsFor(opts.orgId, opts.taintScopes)
      const collector = gapCollector()
      for (const member of members) {
        const { scopes } = await loadEffectivePermissions(db, member.id, opts.orgId)
        const asTheAppSeesThem = alias ? alias([...scopes]) : scopes
        const reads = opts.readerScopes.some((scope) => hasScope(scope, asTheAppSeesThem))
        if (reads) collector.add(scopes, opts.taintScopes, { userId: member.id, lists })
      }
      return collector.gap()
    })
  } catch {
    return UNCOUNTED_GAP
  }
}

/**
 * The gap when the ONLY reader of a write is one person (scope-taint.ts, rule 6d): null when
 * that user's own effective grants hold every taint scope. An unknown taint, an unknown user
 * or a failed lookup is held by nobody.
 */
export async function selfReaderTaintGap(opts: {
  orgId: string
  userId: string
  taintScopes: readonly string[]
}): Promise<TaintAudienceGap | null> {
  if (opts.taintScopes.some((s) => UNKNOWN_TURN_TAINT.includes(s))) return UNCOUNTED_GAP
  try {
    const [member] = await loadOrgMemberGrants(opts.orgId, { userIds: [opts.userId] })
    if (!member) return UNCOUNTED_GAP
    const lists = await restrictedListsFor(opts.orgId, opts.taintScopes)
    const collector = gapCollector()
    collector.add(member.scopes, opts.taintScopes, { userId: opts.userId, lists })
    return collector.gap()
  } catch {
    return UNCOUNTED_GAP
  }
}

/**
 * The gap when a write's ONLY readers are the requester and the human participants of the
 * conversation (scope-taint.ts, rule 6e: request_secret, whose row the secret_requests RLS
 * policy shows to exactly them). Read from `thread_participants` whatever the thread's type,
 * like the policy: a personal agent chat a person was added to counts that person too. Null
 * when they all hold every taint scope; an unknown taint, a user who is not found or a failed
 * lookup is held by nobody.
 */
export async function conversationReadersTaintGap(opts: {
  orgId: string
  threadId: string
  requesterUserId: string
  taintScopes: readonly string[]
  /** False: judge the participants other than the requester only (rule 11's post audience). */
  includeRequester?: boolean
}): Promise<TaintAudienceGap | null> {
  if (opts.taintScopes.some((s) => UNKNOWN_TURN_TAINT.includes(s))) return UNCOUNTED_GAP
  try {
    const participants = await withPrivilegedDb(
      opts.orgId,
      "scope-taint-conversation-readers",
      (db) =>
        db
          .select({ userId: threadParticipants.userId })
          .from(threadParticipants)
          .where(
            and(
              eq(threadParticipants.threadId, opts.threadId),
              eq(threadParticipants.orgId, opts.orgId),
              isNotNull(threadParticipants.userId),
            ),
          ),
    )
    const readerIds = [
      ...new Set([
        opts.requesterUserId,
        ...participants.flatMap((p) => (p.userId === null ? [] : [p.userId])),
      ]),
    ].filter((u) => opts.includeRequester !== false || u !== opts.requesterUserId)
    if (readerIds.length === 0) return null
    const members = await loadOrgMemberGrants(opts.orgId, { userIds: readerIds })
    if (members.length !== readerIds.length) return UNCOUNTED_GAP
    const lists = await restrictedListsFor(opts.orgId, opts.taintScopes)
    const collector = gapCollector()
    for (const member of members)
      collector.add(member.scopes, opts.taintScopes, { userId: member.id, lists })
    return collector.gap()
  } catch {
    return UNCOUNTED_GAP
  }
}

/**
 * The gap when a write's readers are those of one shared resource (scope-taint.ts, rule 6j: a
 * dashboard table's rows, which follow the table's sharing): its owner, everyone when its
 * org_access is viewer or editor, the people granted and the members of the roles granted. Null
 * when they all hold every taint scope. A dimension grant (readers not enumerable here), an
 * unknown taint, a missing resource or a failed lookup is held by nobody.
 */
export async function resourceReadersTaintGap(opts: {
  orgId: string
  resourceType: string
  resourceId: unknown
  taintScopes: readonly string[]
}): Promise<TaintAudienceGap | null> {
  if (opts.taintScopes.some((s) => UNKNOWN_TURN_TAINT.includes(s))) return UNCOUNTED_GAP
  try {
    const readers = await resourceReaders(opts.orgId, opts.resourceType, opts.resourceId)
    if (readers === null) return UNCOUNTED_GAP
    const members =
      readers === "everyone"
        ? await loadOrgMemberGrants(opts.orgId)
        : await loadOrgMemberGrants(opts.orgId, { userIds: readers })
    const lists = await restrictedListsFor(opts.orgId, opts.taintScopes)
    const collector = gapCollector()
    for (const member of members)
      collector.add(member.scopes, opts.taintScopes, { userId: member.id, lists })
    return collector.gap()
  } catch {
    return UNCOUNTED_GAP
  }
}

/**
 * Who reads one shared resource (a SHAREABLE_RESOURCES type): "everyone" when the whole org
 * sees it, else its owner, the people granted and the members of the roles granted. Null when
 * they cannot be enumerated (a dimension grant) or the resource is missing: fail closed.
 */
export async function resourceReaders(
  orgId: string,
  resourceType: string,
  resourceId: unknown,
): Promise<"everyone" | string[] | null> {
  const resource = SHAREABLE_RESOURCES[resourceType]
  const id = typeof resourceId === "string" ? resourceId : ""
  if (!resource || !/^[0-9a-f-]{36}$/i.test(id)) return null
  return withPrivilegedDb(orgId, "scope-taint-resource-readers", (db) =>
    resourceReadersOn(db, orgId, resourceType, id),
  )
}

/** `resourceReaders` on a transaction the caller already holds. */
async function resourceReadersOn(
  db: PrivilegedDb,
  orgId: string,
  resourceType: string,
  resourceId: unknown,
): Promise<"everyone" | string[] | null> {
  const resource = SHAREABLE_RESOURCES[resourceType]
  const id = typeof resourceId === "string" ? resourceId : ""
  if (!resource || !/^[0-9a-f-]{36}$/i.test(id)) return null
  const table = sql.raw(`${quoteIdent(schemaRef(resource.schema))}.${quoteIdent(resource.table)}`)
  const [row] = extractRows<{ org_access: string | null; owner_user_id: string | null }>(
    await db.execute(sql`
      SELECT org_access, owner_user_id::text AS owner_user_id FROM ${table}
       WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid LIMIT 1`),
  )
  if (!row) return null
  if (row.org_access && row.org_access !== "none") return "everyone" as const
  const grants = await db
    .select({ kind: resourceGrants.granteeKind, grantee: resourceGrants.grantee })
    .from(resourceGrants)
    .where(
      and(
        eq(resourceGrants.orgId, orgId),
        eq(resourceGrants.resourceType, resourceType),
        eq(resourceGrants.resourceId, id),
      ),
    )
  if (grants.some((g) => g.kind === "dimension")) return null
  const roleIds = grants.filter((g) => g.kind === "role").map((g) => g.grantee)
  const members = roleIds.length
    ? await db
        .select({ userId: userRoles.userId })
        .from(userRoles)
        .where(and(eq(userRoles.orgId, orgId), inArray(userRoles.roleId, roleIds)))
    : []
  return [
    ...new Set([
      ...(row.owner_user_id ? [row.owner_user_id] : []),
      ...grants.filter((g) => g.kind === "user").map((g) => g.grantee),
      ...members.map((m) => m.userId),
    ]),
  ]
}

/**
 * RESOURCE TAINT (scope-taint.ts, rule 15). A read of a shared resource that only some people
 * see (a dashboard table restricted to its owner and some people or roles) narrows what the turn
 * read below its scope: holding `kernel:dashboards:read` says nothing about who may read THAT
 * table. The read files the resource as a taint origin (its `readsFromTable` is the shareable
 * type, its row the resource id), and every judged write of the turn is checked here: null when
 * everyone who will read the write (`writeReaders`: user ids, or "everyone" / null when unbounded
 * or unknown) reads every restricted resource the turn read, else how many do not (null:
 * uncounted, fail closed). A resource the whole org sees narrows nothing.
 */
/** The scope a resource's readers need besides its sharing: what a parked write's approval
 *  demands of its decider (the requester holds it, having read the resource). */
const RESOURCE_READ_SCOPE: Record<string, string> = {
  "kernel.dashboard_table": "kernel:dashboards:read",
  "kernel.dashboard": "kernel:dashboards:read",
}

export async function resourceReadsGap(opts: {
  orgId: string
  originRows: Readonly<Record<string, readonly string[]>> | undefined
  writeReaders: "everyone" | readonly string[] | null
}): Promise<{ lacking: number | null; resources: string[]; readScopes: string[] } | null> {
  const reads: Array<[string, string]> = []
  for (const [type, ids] of Object.entries(opts.originRows ?? {})) {
    if (!SHAREABLE_RESOURCES[type]) continue
    for (const id of ids) reads.push([type, id])
  }
  if (reads.length === 0) return null
  const outside = new Set<string>()
  const narrowed: string[] = []
  let uncounted = false
  for (const [type, id] of reads) {
    let readers: "everyone" | string[] | null
    try {
      readers = await resourceReaders(opts.orgId, type, id)
    } catch {
      readers = null
    }
    if (readers === "everyone") continue
    narrowed.push(`${type}:${id}`)
    if (readers === null || opts.writeReaders === null || opts.writeReaders === "everyone") {
      uncounted = true
      continue
    }
    const allowed = new Set(readers)
    for (const u of opts.writeReaders) if (!allowed.has(u)) outside.add(u)
  }
  if (narrowed.length === 0) return null
  const readScopes = [
    ...new Set(
      narrowed.flatMap((r) => {
        const scope = RESOURCE_READ_SCOPE[r.slice(0, r.lastIndexOf(":"))]
        return scope ? [scope] : []
      }),
    ),
  ]
  if (uncounted) return { lacking: null, resources: narrowed, readScopes }
  return outside.size === 0 ? null : { lacking: outside.size, resources: narrowed, readScopes }
}

/**
 * THE ROOM FLOOR REACHES A RECORD ONLY SOME PEOPLE SEE (scope-taint.ts, rule 15e). A read, in a
 * turn whose room counts `roomPeople`, of either
 *   - a shared resource (`resourceType`, a SHAREABLE_RESOURCES type, with the ids the call names),
 *     read by its sharing, or
 *   - restricted records (`restrictedScopes`, the `restricted:<kind>:<id>` stamp of what the read
 *     returned, by the kernel's lookup), read by each record's list (`kernel.restricted_readers`).
 * Null when every one of them reads every record the read reached (or the whole org sees it),
 * else the scope to report as withheld by the room: the read scope a reader holds besides the
 * sharing or the list, never the record itself (the requester's card offers "Continue in a DM"
 * and "Share anyway", as for a scope the floor took away). Fails closed: readers that cannot be
 * enumerated withhold the read.
 */
export async function roomWithheldResourceRead(opts: {
  orgId: string
  roomPeople: readonly string[]
  resourceType?: string
  resourceIds?: readonly string[]
  restrictedScopes?: readonly string[]
}): Promise<string | null> {
  const resourceType = opts.resourceType
  if (resourceType !== undefined && SHAREABLE_RESOURCES[resourceType]) {
    const scope = RESOURCE_READ_SCOPE[resourceType] ?? resourceType
    for (const id of opts.resourceIds ?? []) {
      let readers: "everyone" | string[] | null
      try {
        readers = await resourceReaders(opts.orgId, resourceType, id)
      } catch {
        readers = null
      }
      if (readers === "everyone") continue
      if (readers === null) return scope
      const allowed = new Set(readers)
      if (opts.roomPeople.some((u) => !allowed.has(u))) return scope
    }
  }
  const check = await roomOffListRestricted({
    orgId: opts.orgId,
    restrictedScopes: opts.restrictedScopes ?? [],
    roomPeople: opts.roomPeople,
  })
  const [offList] = check.offList
  return offList === undefined ? null : (restrictedAsReadScopes([offList])[0] ?? offList)
}

/**
 * The restricted scopes among `restrictedScopes` (`restricted:<kind>:<id>`) whose record has
 * someone of `roomPeople` off its list: what the room floor holds back, row by row (rule 15f),
 * in one lookup. Fails closed: lists that cannot be read hold every record back, and say so
 * (`unchecked`), so the caller tells the person the access could not be checked rather than
 * claiming someone is off a list.
 */
export async function roomOffListRestricted(opts: {
  orgId: string
  restrictedScopes: readonly string[]
  roomPeople: readonly string[]
}): Promise<{ offList: string[]; unchecked: boolean }> {
  const restricted = [...new Set(opts.restrictedScopes.filter(isRestrictedScope))]
  if (restricted.length === 0) return { offList: [], unchecked: false }
  const lists = await restrictedListsFor(opts.orgId, restricted).catch(() => null)
  if (lists === null) return { offList: restricted, unchecked: true }
  return {
    offList: restricted.filter((scope) =>
      opts.roomPeople.some((userId) => !onRestrictedList(scope, { userId, lists })),
    ),
    unchecked: false,
  }
}

/** The people (user participants) of `threadId`, deduplicated: a parked post's audience. */
export async function threadPeopleIds(orgId: string, threadId: string): Promise<string[]> {
  const rows = await withPrivilegedDb(orgId, "scope-taint-thread-people", (db) =>
    db
      .select({ userId: threadParticipants.userId })
      .from(threadParticipants)
      .where(
        and(
          eq(threadParticipants.threadId, threadId),
          eq(threadParticipants.orgId, orgId),
          isNotNull(threadParticipants.userId),
        ),
      ),
  )
  return [...new Set(rows.flatMap((r) => (r.userId === null ? [] : [r.userId])))]
}

/**
 * Who among `userIds` (the people of a thread an agent post is about to create, rule 11) lacks
 * what the turn read, counted, never named. An id that resolves to no account of the org, an
 * unknown taint or a failed lookup is an uncounted gap (fail closed).
 */
export async function peopleTaintGap(opts: {
  orgId: string
  userIds: readonly string[]
  taintScopes: readonly string[]
}): Promise<TaintAudienceGap | null> {
  if (opts.taintScopes.some((s) => UNKNOWN_TURN_TAINT.includes(s))) return UNCOUNTED_GAP
  const ids = [...new Set(opts.userIds)]
  if (ids.length === 0) return null
  try {
    const members = await loadOrgMemberGrants(opts.orgId, { userIds: ids })
    if (members.length !== ids.length) return UNCOUNTED_GAP
    const lists = await restrictedListsFor(opts.orgId, opts.taintScopes)
    const collector = gapCollector()
    for (const member of members)
      collector.add(member.scopes, opts.taintScopes, { userId: member.id, lists })
    return collector.gap()
  } catch {
    return UNCOUNTED_GAP
  }
}

/**
 * How many of `userIds` do not hold every scope of `scopes`: the people of a conversation the
 * room floor takes a capability away for (room-withheld.ts). Counted, never named, as every
 * taint refusal says it (scope-taint.ts rule 7). An id outside the org is not counted.
 */
export async function countPeopleLackingScopes(
  orgId: string,
  userIds: readonly string[],
  scopes: readonly string[],
): Promise<number> {
  const ids = [...new Set(userIds)]
  if (ids.length === 0 || scopes.length === 0) return 0
  const members = await loadOrgMemberGrants(orgId, { userIds: ids })
  return members.filter((m) => !scopes.every((s) => hasScope(s, m.scopes))).length
}

/**
 * Accounts of the org with their effective grants (`loadEffectivePermissions`: role and direct
 * grants), whatever their status, narrowed to `userIds` when given (an id outside the org simply
 * does not come back). `threads_create` judges its title and references with it.
 */
export async function loadOrgMemberGrants(
  orgId: string,
  opts: { userIds?: readonly string[] } = {},
): Promise<{ id: string; scopes: string[] }[]> {
  return withPrivilegedDb(orgId, "scope-taint-org-member-grants", async (db) => {
    const conditions = [eq(users.orgId, orgId), eq(users.userType, "member")]
    if (opts.userIds) {
      if (opts.userIds.length === 0) return []
      conditions.push(inArray(users.id, [...opts.userIds]))
    }
    const members = await db
      .select({ id: users.id })
      .from(users)
      .where(and(...conditions))
    const out: { id: string; scopes: string[] }[] = []
    for (const member of members) {
      const { scopes } = await loadEffectivePermissions(db, member.id, orgId)
      out.push({ id: member.id, scopes })
    }
    return out
  })
}

/**
 * WHERE A TURN'S NARROW READS CAME FROM (rule 15): the restricted records (`restricted:` scopes,
 * read through their lists) and the shared resources only some people see (`<type>:<id>`, read
 * through their sharing). No grant stands for either, so an approval staged from such a turn
 * names them, and its deciders are judged against them on live lists and sharing.
 */
export interface TaintSources {
  restricted: string[]
  resources: string[]
}

/** The sources an approval row carries (`metadata.taintSources`), or null when it carries none. */
export function taintSourcesOf(
  metadata: { taintSources?: unknown } | null | undefined,
): TaintSources | null {
  const raw = metadata?.taintSources
  if (!raw || typeof raw !== "object") return null
  const strings = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []
  const sources = {
    restricted: strings((raw as { restricted?: unknown }).restricted),
    resources: strings((raw as { resources?: unknown }).resources),
  }
  return sources.restricted.length + sources.resources.length > 0 ? sources : null
}

/**
 * The people among `userIds` who read every source: on each restricted record's list and among
 * each resource's readers. Fails closed: a list or a resource that cannot be read admits nobody.
 */
export async function readersOfEverySource(
  orgId: string,
  userIds: readonly string[],
  sources: TaintSources,
  /** The privileged transaction the caller holds, else one of its own. */
  db?: PrivilegedDb,
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set()
  if (!db) {
    return withPrivilegedDb(orgId, "taint-source-readers", (tx) =>
      readersOfEverySource(orgId, userIds, sources, tx),
    )
  }
  let admitted = new Set(userIds)
  try {
    const lists = await restrictedListsOn(db, orgId, sources.restricted)
    admitted = new Set(
      [...admitted].filter((userId) =>
        sources.restricted.every((scope) => onRestrictedList(scope, { userId, lists })),
      ),
    )
    for (const resource of sources.resources) {
      const at = resource.lastIndexOf(":")
      const readers = await resourceReadersOn(
        db,
        orgId,
        resource.slice(0, at),
        resource.slice(at + 1),
      )
      if (readers === "everyone") continue
      const allowed = new Set(readers ?? [])
      admitted = new Set([...admitted].filter((u) => allowed.has(u)))
    }
  } catch {
    return new Set()
  }
  return admitted
}
