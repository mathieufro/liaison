// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * Kernel view of the app-id rename registry (`packages/shared/src/app-renames.ts`).
 *
 * Every kernel caller reads the registry through `activeAppRenames()` (or passes a
 * registry explicitly), so a test can install a toy rename without touching the
 * production list, which stays the default.
 */
import {
  APP_RENAMES,
  type AppRename,
  currentAppId as sharedCurrentAppId,
  isRenamedAwayId as sharedIsRenamedAwayId,
  renamedFrom as sharedRenamedFrom,
} from "@liaison/shared"
import { APP_NAME_PATTERN } from "~/modules/apps/manifest-schema"

export { APP_RENAMES, type AppRename }

/** Location key (`<schema>.<table>.<column>`) -> kernel rename class name, per registry entry. */
export type RenameClassOverrides = NonNullable<AppRename["classes"]>

let active: readonly AppRename[] = APP_RENAMES

/** The registry this process acts on: the production list unless a test swapped it. */
export function activeAppRenames(): readonly AppRename[] {
  return active
}

export function currentAppId(id: string, renames: readonly AppRename[] = active): string {
  return sharedCurrentAppId(id, renames)
}

export function renamedFrom(id: string, renames: readonly AppRename[] = active): string | null {
  return sharedRenamedFrom(id, renames)
}

export function isRenamedAwayId(id: string, renames: readonly AppRename[] = active): boolean {
  return sharedIsRenamedAwayId(id, renames)
}

/**
 * The app a webhook path's app segment addresses: a renamed app's old id keeps
 * reaching it when its entry keeps the webhook alias (providers hold the old
 * URL), any other id unchanged.
 */
export function webhookAppId(id: string, renames: readonly AppRename[] = active): string {
  return renames.find((r) => r.from === id && r.webhookAlias)?.to ?? id
}

/** The entry that renamed `id` away, if any. */
export function renameOf(id: string, renames: readonly AppRename[] = active): AppRename | null {
  return renames.find((r) => r.from === id) ?? null
}

const APP_NAME = new RegExp(APP_NAME_PATTERN)
const MAX_TOOL_ALIAS_DAYS = 365

/** Problems with a registry, one line each; `[]` when it is usable. */
export function validateRenames(renames: readonly AppRename[]): string[] {
  const problems: string[] = []
  const froms = new Map<string, number>()
  for (const r of renames) froms.set(r.from, (froms.get(r.from) ?? 0) + 1)
  for (const [from, n] of froms) {
    if (n > 1) problems.push(`'${from}' is renamed more than once`)
  }
  const tos = new Map<string, number>()
  for (const r of renames) tos.set(r.to, (tos.get(r.to) ?? 0) + 1)
  for (const [to, n] of tos) {
    if (n > 1) problems.push(`'${to}' is the new id of more than one app`)
  }
  for (const r of renames) {
    for (const id of [r.from, r.to]) {
      if (!APP_NAME.test(id)) problems.push(`'${id}' is not a valid app name`)
    }
    if (r.from === r.to) problems.push(`'${r.from}' is renamed to itself`)
    if (
      !Number.isInteger(r.toolAliasDays) ||
      r.toolAliasDays < 1 ||
      r.toolAliasDays > MAX_TOOL_ALIAS_DAYS
    ) {
      problems.push(
        `'${r.from}' -> '${r.to}': toolAliasDays must be a whole number in 1..${MAX_TOOL_ALIAS_DAYS}`,
      )
    }
  }
  // Single hop only: a `to` that is another entry's `from` is a chain (or, closing the loop, a cycle).
  const next = new Map(renames.filter((r) => r.from !== r.to).map((r) => [r.from, r.to]))
  const reported = new Set<string>()
  for (const r of renames) {
    if (r.from === r.to || !next.has(r.to)) continue
    const seen = new Set<string>([r.from])
    let at: string | undefined = r.to
    let cycle = false
    while (at !== undefined) {
      if (seen.has(at)) {
        cycle = true
        break
      }
      seen.add(at)
      at = next.get(at)
    }
    const key = [...seen].sort().join(",")
    if (reported.has(key)) continue
    reported.add(key)
    problems.push(
      cycle
        ? `'${r.from}' -> '${r.to}' is part of a rename cycle`
        : `'${r.from}' -> '${r.to}' forms a chain: '${r.to}' is itself renamed`,
    )
  }
  return problems
}

/** Test hook: install a toy registry in place of the production one. */
export const AppRenamesTestAccess = {
  set(renames: readonly AppRename[]): void {
    active = renames
  },
  reset(): void {
    active = APP_RENAMES
  },
}
