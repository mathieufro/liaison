// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.routing

/**
 * App-id renames: an app whose id changed between releases, old id -> new id.
 *
 * Links outlive an id (notifications, bookmarks, `/detail/<app>/...` in messages),
 * so the router opens a renamed app's old id as the app under its new id. The pairs
 * mirror `APP_RENAMES` in `packages/shared/src/app-renames.ts`, one `"<from>" to "<to>"`
 * line each; `scripts/native-app-renames-parity.test.ts` fails when the two differ.
 */
object AppRenames {
    val PAIRS: Map<String, String> = mapOf(
        "boxtal" to "shipping",
    )

    internal var active: Map<String, String> = PAIRS

    /** The id an app has now: a renamed app's old id gives its new one, any other id itself. */
    fun currentAppId(id: String): String = active[id] ?: id
}

/** Test hook: install a toy rename map in place of [AppRenames.PAIRS]. */
internal object AppRenamesTestAccess {
    fun set(pairs: Map<String, String>) {
        AppRenames.active = pairs
    }

    fun reset() {
        AppRenames.active = AppRenames.PAIRS
    }
}
