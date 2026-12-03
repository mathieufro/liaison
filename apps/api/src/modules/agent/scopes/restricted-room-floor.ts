// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE ROOM FLOOR ON A RESULT THAT HOLDS A RESTRICTED RECORD (scope-taint.ts, rule 15f).
//
// A record closed to the organization (`org_access = 'none'`, a manifest `restrictedRows` kind)
// is read by its list only. A tool result that holds one is stamped `restricted:<kind>:<id>` from
// the kernel's own lookup of the ids at the tool's `idPath` (its result) and `paramPath` (its
// arguments). In a conversation (`roomPeople`: a room's people, the requester alone in a direct
// message with the agent) whatever the result returns of a record someone there is off the list
// of never reaches the model, whatever the tool's `readOnly` says (an install nobody vouched for
// loses that flag, and a write returns its record too):
//
//   - a list keeps the rows everyone there may read. In a room of more than one person, every
//     list result also loses the counts and summary its handler computed over all its rows and
//     carries one neutral note, whether or not anything was held back, so neither a count nor
//     the note itself tells anyone that a closed record exists;
//   - a one-record read is withheld whole, as a shared resource is (`roomWithheldResourceRead`),
//     and the record kind's read scope joins the turn's `withheld` for the requester's card;
//   - a write (or a call that may have written) stands and is reported done without the record,
//     never inviting a retry; a write that is waiting for approval keeps its card's id.
//
// When the lists cannot be read the result is withheld too, but said as such: the access could
// not be checked right now (retry, or ask in a direct message), never "someone is off the list",
// and nothing joins `withheld`, so no card offers to share what was not judged.
//
// One place decides this for the live call (execute-tool.ts) and for an approved call's result
// posted into the conversation that proposed it (result-notice.ts).

import { sql as drizzleSql } from "drizzle-orm"
import { extractRows } from "~/db"
import { withPrivilegedDb } from "~/db/privileged"
import { schemaRef } from "~/db/schema-ref"
import { quoteIdent } from "~/lib/sql-utils"
import { roomOffListRestricted } from "~/modules/agent/scopes/taint-approval-audience"
import { explainedRefusal } from "~/modules/permissions/refusal"
import { restrictedAsReadScopes, restrictedScope } from "~/modules/permissions/restricted-scope"

/** A tool's `restrictedRows`, as the registry holds it. */
export interface RestrictedRowsDecl {
  kind: string
  idPath?: string
  paramPath?: string
}

/** The values at a `restrictedRows` id path (`items[].id`, `agreement.id`) in a result. */
export function idsAtPath(data: unknown, path: string): string[] {
  let level: unknown[] = [data]
  for (const raw of path.split(".")) {
    const many = raw.endsWith("[]")
    const key = many ? raw.slice(0, -2) : raw
    const next: unknown[] = []
    for (const node of level) {
      if (node === null || typeof node !== "object" || Array.isArray(node)) continue
      const value = (node as Record<string, unknown>)[key]
      if (many) {
        if (Array.isArray(value)) next.push(...value)
      } else if (value !== undefined) next.push(value)
    }
    level = next
  }
  return [...new Set(level.filter((v): v is string => typeof v === "string" && v !== ""))]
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
        drizzleSql`SELECT ${drizzleSql.raw(quoteIdent(schemaRef("kernel")))}.restricted_among(${orgId}::uuid, ${kind}, ARRAY[${drizzleSql.join(
          wanted.map((id) => drizzleSql`${id}`),
          drizzleSql`, `,
        )}]::text[]) AS ids`,
      ),
    ),
  )
  return (rows[0]?.ids ?? []).map((id) => restrictedScope(app, entity, String(id))).sort()
}

/** The restricted scopes a call's result carries (see the header). */
export async function restrictedStampOf(
  orgId: string,
  decl: RestrictedRowsDecl,
  data: unknown,
  params?: unknown,
): Promise<string[]> {
  return restrictedAmong(orgId, decl.kind, [
    ...(decl.idPath ? idsAtPath(data, decl.idPath) : []),
    ...(decl.paramPath ? idsAtPath(params, decl.paramPath) : []),
  ])
}

/** Why a room holds a record back: the record's own readers, never a missing scope. */
export const ROOM_OFF_LIST = {
  shared: "someone in this conversation is not among the people it is shared with",
  record: "someone in this conversation is not on this record's reader list",
} as const

/** The note every list result of a restricted kind carries in a room of more than one person. */
export const ROOM_LIST_NOTE =
  "In this conversation, results are limited to what everyone here may read, and no total is given: some results may be visible to the person asking only in a direct message with you. Say so if they look for something not listed; their own access is not missing, so there is nothing to request."

const UNCHECKED_WAY = "they can ask again in a moment, or ask you in a direct message"

/** The refusal of a one-record read the room holds back (or could not check). */
export function roomWithheldRefusal(
  toolName: string,
  what: "shared" | "record" | "unchecked",
): ReturnType<typeof explainedRefusal> {
  if (what === "unchecked") {
    return explainedRefusal({
      kind: "room",
      code: "E_ROOM_ACCESS_UNCHECKED",
      reason: `tool ${toolName}: NOT READ: who may read this record could not be checked right now, so it is not shown in this conversation. Tell the person it could not be checked just now.`,
      wayForward: UNCHECKED_WAY,
    })
  }
  return explainedRefusal({
    kind: "room",
    code: "E_ROOM_WITHHELD_RESOURCE",
    reason: `tool ${toolName}: NOT READ: this is shared with some people only, and not everyone in this conversation may read it: ${ROOM_OFF_LIST[what]}, so it is not read here. The person asking may read it, so no access is missing and there is nothing to request. Tell the person you cannot show it in this conversation.`,
    wayForward:
      "they can ask you in a direct message, or share your answer with this conversation from the card under it",
  })
}

/**
 * What the model reads instead of the result of a call that ran and held a record back, when the
 * call may have written: it ran (or waits for its approval), and is never invited to run again.
 * `inRoom`: a conversation with more than the requester, where a direct message is the way on.
 */
export function writeHeldBack(
  toolName: string,
  why: "room" | "unchecked",
  data: unknown,
): Record<string, unknown> {
  const reason =
    why === "room"
      ? `the record is open to named people only and ${ROOM_OFF_LIST.record}. The person asking may read it, so no access is missing; they can see the record in a direct message with you`
      : "who may read the record could not be checked right now; they can open it in the app, or ask you again in a moment"
  const r = data !== null && typeof data === "object" && !Array.isArray(data) ? data : {}
  const pending = (r as { status?: unknown }).status === "pending_approval"
  if (pending) {
    const { approval_id, outputs } = r as { approval_id?: unknown; outputs?: unknown }
    return {
      status: "pending_approval",
      ...(approval_id !== undefined ? { approval_id } : {}),
      ...(outputs !== undefined ? { outputs } : {}),
      resultWithheld: `${toolName} is waiting for a person's approval of its card; nothing more is needed now. The rest of its result is not shown here: ${reason}. Do not run it again.`,
    }
  }
  return {
    done: true,
    resultWithheld: `${toolName} ran: whatever it changed is saved. Its result is not shown here: ${reason}. Tell them it is done. Do not run it again.`,
  }
}

/**
 * A list result without the rows whose id (at `idPath`, under its last `[]` segment) is in
 * `dropIds`. In a room (`normalize`), the object holding the list also loses its scalar
 * siblings (a total, a count, a summary line: computed over every row) and carries
 * {@link ROOM_LIST_NOTE}, whatever was dropped. Null when the path names one record (no `[]`), or
 * when a dropped id is still anywhere in the result: the caller then withholds it whole.
 */
export function withoutRestrictedRows(
  data: unknown,
  idPath: string,
  dropIds: ReadonlySet<string>,
  normalize: boolean,
): Record<string, unknown> | null {
  const segs = idPath.split(".")
  const last = segs.map((seg) => seg.endsWith("[]")).lastIndexOf(true)
  if (last === -1 || data === null || typeof data !== "object" || Array.isArray(data)) return null
  const walk = (node: unknown, i: number): unknown => {
    if (node === null || typeof node !== "object" || Array.isArray(node)) return node
    const raw = segs[i] ?? ""
    const many = raw.endsWith("[]")
    const key = many ? raw.slice(0, -2) : raw
    const value = (node as Record<string, unknown>)[key]
    if (value === undefined) return node
    if (i === last) {
      if (!Array.isArray(value)) return node
      const rest = segs.slice(i + 1).join(".")
      const kept = value.filter((el) => {
        const ids = rest ? idsAtPath(el, rest) : typeof el === "string" ? [el] : []
        return !ids.some((id) => dropIds.has(id))
      })
      const siblings = Object.entries(node as Record<string, unknown>).filter(
        ([k, v]) =>
          k === key ||
          !normalize ||
          (v !== null && typeof v === "object") ||
          typeof v === "boolean",
      )
      return {
        ...Object.fromEntries(siblings),
        [key]: kept,
        ...(normalize ? { roomNote: ROOM_LIST_NOTE } : {}),
      }
    }
    const next = many
      ? Array.isArray(value)
        ? value.map((el) => walk(el, i + 1))
        : value
      : walk(value, i + 1)
    return { ...(node as Record<string, unknown>), [key]: next }
  }
  const out = walk(data, 0) as Record<string, unknown>
  const text = JSON.stringify(out)
  if ([...dropIds].some((id) => text.includes(id))) return null
  return out
}

/** What the floor makes of one call's result. */
export type RestrictedFloorOutcome =
  | {
      /** The result to hand on (unchanged, pruned, or a done notice). */
      kind: "data"
      data: unknown
      /** The restricted scopes of what it still holds: what stamps the turn or the notice. */
      stamp: string[]
      /** Read scopes the room withheld (the requester's card), empty when nothing was. */
      withheld: string[]
    }
  | {
      kind: "refused"
      error: ReturnType<typeof explainedRefusal>
      withheld: string[]
    }

/**
 * Applies the room floor to one call's result (see the header). `roomPeople` undefined: no floor
 * (a routine tick, a Share anyway rerun), the result passes with its whole stamp. Throws when the
 * result's records cannot be looked up at all; the caller fails closed.
 */
export async function restrictedRoomFloor(opts: {
  orgId: string
  toolName: string
  decl: RestrictedRowsDecl
  data: unknown
  params: unknown
  roomPeople: readonly string[] | undefined
  /** The call may have written (no vouched `readOnly`). */
  mayWrite: boolean
}): Promise<RestrictedFloorOutcome> {
  const stamp = await restrictedStampOf(opts.orgId, opts.decl, opts.data, opts.params)
  if (opts.roomPeople === undefined) return { kind: "data", data: opts.data, stamp, withheld: [] }
  const shared = new Set(opts.roomPeople).size > 1
  const check = await roomOffListRestricted({
    orgId: opts.orgId,
    restrictedScopes: stamp,
    roomPeople: opts.roomPeople,
  })
  const listPath = opts.decl.idPath?.includes("[]") ? opts.decl.idPath : undefined
  if (check.offList.length === 0) {
    const data =
      shared && listPath
        ? (withoutRestrictedRows(opts.data, listPath, new Set(), true) ?? opts.data)
        : opts.data
    return { kind: "data", data, stamp, withheld: [] }
  }
  const withheld = check.unchecked ? [] : restrictedAsReadScopes(check.offList)
  if (listPath) {
    const drop = new Set(check.offList.map((sc) => sc.slice(sc.lastIndexOf(":") + 1)))
    const pruned = withoutRestrictedRows(opts.data, listPath, drop, shared)
    if (pruned) {
      return {
        kind: "data",
        data: pruned,
        stamp: stamp.filter((sc) => !check.offList.includes(sc)),
        withheld,
      }
    }
  }
  if (opts.mayWrite) {
    return {
      kind: "data",
      data: writeHeldBack(opts.toolName, check.unchecked ? "unchecked" : "room", opts.data),
      stamp: [],
      withheld,
    }
  }
  return {
    kind: "refused",
    error: roomWithheldRefusal(opts.toolName, check.unchecked ? "unchecked" : "record"),
    withheld,
  }
}

/**
 * The ids among `ids` (records of one restricted kind) that the room holds back: closed to the
 * organization with someone of `roomPeople` off their list. For results that name records outside
 * any `restrictedRows` declaration (another app's activity rows a contact read lists). Fails
 * closed: a lookup that fails holds every id back.
 */
export async function roomHeldRecordIds(opts: {
  orgId: string
  kind: string
  ids: readonly string[]
  roomPeople: readonly string[]
}): Promise<Set<string>> {
  if (opts.ids.length === 0) return new Set()
  try {
    const closed = await restrictedAmong(opts.orgId, opts.kind, opts.ids)
    const { offList } = await roomOffListRestricted({
      orgId: opts.orgId,
      restrictedScopes: closed,
      roomPeople: opts.roomPeople,
    })
    return new Set(offList.map((sc) => sc.slice(sc.lastIndexOf(":") + 1)))
  } catch {
    return new Set(opts.ids)
  }
}
