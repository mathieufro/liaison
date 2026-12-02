// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.dashboards

import kotlinx.serialization.Serializable
import sh.liaison.core.contract.CreateDashboardDataSpecFiltersItem
import sh.liaison.core.contract.CreateDashboardDataSpecFiltersItemType

/** A dashboard filter as the spec defines it (edited on the web only, D22). */
@Serializable
data class FilterDef(val id: String, val label: String, val kind: Kind) {
    enum class Kind { SELECT, MULTI, TEXT }

    companion object {
        fun of(f: CreateDashboardDataSpecFiltersItem): FilterDef? = FilterDef(
            f.id,
            f.label,
            when (f.type) {
                CreateDashboardDataSpecFiltersItemType.SELECT -> Kind.SELECT
                CreateDashboardDataSpecFiltersItemType.MULTI -> Kind.MULTI
                CreateDashboardDataSpecFiltersItemType.TEXT -> Kind.TEXT
                CreateDashboardDataSpecFiltersItemType.UNKNOWN -> return null
            },
        )
    }
}

/**
 * The filter bar's values: each filter's chosen values (none: All), the dashboard's defaults
 * for Reset filters, and the map a block read sends (`f.<id>=value`). Values follow the
 * server's limits (50 per filter, 200 characters each). Immutable: every change is a new state.
 */
@Serializable
data class FilterState(val defs: List<FilterDef>, val values: Map<String, List<String>>, val defaults: Map<String, List<String>>) {
    /** The values of [id] (empty: All). */
    fun of(id: String): List<String> = values[id].orEmpty()

    /** The map sent with every read: only filters with a value, in spec order. */
    val request: Map<String, List<String>> get() = defs.mapNotNull { d -> values[d.id]?.takeIf { it.isNotEmpty() }?.let { d.id to it } }.toMap()

    /** Whether the values differ from the dashboard's defaults (Reset filters shows). */
    val changed: Boolean get() = defs.any { d -> norm(values[d.id]) != norm(defaults[d.id]) }

    /** [id] set to [chosen] (a select keeps one, text one trimmed line, a multi up to 50). */
    fun set(id: String, chosen: List<String>): FilterState {
        val def = defs.firstOrNull { it.id == id } ?: return this
        val clean = chosen.map { it.trim().take(MAX_VALUE) }.filter { it.isNotEmpty() }.distinct()
        val kept = when (def.kind) {
            FilterDef.Kind.MULTI -> clean.take(MAX_VALUES)
            else -> clean.take(1)
        }
        return copy(values = values + (id to kept))
    }

    /** A multi filter's [value] added or removed. */
    fun toggle(id: String, value: String): FilterState {
        val now = of(id)
        return set(id, if (value in now) now - value else now + value)
    }

    fun clear(id: String): FilterState = copy(values = values + (id to emptyList()))

    /** Back to the dashboard's defaults. */
    fun reset(): FilterState = copy(values = defs.associate { it.id to defaults[it.id].orEmpty() })

    private fun norm(v: List<String>?): List<String> = v.orEmpty().sorted()

    companion object {
        const val MAX_VALUES: Int = 50
        const val MAX_VALUE: Int = 200

        /** The bar for a dashboard: its filters, the values it opens on (remembered, else defaults). */
        fun of(filters: List<CreateDashboardDataSpecFiltersItem>?, values: Map<String, List<String>>, defaults: Map<String, List<String>>): FilterState {
            val defs = filters.orEmpty().mapNotNull(FilterDef::of)
            val ids = defs.map { it.id }.toSet()
            return FilterState(defs, values.filterKeys { it in ids }, defaults.filterKeys { it in ids })
        }
    }
}

/** A filter's offered values (the first 200, `q` narrowing them), or why they could not be read. */
data class FilterOptions(val values: List<String>, val truncated: Boolean, val failed: Boolean)
