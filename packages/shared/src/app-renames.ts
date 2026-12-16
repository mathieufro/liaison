// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * App-id renames: the one registry of apps whose id changed between releases.
 *
 * The API (rename runner, reserved names, webhook path and tool-name aliases),
 * the web client (old routes and deep links) and the native generators read
 * the same data, so an old id resolves the same way everywhere. Pure data and
 * pure helpers, no imports.
 *
 * Entries are permanent: a release must keep knowing every rename it shipped,
 * so a database renamed by it is recognised by every later release.
 */

export interface AppRename {
  /** The id the app had before (never installable again). */
  from: string
  /** The id the app has now. */
  to: string
  /** Inbound webhooks addressed to `/<org>/<from>/<endpoint>` keep reaching the app. */
  webhookAlias: boolean
  /** Days an external caller may still call a tool by its old name, counted from the instance's rename. */
  toolAliasDays: number
  /**
   * Per-location class overrides for this rename: location key
   * (`<schema>.<table>.<column>`) -> name of a kernel rename class.
   */
  classes?: Readonly<Record<string, string>>
}

/** Every app-id rename this release knows. */
export const APP_RENAMES: readonly AppRename[] = [
  // The shipping app ships through more than one carrier (Boxtal, DHL Express).
  { from: "boxtal", to: "shipping", webhookAlias: true, toolAliasDays: 60 },
]

/** The id an app has now: `from` -> `to` for a renamed app (one hop), any other id unchanged. */
export function currentAppId(id: string, renames: readonly AppRename[] = APP_RENAMES): string {
  return renames.find((r) => r.from === id)?.to ?? id
}

/** The id a renamed app had before, or null when `id` was not renamed to. */
export function renamedFrom(
  id: string,
  renames: readonly AppRename[] = APP_RENAMES,
): string | null {
  return renames.find((r) => r.to === id)?.from ?? null
}

/** True when `id` is an id some app was renamed away from. */
export function isRenamedAwayId(id: string, renames: readonly AppRename[] = APP_RENAMES): boolean {
  return renames.some((r) => r.from === id)
}
