// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.dashboards

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import sh.liaison.core.cache.LiaisonCache
import sh.liaison.core.contract.GetDashboardBlockDataData
import sh.liaison.core.server.SessionScope

/** A dashboard as last read: the dashboard, and each block's last answer for the range shown. */
@Serializable
data class DashboardSnapshot(val dashboard: OpenDashboard, val blocks: Map<String, GetDashboardBlockDataData> = emptyMap())

/** A table as last read: its columns and the first page of rows (a search is never kept). */
@Serializable
data class TableSnapshot(val table: TableInfo, val rows: List<TableRow>, val nextCursor: String?)

/** A cached screen and whether it is stale (offline, or older than the cache's max age). */
data class CachedDashboards<T>(val value: T, val stale: Boolean, val fetchedAtMillis: Long?)

val DashboardsJson: Json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    encodeDefaults = true
}

/**
 * The dashboards screens' offline copies (S17): the index, each opened dashboard with its
 * blocks' last data and their Updated times, each table's first page. One snapshot per
 * screen in the core cache, per server, org and person, wiped with every other row at
 * sign-out or a server switch. The remembered range and filters live on the server
 * (viewer state); the copy only shows what was last drawn.
 */
class DashboardsCache(private val cache: LiaisonCache, private val scope: SessionScope) {
    fun index(): CachedDashboards<DashboardsIndex>? = read(INDEX, DashboardsIndex.serializer())

    fun putIndex(value: DashboardsIndex) = write(INDEX, value, DashboardsIndex.serializer())

    fun dashboard(id: String): CachedDashboards<DashboardSnapshot>? = read(dashboardKey(id), DashboardSnapshot.serializer())

    fun putDashboard(value: DashboardSnapshot) = write(dashboardKey(value.dashboard.view.id), value, DashboardSnapshot.serializer())

    fun forgetDashboard(id: String) = cache.removeSnapshot(scope, dashboardKey(id))

    fun table(id: String): CachedDashboards<TableSnapshot>? = read(tableKey(id), TableSnapshot.serializer())

    fun putTable(value: TableSnapshot) = write(tableKey(value.table.id), value, TableSnapshot.serializer())

    fun forgetTable(id: String) = cache.removeSnapshot(scope, tableKey(id))

    private fun <T> read(key: String, serializer: KSerializer<T>): CachedDashboards<T>? {
        val row = cache.snapshot(scope, key) ?: return null
        val value = runCatching { DashboardsJson.decodeFromString(serializer, row.value) }.getOrNull() ?: return null
        return CachedDashboards(value, row.stale, row.fetchedAtMillis)
    }

    private fun <T> write(key: String, value: T, serializer: KSerializer<T>) {
        cache.putSnapshot(scope, key, DashboardsJson.encodeToString(serializer, value))
    }

    private companion object {
        const val INDEX = "dashboards:index"

        fun dashboardKey(id: String) = "dashboards:dashboard:$id"

        fun tableKey(id: String) = "dashboards:table:$id"
    }
}
