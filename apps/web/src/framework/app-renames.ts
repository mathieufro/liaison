// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * The web's view of the app-id rename registry (`@liaison/shared` app-renames).
 *
 * Links outlive an app's id: bookmarks, `/detail/<app>/...` deep links in
 * messages and emails, settings paths in OAuth callbacks. The web resolves an
 * old id client-side from the same registry the server uses, so it opens the
 * renamed app. Read through here so a test can install a toy rename.
 */
import {
  APP_RENAMES,
  type AppRename,
  currentAppId as sharedCurrentAppId,
  renamedFrom as sharedRenamedFrom,
} from "@liaison/shared"

let active: readonly AppRename[] = APP_RENAMES

/** Every rename this client knows (the production list unless a test swapped it). */
export function activeAppRenames(): readonly AppRename[] {
  return active
}

/** The id an app has now: a renamed app's old id gives its new one, any other id itself. */
export function currentAppId(id: string): string {
  return sharedCurrentAppId(id, active)
}

/** The id a renamed app had before, or null. */
export function renamedFrom(id: string): string | null {
  return sharedRenamedFrom(id, active)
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
