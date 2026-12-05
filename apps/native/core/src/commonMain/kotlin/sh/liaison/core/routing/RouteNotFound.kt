// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.routing

import sh.liaison.core.apphost.AddOnDirectory

/**
 * gate:route-not-found (web RouteNotFound.tsx): a web path no page answers, the route of an app
 * that is not installed here or a mistyped link. Both apps show "Nothing here" with "Go to Home"
 * for it instead of a screen that offers to open a page that does not exist. A path of a page the
 * web has but the phone does not draw is not "not found": it opens on the web.
 */
object RouteNotFound {
    /** First segments the server's web app answers itself (kernel tabs and pages, in-tree apps). */
    val KERNEL_SEGMENTS: Set<String> = setOf(
        "approvals", "apps", "chats", "dashboard", "dashboard-table", "dashboards", "detail", "help",
        "import-sessions", "search", "sessions", "settings", "sign", "threads", "work", "agents", "agent",
        "calendar", "contacts", "companies", "knowledge", "mail", "projects", "tickets", "mcp-manager",
        "a", "auth", "connect", "demo", "login", "portal", "register", "reset-password",
    )

    /**
     * Whether no page answers [path] (`/x/y?q`) on a server whose installed add-ons are
     * [installedApps]. The root path is Home, never "not found".
     */
    fun isUnknown(path: String, installedApps: Collection<String>): Boolean {
        val first = path.substringBefore('?').substringBefore('#').trimStart('/').substringBefore('/')
        if (first.isEmpty()) return false
        return first !in KERNEL_SEGMENTS && first !in installedApps
    }

    /**
     * The same over the add-on directory this person sees (an app turned off or restricted away
     * counts as not installed, as the web's "may not have access"). Without a directory (not
     * loaded) nothing is called "not found".
     */
    fun isUnknownHere(path: String, directory: AddOnDirectory?): Boolean {
        val d = directory ?: return false
        return isUnknown(path, d.addOns.map { it.name }.filter { it !in d.unavailable })
    }
}
