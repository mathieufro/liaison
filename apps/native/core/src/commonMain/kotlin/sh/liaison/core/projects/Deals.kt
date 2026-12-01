// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.contract.GetDealBoardDataColumnsItemDealOutcome

/** What saving a lost reason answered. */
sealed interface LostReasonWrite {
    /** The deal is lost and carries the reason. */
    data object Saved : LostReasonWrite

    /** The reason was not kept (the deal is not lost); [message] is the tool's own words. */
    data class NotSaved(val message: String?) : LostReasonWrite

    /** Parked for approval: nothing ran yet. */
    data class Pending(val approvalRequestId: String?) : LostReasonWrite
}

/** A sum of one currency, in minor units (currencies are never added together). */
data class CurrencySum(val currency: String, val minor: Long)

/** What a deal card says about its amount. */
sealed interface DealAmount {
    /** The reader lacks deal access: "Needs deal access". */
    data object NeedsAccess : DealAmount

    /** No amount set: "No amount". */
    data object None : DealAmount

    /** [minor] of [currency], once or per [period] ("month", "year"). */
    data class Of(val minor: Long, val currency: String, val period: String) : DealAmount
}

/** How long a deal has been quiet: the column's order says it, no colour. */
sealed interface DealQuiet {
    data object ActiveToday : DealQuiet

    data class QuietFor(val days: Long) : DealQuiet
}

/** The deal board's readings, as the web's ProjectKanbanView and deal-api word them. */
object Deals {
    /** The board gives sums only to a reader with deal access. */
    fun hasDealAccess(board: DealBoard): Boolean = board.columns.any { it.sums != null }

    /** Open deals and their sum per currency (null sums: no deal access), from the open columns. */
    fun openTotals(board: DealBoard): Pair<Long, List<CurrencySum>?> {
        val open = board.columns.filter { it.dealOutcome == null }
        val count = open.sumOf { it.count }
        if (open.any { it.sums == null }) return count to null
        val by = mutableMapOf<String, Long>()
        open.forEach { c -> c.sums.orEmpty().forEach { s -> by[s.currency] = (by[s.currency] ?: 0) + s.sum_minor.toLong() } }
        return count to by.entries.sortedBy { it.key }.map { (c, m) -> CurrencySum(c, m) }
    }

    /** A column's sums (null: no deal access or none). */
    fun columnSums(column: DealColumn): List<CurrencySum>? = column.sums?.map { CurrencySum(it.currency, it.sum_minor.toLong()) }?.takeIf { it.isNotEmpty() }

    fun amount(board: DealBoard, deal: Deal): DealAmount {
        if (!hasDealAccess(board)) return DealAmount.NeedsAccess
        val a = deal.amount
        val minor = a?.amountMinor
        val currency = a?.currency
        return if (a == null || minor == null || currency.isNullOrBlank()) DealAmount.None else DealAmount.Of(minor.toLong(), currency, a.amountPeriod)
    }

    fun quiet(deal: Deal): DealQuiet? = deal.quietDays?.let { if (it <= 0) DealQuiet.ActiveToday else DealQuiet.QuietFor(it) }

    /** Won / lost on its date: only in an outcome column, with the deal's close date. */
    fun outcome(column: DealColumn, deal: Deal): Pair<Boolean, String>? {
        val closed = deal.closedAt ?: return null
        return when (column.dealOutcome) {
            GetDealBoardDataColumnsItemDealOutcome.WON -> true to closed
            GetDealBoardDataColumnsItemDealOutcome.LOST -> false to closed
            else -> null
        }
    }

    /** Whether moving a deal into [column] marks it lost (the reason is then asked, optional). */
    fun isLost(column: DealColumn): Boolean = column.dealOutcome == GetDealBoardDataColumnsItemDealOutcome.LOST

    /**
     * The `deals_update` answer to a lost reason: saved when the deal's outcome is lost. A
     * replay of a call that already ran (the same request key) carries no outcome: it ran with
     * `outcome: "lost"`, which saved the reason.
     */
    fun lostReasonAnswer(data: JsonElement): LostReasonWrite {
        val obj = when (data) {
            is JsonObject -> data
            is JsonPrimitive -> data.contentOrNull?.let { runCatching { Json.parseToJsonElement(it) as? JsonObject }.getOrNull() }
            else -> null
        }
        val outcome = (obj?.get("outcome") as? JsonPrimitive)?.contentOrNull
        if (obj != null && "outcome" in obj && outcome != "lost") {
            return LostReasonWrite.NotSaved((obj["message"] as? JsonPrimitive)?.contentOrNull)
        }
        return LostReasonWrite.Saved
    }

    /**
     * A refused deal move put back: [taskId] returns to [fromStatusId] in [current], the board
     * as it is now (a realtime refetch may have replaced it during the move); nothing else changes.
     */
    fun putBack(current: DealBoard, taskId: String, fromStatusId: String): DealBoard = applyMove(current, taskId, fromStatusId)

    /** The column a deal is in now. */
    fun columnOf(board: DealBoard, taskId: String): DealColumn? = board.columns.firstOrNull { c -> c.deals.any { it.taskId == taskId } }

    /**
     * The board once [taskId] moved to [statusId] (optimistic): the card leaves its column
     * and joins the end of the target, the counts follow. The refetch replaces it.
     */
    fun applyMove(board: DealBoard, taskId: String, statusId: String): DealBoard {
        val from = columnOf(board, taskId) ?: return board
        if (from.statusId == statusId) return board
        val deal = from.deals.first { it.taskId == taskId }
        return board.copy(
            columns = board.columns.map { c ->
                when (c.statusId) {
                    from.statusId -> c.copy(deals = c.deals.filter { it.taskId != taskId }, count = (c.count - 1).coerceAtLeast(0))
                    statusId -> c.copy(deals = c.deals + deal, count = c.count + 1)
                    else -> c
                }
            },
        )
    }
}
