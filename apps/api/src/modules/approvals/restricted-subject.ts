// SPDX-License-Identifier: FSL-1.1-ALv2
//
// IS A REQUEST ABOUT A RESTRICTED RECORD? A turn that read a restricted record carries a
// `restricted:` taint for the whole turn, so every request it stages is routed to the person who
// asked (execute-tool.ts). That routing is turn-wide on purpose. What a request SAYS on Home, in a
// push or a notification mail is narrower: a request whose own record (the one its payload or its
// summary names) is open to the organization keeps its name, even when the same turn also listed a
// restricted document. Anything else keeps the title that names nothing: a request naming a
// restricted record, and a request naming no record of the kind its turn read at all (a post or a
// mail written from what the turn read may carry the record's words without its id), so the title
// fails closed.
//
// The record ids come from the request's payload and summary (record tokens included); the kernel's
// lookup (`kernel.restricted_among`) says which of them are restricted now, and the record's own
// table which are open. An agreement version stands for its agreement.
import { sql as drizzleSql } from "drizzle-orm"
import { extractRows } from "~/db"
import { withPrivilegedDb } from "~/db/privileged"
import { schemaRef } from "~/db/schema-ref"
import { appsLogger as log } from "~/lib/logger"
import { quoteIdent } from "~/lib/sql-utils"
import {
  isRestrictedScope,
  RESTRICTED_ENTITY_KINDS,
  RESTRICTED_SCOPE_PREFIX,
} from "~/modules/permissions/restricted-scope"

const UUID_IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
/** Ids looked at per request: a payload naming more than this is not one record's card. */
const MAX_IDS = 64

export interface RestrictedSubjectRow {
  id: string
  proposing_turn_scopes?: string[] | null
  current_payload?: unknown
  summary?: unknown
}

/** The record kinds (`<app>.<entity>`) a turn's taint holds restricted reads of. */
export function restrictedKindsOf(scopes: readonly string[] | null | undefined): string[] {
  const kinds = new Set<string>()
  for (const s of scopes ?? []) {
    if (!isRestrictedScope(s)) continue
    const kind = s.slice(RESTRICTED_SCOPE_PREFIX.length).split(":")[0]
    if (kind) kinds.add(kind)
  }
  return [...kinds]
}

/** Every uuid a request's payload and summary name, lower-cased. */
export function idsNamedBy(
  row: Pick<RestrictedSubjectRow, "current_payload" | "summary">,
): string[] {
  const out = new Set<string>()
  const visit = (v: unknown, depth: number): void => {
    if (out.size >= MAX_IDS || depth > 8) return
    if (typeof v === "string") {
      for (const m of v.matchAll(UUID_IN_TEXT)) {
        out.add(m[0].toLowerCase())
        if (out.size >= MAX_IDS) return
      }
    } else if (Array.isArray(v)) {
      for (const x of v) visit(x, depth + 1)
    } else if (v && typeof v === "object") {
      for (const x of Object.values(v as Record<string, unknown>)) visit(x, depth + 1)
    }
  }
  visit(row.current_payload, 0)
  visit(row.summary, 0)
  return [...out]
}

/**
 * The ids of the requests among `rows` whose title names nothing: a request whose turn read a
 * restricted record, unless it names an open record of a kind its turn read and no restricted one.
 * A kind that cannot be looked up hides the titles of its requests (fails closed).
 */
export async function requestsAboutRestricted(
  orgId: string,
  rows: readonly RestrictedSubjectRow[],
): Promise<Set<string>> {
  const tainted = rows
    .map((r) => ({ row: r, kinds: restrictedKindsOf(r.proposing_turn_scopes) }))
    .filter((x) => x.kinds.length > 0)
  if (tainted.length === 0) return new Set()
  const byKind = new Map<string, Set<string>>()
  const idsOf = new Map<string, string[]>()
  for (const { row, kinds } of tainted) {
    const ids = idsNamedBy(row)
    idsOf.set(row.id, ids)
    for (const kind of kinds) {
      const set = byKind.get(kind) ?? new Set<string>()
      for (const id of ids) set.add(id)
      byKind.set(kind, set)
    }
  }
  // Each kind is looked up on its own: a kind that cannot be read (unknown, or a failed read) hides
  // the titles of the requests of that kind only (fails closed), never every title of the feed.
  const restricted = new Map<string, Set<string>>()
  const open = new Map<string, Set<string>>()
  const unreadable = new Set<string>()
  for (const [kind, set] of byKind) {
    if (set.size === 0) continue
    if (!RESTRICTED_ENTITY_KINDS.includes(kind)) {
      unreadable.add(kind)
      continue
    }
    try {
      const found = await recordsOfKind(orgId, kind, [...set])
      restricted.set(kind, found.restricted)
      open.set(kind, found.open)
    } catch (err) {
      log.warn({ err, orgId, kind }, "could not tell which requests name a restricted record")
      unreadable.add(kind)
    }
  }
  const out = new Set<string>()
  for (const { row, kinds } of tainted) {
    const ids = idsOf.get(row.id) ?? []
    const namesOpen = kinds.some((k) => ids.some((id) => open.get(k)?.has(id)))
    if (
      !namesOpen ||
      kinds.some((k) => unreadable.has(k)) ||
      kinds.some((k) => ids.some((id) => restricted.get(k)?.has(id)))
    )
      out.add(row.id)
  }
  return out
}

/**
 * Among `ids`, the records of `kind` closed to the organization now and the ones open to it (a
 * version stands for its agreement). An id that is no record of `kind` is in neither.
 */
async function recordsOfKind(
  orgId: string,
  kind: string,
  ids: string[],
): Promise<{ restricted: Set<string>; open: Set<string> }> {
  return withPrivilegedDb(orgId, "approval-restricted-subject", async (db) => {
    const K = drizzleSql.raw(quoteIdent(schemaRef("kernel")))
    const arrOf = (xs: string[]) =>
      drizzleSql`ARRAY[${drizzleSql.join(
        xs.map((id) => drizzleSql`${id}`),
        drizzleSql`, `,
      )}]::text[]`
    const versionOf = new Map<string, string>()
    if (kind === "agreements.agreement") {
      const ok =
        extractRows<{ ok: boolean }>(
          await db.execute(
            drizzleSql`SELECT pg_catalog.to_regclass('app_agreements.agreement_versions') IS NOT NULL AS ok`,
          ),
        )[0]?.ok === true
      if (ok) {
        const vs = extractRows<{ v: string; a: string }>(
          await db.execute(
            drizzleSql`SELECT v.id::text AS v, v.agreement_id::text AS a
              FROM app_agreements.agreement_versions v
             WHERE v.org_id = ${orgId}::uuid AND v.id::text = ANY(${arrOf(ids)})`,
          ),
        )
        for (const r of vs) versionOf.set(r.v.toLowerCase(), r.a.toLowerCase())
      }
    }
    const asked = [...new Set([...ids, ...versionOf.values()])]
    const res = extractRows<{ ids: string[] | null }>(
      await db.execute(
        drizzleSql`SELECT ${K}.restricted_among(${orgId}::uuid, ${kind}, ${arrOf(asked)}) AS ids`,
      ),
    )
    const found = new Set((res[0]?.ids ?? []).map((x) => String(x).toLowerCase()))
    for (const [v, a] of versionOf) if (found.has(a)) found.add(v)
    // Open records: the kind's own table, by id and org, whatever is not closed to the org.
    const regclass =
      kind === "agreements.agreement" ? "app_agreements.agreements" : "app_knowledge.documents"
    const exists =
      extractRows<{ ok: boolean }>(
        await db.execute(
          drizzleSql`SELECT pg_catalog.to_regclass(${regclass}::text) IS NOT NULL AS ok`,
        ),
      )[0]?.ok === true
    const open = new Set<string>()
    if (exists) {
      const query =
        kind === "agreements.agreement"
          ? drizzleSql`SELECT t.id::text AS id FROM app_agreements.agreements t
             WHERE t.org_id = ${orgId}::uuid AND t.id::text = ANY(${arrOf(asked)})
               AND t.org_access <> 'none'`
          : drizzleSql`SELECT t.id::text AS id FROM app_knowledge.documents t
             WHERE t.org_id = ${orgId}::uuid AND t.id::text = ANY(${arrOf(asked)})
               AND t.org_access <> 'none'`
      for (const r of extractRows<{ id: string }>(await db.execute(query))) {
        open.add(r.id.toLowerCase())
      }
      for (const [v, a] of versionOf) if (open.has(a)) open.add(v)
    }
    return { restricted: found, open }
  })
}
