// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.admin

import kotlin.math.ceil
import kotlin.time.Instant
import kotlinx.serialization.Serializable
import sh.liaison.core.contract.GetCreditBalanceData
import sh.liaison.core.contract.GetCreditUsageData
import sh.liaison.core.contract.ListCreditTransactionsDataItemsItem

/**
 * The Usage page's top card (web UsageSettings, S14): on a managed workspace, credits left
 * with their included and purchased parts and the period's reset; elsewhere none (the
 * page shows computed provider spend). "Running low" and "Depleted" are words, never an
 * alarm colour or banner (calm UI). No plan, upgrade, top-up or billing control, ever.
 */
data class CreditsCard(
    val total: String,
    val included: String,
    val purchased: String,
    val usedPercent: Double,
    val used: String,
    val available: String,
    /** Days until the period resets, or null when the server gives no end. */
    val resetsInDays: Int?,
    val level: CreditLevel,
) {
    companion object {
        /** The card for [b], or null when the workspace is not on managed credits. */
        fun of(b: GetCreditBalanceData, nowMs: Long): CreditsCard? {
            if (b.mode != "managed") return null
            val credits = b.credits ?: return null
            val period = b.period ?: return null
            val pct = period.usedPercent.coerceIn(0.0, 100.0)
            val days = period.end?.let { end ->
                val ms = runCatching { Instant.parse(end).toEpochMilliseconds() }.getOrNull() ?: return@let null
                maxOf(0, ceil((ms - nowMs) / 86_400_000.0).toInt())
            }
            return CreditsCard(
                total = credits.total,
                included = credits.included,
                purchased = credits.purchased,
                usedPercent = pct,
                used = period.usedThisPeriod,
                available = period.availableThisPeriod,
                resetsInDays = days,
                level = when {
                    pct >= 100 -> CreditLevel.DEPLETED
                    pct > 80 -> CreditLevel.RUNNING_LOW
                    else -> CreditLevel.OK
                },
            )
        }
    }
}

enum class CreditLevel(val key: String?) {
    OK(null),
    RUNNING_LOW("kernel.usage.runningLow"),
    DEPLETED("kernel.usage.depleted"),
}

/** A transaction's kind word (web TYPE_BADGES): purchases and resets are history, shown as text. */
object TransactionKind {
    fun key(type: String): String? = when (type) {
        "usage" -> "kernel.settingsUi.txn.usage"
        "tool_usage" -> "kernel.settingsUi.txn.tool"
        "top_up" -> "kernel.settingsUi.txn.topUp"
        "monthly_reset" -> "kernel.settingsUi.txn.reset"
        "refund" -> "kernel.settingsUi.txn.refund"
        // `byok_usage` reads "BYOK" on the web (not a word to translate).
        else -> null
    }

    /** The type filter's choices (web: All types, Usage, Top-up, Reset), wire value and catalog key. */
    val FILTERS: List<Pair<String, String>> = listOf(
        "usage" to "kernel.usage.typeUsage",
        "top_up" to "kernel.usage.typeTopUp",
        "monthly_reset" to "kernel.usage.typeReset",
    )
}

/** The transactions list's filters (web: user, model, type). */
@Serializable
data class UsageFilters(val userId: String? = null, val model: String? = null, val type: String? = null)

/**
 * The transactions loaded so far, cursor paged ("Load more" until the server says no more):
 * a row already listed keeps its first place.
 */
@Serializable
data class TransactionPages(
    val rows: List<ListCreditTransactionsDataItemsItem> = emptyList(),
    val cursor: String? = null,
    val hasMore: Boolean = false,
) {
    fun plus(items: List<ListCreditTransactionsDataItemsItem>, cursor: String?, hasMore: Boolean): TransactionPages {
        val seen = rows.mapTo(HashSet()) { it.id }
        // A page that brings nothing new ends the list (a cursor that does not move would loop).
        val fresh = items.filter { seen.add(it.id) }
        return TransactionPages(rows + fresh, cursor, hasMore && cursor != null && fresh.isNotEmpty())
    }
}

/** The activity chart's ranges (web: 7, 30, 90 days; daily up to 30, weekly beyond). */
enum class UsageRange(val days: Int) {
    WEEK(7),
    MONTH(30),
    QUARTER(90),
    ;

    val period: String get() = if (days <= 30) "daily" else "weekly"
}

/** One bar of the activity chart: the bucket's date and total, and its share of the tallest. */
data class UsageBar(val date: String, val total: String, val fraction: Double)

object UsageChart {
    /** The bars of [usage], oldest first; empty when nothing was used ("No usage data for this period"). */
    fun bars(usage: GetCreditUsageData): List<UsageBar> {
        val values = usage.buckets.map { it.total.toDoubleOrNull() ?: 0.0 }
        val max = values.maxOrNull() ?: 0.0
        if (max <= 0.0) return emptyList()
        return usage.buckets.zip(values).map { (b, v) -> UsageBar(b.date, b.total, v / max) }
    }

    /** The `from` and `to` days (`YYYY-MM-DD`, UTC) of [range] ending at [nowMs]. */
    fun window(range: UsageRange, nowMs: Long): Pair<String, String> {
        val to = Instant.fromEpochMilliseconds(nowMs).toString().substring(0, 10)
        val from = Instant.fromEpochMilliseconds(nowMs - range.days * 86_400_000L).toString().substring(0, 10)
        return from to to
    }
}
