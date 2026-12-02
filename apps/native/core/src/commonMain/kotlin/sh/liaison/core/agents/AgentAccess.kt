// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.agents

import sh.liaison.core.auth.TokenScopes

/** An agent page's tabs, in the strip's order (web `AgentPage.tsx` TABS). [path]: its sub route. */
enum class AgentTab(val path: String) {
    OVERVIEW(""),
    SKILLS("skills"),
    ROUTINES("routines"),
    MEMORY("memory"),
    KNOWLEDGE("knowledge"),
    ACTIVITY("activity"),
    SETTINGS("settings"),
    ;

    companion object {
        /** The tab a link's sub route names; null for anything else (the link opens Overview). */
        fun ofPath(path: String?): AgentTab? = when {
            path.isNullOrEmpty() -> OVERVIEW
            else -> entries.firstOrNull { it.path.isNotEmpty() && it.path == path }
        }
    }
}

/** What kind of agent a page is about (`kind` on the wire). */
enum class AgentKind(val wire: String) {
    ROLE("role"),
    PERSONAL("personal"),
    SYSTEM("system"),
    ;

    companion object {
        fun of(wire: String?): AgentKind? = entries.firstOrNull { it.wire == wire }
    }
}

/**
 * Who may see and do what on one agent's page, the web's rules (`AgentPage.tsx`,
 * `agent-permissions.ts`) in one place. For showing or hiding an affordance only: the server
 * checks every request, and an existing skill or routine says itself whether the viewer may
 * edit it (`canWrite`). A tab the viewer may not open is ABSENT, never disabled.
 *
 * [ownerUserId] is what the page read answered: it discloses the owner to the owner and to an
 * agents admin and withholds it (null) from everyone else.
 */
data class AgentAccess(
    val kind: AgentKind?,
    val ownerUserId: String?,
    val viewerId: String?,
    val scopes: List<String>,
) {
    fun has(scope: String): Boolean = TokenScopes.granted(scope, scopes)

    val isAgentsAdmin: Boolean get() = has(AGENTS_ADMIN)

    /** The owner of a personal agent (the page read discloses the owner to them). */
    val isOwner: Boolean get() = kind == AgentKind.PERSONAL && viewerId != null && ownerUserId == viewerId

    /** Activity and Settings, and the New skill / New routine actions: an agents admin or the personal agent's owner. */
    val canAdminister: Boolean get() = isAgentsAdmin || isOwner

    /** Message and Add to channel: never on a system agent (a template, not a correspondent), never while the kind is unknown. */
    val canCorrespond: Boolean get() = kind != null && kind != AgentKind.SYSTEM

    /**
     * The Memory tab: an agents admin always; a personal agent's memory for its owner (an
     * undisclosed owner on a listed personal agent is the viewer's own); a role agent's for
     * everyone who may read memory (the server hides the rows they lack).
     */
    val canViewMemory: Boolean
        get() = when {
            !has(MEMORY_READ) -> false
            isAgentsAdmin -> true
            kind == AgentKind.PERSONAL -> ownerUserId == null || ownerUserId == viewerId
            else -> true
        }

    /** The tabs this viewer sees, in order. */
    val visibleTabs: List<AgentTab>
        get() = AgentTab.entries.filter { t ->
            when (t) {
                AgentTab.OVERVIEW, AgentTab.KNOWLEDGE -> true
                AgentTab.SKILLS -> has(SKILLS_READ)
                AgentTab.ROUTINES -> has(ROUTINES_READ)
                AgentTab.MEMORY -> canViewMemory
                AgentTab.ACTIVITY, AgentTab.SETTINGS -> canAdminister
            }
        }

    /** The tab a link asked for when the viewer may open it, else Overview. */
    fun landingTab(asked: AgentTab?): AgentTab = asked?.takeIf { it in visibleTabs } ?: AgentTab.OVERVIEW

    val canCreateSkill: Boolean get() = canAdminister && has(SKILLS_WRITE)
    val canToggleAppSkills: Boolean get() = has(SKILLS_WRITE)
    val canCreateRoutine: Boolean get() = canAdminister && has(ROUTINES_WRITE)
    val canWriteRoutines: Boolean get() = has(ROUTINES_WRITE)
    val canWriteMemory: Boolean get() = canViewMemory && has(MEMORY_WRITE)
    val canAddToChannel: Boolean get() = canCorrespond && has(THREADS_WRITE)

    /** Archive (Settings > Advanced): an agents admin's act. */
    val canArchive: Boolean get() = isAgentsAdmin

    /** The App templates section: the viewer's own personal agent (an enabled template's routine is theirs). */
    val showsTemplates: Boolean get() = isOwner && has(ROUTINES_WRITE)

    companion object {
        const val AGENTS_ADMIN = "kernel:agents:admin"
        const val SKILLS_READ = "kernel:skills:read"
        const val SKILLS_WRITE = "kernel:skills:write"
        const val ROUTINES_READ = "kernel:routines:read"
        const val ROUTINES_WRITE = "kernel:routines:write"
        const val MEMORY_READ = "kernel:agent:memory:read"
        const val MEMORY_WRITE = "kernel:agent:memory:write"
        const val THREADS_WRITE = "kernel:threads:write"

        /** New agent (the directory's action). */
        fun canCreateAgent(scopes: List<String>): Boolean = TokenScopes.granted(AGENTS_ADMIN, scopes)
    }
}
