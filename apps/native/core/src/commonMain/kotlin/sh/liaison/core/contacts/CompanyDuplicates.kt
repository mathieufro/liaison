// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.contacts

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.AppToolAnswer
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.ListCompaniesDataItem
import sh.liaison.core.contract.RouteSpec
import sh.liaison.core.contract.Routes

/** Why two companies look like one (the duplicate finder's `signal`). */
enum class DuplicateSignal(val wire: String, val reasonKey: String) {
    SAME_DOMAIN("same_domain", "contacts.companies.duplicateSameDomain"),
    SAME_NAME("same_name", "contacts.companies.duplicateSameName"),
    SAME_NAME_AND_DOMAIN("same_name_and_domain", "contacts.companies.duplicateBoth"),
    ;

    companion object {
        fun of(wire: String?): DuplicateSignal = entries.firstOrNull { it.wire == wire } ?: SAME_NAME_AND_DOMAIN
    }
}

/** The other company of a pair that looks like one (web `CompanyDuplicate`). */
data class CompanyDuplicate(val id: String, val name: String, val signal: DuplicateSignal)

/** What a merge weighs: an open deal, then more people, then the older company. */
data class MergeCandidate(
    val id: String,
    val name: String,
    val domain: String?,
    val hasOpenDeal: Boolean,
    val peopleCount: Long,
    /** ISO-8601, compared as text (the server writes one format). */
    val createdAt: String?,
) {
    companion object {
        fun of(c: ListCompaniesDataItem): MergeCandidate = MergeCandidate(c.id, c.name, c.domain, c.openDeal != null, c.peopleCount, c.createdAt)
    }
}

/** A merge or "keep them separate" answered: done, or parked for an approval (nothing changed yet). */
sealed interface CompanyWrite {
    data object Done : CompanyWrite

    data class Pending(val approvalId: String?) : CompanyWrite
}

/**
 * The company page's duplicate panel and "Merge with…" (web `CompanyDetail` DuplicatePanel,
 * MergeStrip and company-store): the pairs the duplicate finder returns, keep a pair apart
 * (or take that back), merge one company into another. The merged-away company is deleted
 * on the server; its people, deals and history move to the one kept.
 */
class CompanyDuplicatesClient(private val api: LiaisonApi) {
    /** Every pair the person can see, by company: each company lists the others it looks like. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun find(): Map<String, List<CompanyDuplicate>> =
        when (val answer = api.runAppTool(Routes.appToolContactsCompaniesFindDuplicates)) {
            is AppToolAnswer.Done -> CompanyMerge.pairs(answer.data)
            is AppToolAnswer.Blocked -> emptyMap()
        }

    /** "Keep them separate": the pair is no longer suggested; [undo] suggests it again. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun markNotSame(selfId: String, otherId: String, undo: Boolean = false): CompanyWrite =
        write(Routes.appToolContactsCompaniesMarkNotSame) {
            put("aId", selfId)
            put("bId", otherId)
            put("undo", undo)
        }

    /** Merges [sourceId] into [targetId]: the source is deleted. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun merge(sourceId: String, targetId: String): CompanyWrite =
        write(Routes.appToolContactsCompaniesMerge) {
            put("sourceId", sourceId)
            put("targetId", targetId)
        }

    /** "Merge with…": the companies matching [query] (8 at most, as on the web), [selfId] left out. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun search(query: String, selfId: String): List<MergeCandidate> {
        val q = query.trim()
        if (q.isEmpty()) return emptyList()
        return api.listCompanies(1, SEARCH_LIMIT, q).data.filter { it.id != selfId }.map(MergeCandidate::of)
    }

    private suspend fun write(route: RouteSpec, params: JsonObjectBuilder.() -> Unit): CompanyWrite =
        when (val answer = api.runAppTool(route, buildJsonObject(params))) {
            is AppToolAnswer.Done -> CompanyWrite.Done
            is AppToolAnswer.Blocked -> CompanyWrite.Pending(((answer.blocked as? JsonObject)?.get("approvalRequestId") as? JsonPrimitive)?.contentOrNull)
        }

    companion object {
        const val SEARCH_LIMIT: Int = 8
    }
}

object CompanyMerge {
    /** "Merge into" waits this long with Undo before it merges; leaving the page merges nothing. */
    const val HOLD_MS: Long = 8_000

    /**
     * The company a duplicate merge keeps: the established one (an open deal, else more people,
     * else the older one). On a minute-old copy's page that is the other company, never the copy.
     * [other] not read yet: this page's company.
     */
    fun survivor(here: MergeCandidate, other: MergeCandidate?): MergeCandidate {
        if (other == null) return here
        val otherWins = when {
            other.hasOpenDeal != here.hasOpenDeal -> other.hasOpenDeal
            other.peopleCount != here.peopleCount -> other.peopleCount > here.peopleCount
            else -> other.createdAt != null && here.createdAt != null && other.createdAt < here.createdAt
        }
        return if (otherWins) other else here
    }

    /** The finder's clusters (`{ clusters: [{ ids, names, signal }] }`) as pairs by company. */
    fun pairs(data: JsonElement): Map<String, List<CompanyDuplicate>> {
        val clusters = ((data as? JsonObject)?.get("clusters") as? JsonArray).orEmpty()
        val out = LinkedHashMap<String, MutableList<CompanyDuplicate>>()
        for (c in clusters) {
            val o = c as? JsonObject ?: continue
            val ids = (o["ids"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
            val names = (o["names"] as? JsonArray).orEmpty().map { (it as? JsonPrimitive)?.contentOrNull.orEmpty() }
            val a = ids.getOrNull(0) ?: continue
            val b = ids.getOrNull(1) ?: continue
            val signal = DuplicateSignal.of((o["signal"] as? JsonPrimitive)?.contentOrNull)
            out.getOrPut(a) { mutableListOf() } += CompanyDuplicate(b, names.getOrNull(1).orEmpty(), signal)
            out.getOrPut(b) { mutableListOf() } += CompanyDuplicate(a, names.getOrNull(0).orEmpty(), signal)
        }
        return out
    }

    /** The pairs once [a] and [b] are no longer suggested together (kept apart or merged). */
    fun forget(pairs: Map<String, List<CompanyDuplicate>>, a: String, b: String): Map<String, List<CompanyDuplicate>> =
        pairs.mapValues { (id, list) ->
            when (id) {
                a -> list.filterNot { it.id == b }
                b -> list.filterNot { it.id == a }
                else -> list
            }
        }.filterValues { it.isNotEmpty() }
}
