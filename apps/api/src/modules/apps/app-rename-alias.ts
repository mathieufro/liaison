// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * The time-boxed old tool name of a renamed app (`AppRename.toolAliasDays`).
 *
 * An outside client (an MCP connection, `liaison_call_tool`) that still calls
 * `<from>__<tool>` after an app's id changed is served `<to>__<tool>`, with a
 * notice, for `toolAliasDays` counted from THIS instance's rename: its latest
 * `applied` forward ledger row (`finished_at`, or `started_at` while post steps
 * are still running). No row means this instance never renamed the app, and the
 * old name is unknown. The old name is never listed or searchable; only a call
 * by name reaches it.
 */
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import { appsLogger as log } from "~/lib/logger"
import { latestApplied } from "~/modules/apps/app-rename-ledger"
import { type AppRename, activeAppRenames } from "~/modules/apps/app-renames"
import { writeAuditLog } from "~/modules/audit/service"

const DAY_MS = 24 * 60 * 60 * 1000
/** A window is read from the ledger at most once per this long, per process. */
const WINDOW_CACHE_MS = 10 * 60 * 1000

const windows = new Map<string, { closesAt: Date | null; readAt: number }>()
let failAuditWrite = false

/** When this instance's alias window for a rename closes, or null when it never renamed. */
async function aliasWindowClosesAt(entry: AppRename, now: number): Promise<Date | null> {
  const key = `${entry.from}\u0000${entry.to}`
  const cached = windows.get(key)
  if (cached && now - cached.readAt < WINDOW_CACHE_MS) return cached.closesAt
  const row = await withSystemDb("app-rename-tool-alias", (db) =>
    latestApplied(db, entry.from, entry.to, "forward"),
  )
  const anchor = row ? (row.finishedAt ?? row.startedAt) : null
  const closesAt = anchor ? new Date(anchor.getTime() + entry.toolAliasDays * DAY_MS) : null
  windows.set(key, { closesAt, readAt: now })
  return closesAt
}

/** Whether an external caller may still use the old tool names of this rename. */
export async function aliasWindowOpen(entry: AppRename, now: Date = new Date()): Promise<boolean> {
  const closesAt = await aliasWindowClosesAt(entry, now.getTime())
  return closesAt !== null && now.getTime() < closesAt.getTime()
}

export interface ToolNameAlias {
  /** The name the caller used (`<from>__<tool>`). */
  oldName: string
  /** The same tool under the app's current id (`<to>__<tool>`). */
  newName: string
  closesAt: Date
}

/**
 * The current name of an old tool name inside its open window, or null. Reads
 * nothing when no registry entry's old id prefixes the name.
 */
export async function toolNameAlias(
  sdkName: string,
  renames: readonly AppRename[] = activeAppRenames(),
  now: Date = new Date(),
): Promise<ToolNameAlias | null> {
  const entry = renames.find((r) => sdkName.startsWith(`${r.from}__`))
  if (!entry) return null
  const closesAt = await aliasWindowClosesAt(entry, now.getTime())
  if (!closesAt || now.getTime() >= closesAt.getTime()) return null
  return {
    oldName: sdkName,
    newName: `${entry.to}__${sdkName.slice(entry.from.length + 2)}`,
    closesAt,
  }
}

/** The line appended to a call served through an old name. */
export function toolAliasNotice(alias: ToolNameAlias): string {
  const date = alias.closesAt.toISOString().slice(0, 10)
  return `${alias.oldName} is now ${alias.newName}; the old name stops working after ${date}.`
}

/**
 * One audit row per call served through an old name, so each client still using
 * it can be found. Never throws: the call it records has already run, and an
 * error here would invite the client to retry a completed write.
 */
export async function recordToolAliasHit(input: {
  orgId: string
  actorId: string
  connectionId: string
  agentId?: string
  alias: ToolNameAlias
}): Promise<void> {
  try {
    await withPrivilegedDb(input.orgId, "app-rename-tool-alias-audit", (db) => {
      if (failAuditWrite) throw new Error("injected failure of the tool alias audit write")
      return writeAuditLog(db, {
        orgId: input.orgId,
        actorId: input.actorId,
        actorType: "mcp",
        agentId: input.agentId ?? null,
        entityType: "mcp_connection",
        entityId: input.connectionId,
        action: "mcp.tool_alias_hit",
        metadata: {
          connectionId: input.connectionId,
          oldName: input.alias.oldName,
          newName: input.alias.newName,
        },
      })
    })
  } catch (err) {
    log.warn(
      {
        alert: "app_rename_tool_alias_audit_failed",
        orgId: input.orgId,
        connectionId: input.connectionId,
        oldName: input.alias.oldName,
        err,
      },
      "Tool alias hit not recorded; the call was served",
    )
  }
}

/** Test hook: forget the windows read so far. */
export const AppRenameAliasTestAccess = {
  clearCache(): void {
    windows.clear()
  },
  /** Make the alias-hit audit write throw (or stop throwing). */
  failAuditWrite(on: boolean): void {
    failAuditWrite = on
  },
}
