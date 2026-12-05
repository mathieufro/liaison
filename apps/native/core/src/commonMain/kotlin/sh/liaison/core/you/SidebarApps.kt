// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.you

import kotlin.coroutines.cancellation.CancellationException
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.SetUserHiddenAppsRequest

/**
 * Settings > Sidebar (the web's SidebarSettings): which apps the person's own Work list shows.
 * A display preference, never access: a hidden app still opens from search, links and
 * notifications. The list is the person's across devices (`hiddenSidebarApps` of
 * GET /api/user/preferences, saved whole by PUT /api/user/preferences/hidden-apps); ids this
 * app does not know (an app another device runs) are kept as they are.
 */
class SidebarAppsClient(private val api: LiaisonApi) {
    @Throws(ApiError::class, CancellationException::class)
    suspend fun hidden(): List<String> = api.getUserPreferences().hiddenSidebarApps.orEmpty()

    /** Saves [hidden] whole; answers the list the server stored. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun save(hidden: List<String>): List<String> =
        api.setOwnHiddenApps(SetUserHiddenAppsRequest(hidden.distinct())).hiddenSidebarApps
}

object SidebarApps {
    /**
     * The Work list's rows, in its order, by the id the web's rail gives each app (the app's
     * name; `sessions` for Sessions): the ids the hidden list holds.
     */
    val WORK_ENTRIES: List<String> = listOf(
        "contacts", "tickets", "mail", "calendar", "projects", "dashboards", "agents", "knowledge", "sessions",
    )

    /** The catalog key of each row's name (the Work list's own wording). */
    fun labelKey(id: String): String? = when (id) {
        "contacts" -> "kernel.nav.contacts"
        "tickets" -> "kernel.ticketsTitle"
        "mail" -> "mail.mail2"
        "calendar" -> "native.calendar.title"
        "projects" -> "projects.projects"
        "dashboards" -> "kernel.nav.dashboards"
        "agents" -> "kernel.nav.agents"
        "knowledge" -> "knowledge.knowledge"
        "sessions" -> "kernel.nodeSessions.phone.back"
        else -> null
    }

    fun shown(id: String, hidden: List<String>): Boolean = id !in hidden

    /**
     * The whole next list after one switch moved (web SidebarAppsEditor `toggle`): showing
     * takes [id] out, hiding adds it last; every other id, known here or not, stays.
     */
    fun toggled(hidden: List<String>, id: String, show: Boolean): List<String> {
        val without = hidden.filter { it != id }
        return if (show) without else without + id
    }
}
