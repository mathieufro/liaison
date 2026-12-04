// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.admin

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import sh.liaison.core.contract.GetAdminUserData
import sh.liaison.core.contract.GetDimensionCatalogDataItem
import sh.liaison.core.contract.GetScopeCatalogDataItem

/** One app's capabilities (web PermissionGrid.groupCatalog): its wildcard ("Full access") and its scopes, sorted. */
data class CapabilityGroup(val app: String, val wildcard: GetScopeCatalogDataItem?, val scopes: List<GetScopeCatalogDataItem>) {
    /** How many of the group's capabilities [granted] holds (a parent or `*` holds them all). */
    fun grantedCount(granted: Set<String>): Int {
        if ("*" in granted || (wildcard != null && wildcard.scope in granted)) return total
        return scopes.count { it.scope in granted }
    }

    val total: Int get() = scopes.size + (if (wildcard != null) 1 else 0)
}

object Capabilities {
    /** The catalog grouped by app, kernel first, then by app name; a group's scopes by name. */
    fun groups(catalog: List<GetScopeCatalogDataItem>): List<CapabilityGroup> {
        val scopes = LinkedHashMap<String, MutableList<GetScopeCatalogDataItem>>()
        val wildcards = HashMap<String, GetScopeCatalogDataItem>()
        for (entry in catalog) {
            if (entry.app == "*") continue
            val list = scopes.getOrPut(entry.app) { mutableListOf() }
            if (entry.scope == entry.app) wildcards[entry.app] = entry else list.add(entry)
        }
        return scopes.map { (app, list) -> CapabilityGroup(app, wildcards[app], list.sortedBy { it.scope }) }
            .sortedWith(compareBy<CapabilityGroup> { it.app != "kernel" }.thenBy { it.app })
    }

    /** [groups] narrowed to what [query] names (an app or a scope, or its description). */
    fun filter(groups: List<CapabilityGroup>, query: String): List<CapabilityGroup> {
        val q = query.trim().lowercase()
        if (q.isEmpty()) return groups
        return groups.mapNotNull { g ->
            if (g.app.lowercase().contains(q)) return@mapNotNull g
            val hit = g.scopes.filter { it.scope.lowercase().contains(q) || it.description.orEmpty().lowercase().contains(q) }
            if (hit.isEmpty()) null else g.copy(scopes = hit)
        }
    }
}

/**
 * A person's capability as the user page shows it ("What can this user do?"): granted
 * directly (a toggle the admin can take back), and/or inherited from roles ("Inherited via
 * {roles}", not removable here: change the role), or held by every member.
 */
data class EffectiveScope(val scope: String, val direct: Boolean, val viaRoles: List<String>, val everyMember: Boolean) {
    companion object {
        fun of(user: GetAdminUserData): List<EffectiveScope> =
            user.effectiveScopes.map { EffectiveScope(it.scope, it.direct, it.fromRoles, it.everyMember) }.sortedBy { it.scope }
    }
}

/**
 * A dimension grant as the user or role page shows it: the dimension's label and the values
 * granted here ([direct], removable) and through roles ([inherited], read-only).
 */
data class DimensionGrantRow(
    val key: String,
    val label: String,
    val direct: List<String>,
    val inherited: List<Pair<String, List<String>>>,
    /** The values the catalog offers to pick from, or null when it lists none (values from the app: edit on the web). */
    val choices: List<String>?,
) {
    companion object {
        /** A person's grants (`GET /api/admin/users/:id` dimensions) against the catalog, catalog order. */
        fun ofUser(user: GetAdminUserData, catalog: List<GetDimensionCatalogDataItem>): List<DimensionGrantRow> =
            catalog.map { c ->
                val held = user.dimensions[c.key]
                DimensionGrantRow(
                    key = c.key,
                    label = c.label,
                    direct = held?.direct.orEmpty(),
                    inherited = held?.inherited.orEmpty().map { it.roleName to it.values },
                    choices = c.values?.let { v -> c.order?.filter { it in v }?.plus(v.filterNot { it in c.order }) ?: v },
                )
            }

        /** A role's grants against the catalog. */
        fun ofRole(grants: Map<String, List<String>>, catalog: List<GetDimensionCatalogDataItem>): List<DimensionGrantRow> =
            catalog.map { c -> DimensionGrantRow(c.key, c.label, grants[c.key].orEmpty(), emptyList(), c.values) }
    }
}

/**
 * Set-style toggles that end in the last chosen state (charter roles: "Toggling a capability
 * twice quickly ends in the last chosen state"). Each key keeps the state last asked for;
 * one write per key runs at a time, and when it ends a differing newer wish is sent next.
 * [write] sends the target state (grant or revoke) and is safe to repeat; a revoke
 * answered 404 counts as done.
 */
class ToggleQueue(private val write: suspend (key: String, on: Boolean) -> Unit) {
    private val wanted = HashMap<String, Boolean>()
    private val sent = HashMap<String, Boolean>()
    private val locks = HashMap<String, Mutex>()
    private val guard = Mutex()

    /** The state [key] shows now: the last wish, else [server]. */
    fun shown(key: String, server: Boolean): Boolean = wanted[key] ?: server

    /** Asks for [key] to be [on]; returns once the server holds the last wish (or throws its failure, wish dropped). */
    suspend fun set(key: String, on: Boolean) {
        val lock = guard.withLock {
            wanted[key] = on
            locks.getOrPut(key) { Mutex() }
        }
        lock.withLock {
            while (true) {
                val target = guard.withLock { wanted[key] } ?: return
                if (sent[key] == target) {
                    guard.withLock { if (wanted[key] == target) wanted.remove(key) }
                    return
                }
                try {
                    write(key, target)
                } catch (e: Throwable) {
                    guard.withLock { if (wanted[key] == target) wanted.remove(key); sent.remove(key) }
                    throw e
                }
                sent[key] = target
            }
        }
    }

    /** Forgets what was sent (after a re-read, the server's answer is the truth). */
    suspend fun reset() = guard.withLock { sent.clear() }
}
