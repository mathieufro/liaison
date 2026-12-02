// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.dashboards

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.realtime.RealtimeEvent

/**
 * What a realtime frame means for the dashboards screens (the kernel's `dashboard`,
 * `dashboard_table` and `dashboard_table_row` events, sent only to the people who can see
 * them; the frame carries ids only). The open view and the index read again; a grid being
 * edited waits until the edit is saved.
 */
sealed interface DashboardChange {
    data class Dashboard(val dashboardId: String, val action: String) : DashboardChange

    /** A table itself changed (columns, settings, sharing, deleted). */
    data class Table(val tableId: String, val action: String) : DashboardChange

    /** A table's row changed. */
    data class Rows(val tableId: String, val rowId: String?) : DashboardChange

    /** The socket resumed without what it missed: every screen reads again. */
    data object Resync : DashboardChange

    /** Whether the index re-reads. */
    val concernsIndex: Boolean get() = this is Dashboard || this is Table || this == Resync

    fun concernsDashboard(id: String): Boolean = this == Resync || (this is Dashboard && dashboardId == id)

    fun concernsTable(id: String): Boolean = this == Resync || (this is Table && tableId == id) || (this is Rows && tableId == id)

    companion object {
        fun of(event: RealtimeEvent): DashboardChange? {
            if (event is RealtimeEvent.ResyncRequired) return Resync
            if (event !is RealtimeEvent.Event) return null
            val p = event.payload
            if (p.app != "kernel") return null
            val data = p.data as? JsonObject
            fun str(key: String) = (data?.get(key) as? JsonPrimitive)?.contentOrNull
            return when (p.entity) {
                "dashboard" -> (p.entityId ?: str("id"))?.let { Dashboard(it, p.action) }
                "dashboard_table" -> (str("tableId") ?: p.entityId)?.let { Table(it, p.action) }
                "dashboard_table_row" -> str("tableId")?.let { Rows(it, str("rowId") ?: p.entityId) }
                else -> null
            }
        }
    }
}
