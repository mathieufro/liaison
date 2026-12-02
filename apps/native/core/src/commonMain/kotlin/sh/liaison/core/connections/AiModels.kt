// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.connections

import sh.liaison.core.contract.GetAiModelsData
import sh.liaison.core.contract.GetAiModelsDataModelsItem
import sh.liaison.core.contract.GetAiModelsDataProvidersItem
import sh.liaison.core.contract.GetHistorySettingsData
import sh.liaison.core.contract.GetMediaAnalysisSettingsData
import sh.liaison.core.contract.GetOrgData
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/** A provider without a usable key, and how many models wait for one ("{provider}: add an API key to use {count} models"). */
data class LockedProvider(val provider: GetAiModelsDataProvidersItem, val waiting: Int)

/** A model's capability chips, in the web's order. */
enum class ModelChip { AUTO, TOOLS, NO_TOOLS, REASONING, GONE, KEY_REMOVED }

/** One row of "Models switched on". */
data class ModelRow(
    val model: GetAiModelsDataModelsItem,
    val providerLabel: String,
    val chips: List<ModelChip>,
    /** Auto runs it: the switch is locked on ("Auto runs this model…"). */
    val autoLocked: Boolean,
    /** An added model (OpenRouter, own server) that can be removed. */
    val removable: Boolean,
)

/**
 * The Models page derived from `GET /api/settings/ai/models` (web AiModelsSettings): which models
 * are listed, which providers wait for a key, which models Auto may run, whether Auto fell back.
 * Keys show their masked state only; nothing secret is in here.
 */
class AiModelsView(val data: GetAiModelsData, private val ownServerLabel: String) {
    private val providers = data.providers.associateBy { it.provider }

    /** A model its provider can run (a usable key, the deployment's, or the org's own server). */
    fun runnable(m: GetAiModelsDataModelsItem): Boolean = m.provider == CUSTOM || providers[m.provider]?.usable == true

    /** Listed (D18): what can run, plus an added model or Auto's choice whose provider lost its key. */
    fun listed(m: GetAiModelsDataModelsItem): Boolean = runnable(m) || !m.native || m.key == data.auto.modelKey

    val models: List<ModelRow>
        get() = data.models.filter(::listed).map { m ->
            val auto = m.key == data.auto.resolvedKey
            ModelRow(
                model = m,
                providerLabel = providerLabel(m),
                chips = buildList {
                    if (auto) add(ModelChip.AUTO)
                    add(if (m.tools) ModelChip.TOOLS else ModelChip.NO_TOOLS)
                    if (m.reasoning.allowedLevels.size > 1) add(ModelChip.REASONING)
                    if (m.unavailableSince != null) add(ModelChip.GONE)
                    if (!runnable(m)) add(ModelChip.KEY_REMOVED)
                },
                autoLocked = auto,
                removable = !m.native,
            )
        }

    val onCount: Int get() = models.count { it.model.enabled }

    val usableProviders: List<GetAiModelsDataProvidersItem> get() = data.providers.filter { it.usable }

    /** Providers without a usable key, each with the models that wait for one (none on a managed server). */
    fun lockedProviders(managed: Boolean): List<LockedProvider> =
        if (managed) emptyList()
        else data.providers.filter { !it.usable }.map { p -> LockedProvider(p, data.models.count { it.provider == p.provider && !listed(it) }) }

    /** The models Auto can be set to. */
    val autoChoices: List<GetAiModelsDataModelsItem> get() = data.models.filter { it.enabled && runnable(it) }

    /** Auto's choice is off or keyless: it runs [resolvedName] instead ("Auto runs {resolved} because {chosen}…"). */
    val autoFellBack: Boolean get() = data.auto.modelKey != null && data.auto.modelKey != data.auto.resolvedKey

    fun nameOf(key: String?): String = key?.let { k -> data.models.firstOrNull { it.key == k }?.displayName ?: k }.orEmpty()

    val resolvedName: String get() = nameOf(data.auto.resolvedKey)

    private fun providerLabel(m: GetAiModelsDataModelsItem): String =
        if (m.provider == CUSTOM) data.servers.firstOrNull { it.id == serverIdOf(m.key) }?.name ?: ownServerLabel
        else providers[m.provider]?.label ?: m.providerLabel

    companion object {
        const val CUSTOM = "custom"

        /** An own-server model key `custom:<serverId>:<name>`'s server id. */
        fun serverIdOf(key: String): String? = key.split(':').takeIf { it.size >= 3 && it[0] == CUSTOM }?.get(1)

        /** The web's context cell: `1.2M`, `128K`, or the number. */
        fun contextLabel(tokens: Long?): String = when {
            tokens == null || tokens <= 0 -> ""
            tokens >= 1_000_000 -> {
                val tenths = (tokens + 50_000) / 100_000
                if (tenths % 10 == 0L) "${tenths / 10}M" else "${tenths / 10}.${tenths % 10}M"
            }
            tokens >= 1000 -> "${(tokens + 500) / 1000}K"
            else -> tokens.toString()
        }
    }
}

/** A switch or Auto change the server refused because of Auto (`auto_model`), or another failure. */
sealed interface AiChange {
    data object Done : AiChange

    /** 409 `auto_model`: the server's guard (Auto would have nothing to run, a key Auto runs on). */
    data object AutoConflict : AiChange

    data class Failed(val message: String) : AiChange
}

/** The conversation history budget form (web HistorySection): thousands of tokens, range checked. */
data class HistoryBudget(val settings: GetHistorySettingsData) {
    val minK: Long get() = settings.minBudgetTokens / 1000
    val maxK: Long get() = settings.maxBudgetTokens / 1000
    val defaultK: Long get() = settings.defaultBudgetTokens / 1000

    /** The current value in thousands (the default when none is set). */
    val currentK: Long get() = (settings.budgetTokens ?: settings.defaultBudgetTokens) / 1000

    /** The tokens [typed] thousands make, or null when it is not a whole number in range. */
    fun tokensOf(typed: String): Long? = typed.trim().toLongOrNull()?.takeIf { it in minK..maxK }?.let { it * 1000 }
}

/** Blocked hosts edits (web BlockedHostsSection): set-style, the whole list each time. */
object BlockedHosts {
    /** `BLOCKED_HOSTS_MAX` (packages/shared). */
    const val MAX = 20

    fun add(hosts: List<String>, host: String): List<String>? {
        val h = host.trim()
        if (h.isEmpty() || hosts.any { it.equals(h, ignoreCase = true) } || hosts.size >= MAX) return null
        return hosts + h
    }

    fun remove(hosts: List<String>, host: String): List<String> = hosts.filterNot { it == host }
}

/**
 * Untrusted web content protection (web AdminAgentSafetySettings): on is the org's non-off value
 * ("hardened" stays hardened when switched back on), off is `off`.
 */
data class ContentProtection(val value: String) {
    val on: Boolean get() = value != OFF

    /** What switching to [on] sends, keeping [lastOn] (the non-off value last seen). */
    fun next(on: Boolean, lastOn: String): String = if (on) lastOn else OFF

    companion object {
        const val OFF = "off"
        const val STANDARD = "standard"

        fun of(org: GetOrgData): ContentProtection =
            ContentProtection((org.settings["webContentProtection"] as? JsonPrimitive)?.contentOrNull ?: STANDARD)
    }
}

/** The media analysis 2x2 (tickets, mail) x (images, videos), set with one PUT of the whole. */
enum class MediaSurface { TICKETS, MAIL }

enum class MediaKind { IMAGE, VIDEO }

object MediaAnalysis {
    fun value(s: GetMediaAnalysisSettingsData, surface: MediaSurface, kind: MediaKind): Boolean {
        val m = if (surface == MediaSurface.TICKETS) s.tickets else s.mail
        return if (kind == MediaKind.IMAGE) m.image else m.video
    }

    fun flipped(s: GetMediaAnalysisSettingsData, surface: MediaSurface, kind: MediaKind): GetMediaAnalysisSettingsData {
        fun f(m: sh.liaison.core.contract.GetMediaAnalysisSettingsDataMail) =
            if (kind == MediaKind.IMAGE) m.copy(image = !m.image) else m.copy(video = !m.video)
        return if (surface == MediaSurface.TICKETS) s.copy(tickets = f(s.tickets)) else s.copy(mail = f(s.mail))
    }
}
