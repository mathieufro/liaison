// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.agents

import kotlinx.serialization.Serializable
import sh.liaison.core.contract.CreateAgentData
import sh.liaison.core.contract.CreateAgentRequest

/** The eight agent colours (web `--agent-avatar-<slot>-solid`, keys `kernel.agents.color*`), by slot. */
enum class AgentColor(val slot: Int, val rgb: Long, val key: String) {
    VIOLET(0, 0x7C3AED, "kernel.agents.colorViolet"),
    BLUE(1, 0x2563EB, "kernel.agents.colorBlue"),
    ORANGE(2, 0xEA580C, "kernel.agents.colorOrange"),
    GREEN(3, 0x16A34A, "kernel.agents.colorGreen"),
    PINK(4, 0xDB2777, "kernel.agents.colorPink"),
    TEAL(5, 0x0D9488, "kernel.agents.colorTeal"),
    RED(6, 0xDC2626, "kernel.agents.colorRed"),
    SLATE(7, 0x475569, "kernel.agents.colorSlate"),
    ;

    companion object {
        /** The disc an agent wears: its stored slot, else the hash of its id (web `avatarPaletteIndex`). */
        fun of(agentId: String?, stored: Long?): AgentColor {
            stored?.toInt()?.let { s -> entries.firstOrNull { it.slot == s }?.let { return it } }
            var hash = 0
            for (c in agentId.orEmpty()) hash = hash * 31 + c.code
            return entries[kotlin.math.abs(hash % entries.size)]
        }
    }
}

/** Why a picture is refused before it is sent (web `pictureTooLarge` / `pictureUnsupported`). */
enum class PictureRefusal { TOO_LARGE, UNSUPPORTED }

object AgentPicture {
    const val MAX_BYTES: Long = 5L * 1024 * 1024
    val TYPES: Set<String> = setOf("image/png", "image/jpeg", "image/webp", "image/gif")

    fun refusal(contentType: String?, sizeBytes: Long): PictureRefusal? = when {
        contentType?.lowercase() !in TYPES -> PictureRefusal.UNSUPPORTED
        sizeBytes > MAX_BYTES -> PictureRefusal.TOO_LARGE
        else -> null
    }
}

/**
 * A model the agent may run on, from `/api/credits/models`: [id] is its `key` (what the
 * web stores), [levels] the reasoning levels it takes (`off`, `low`, `medium`, `high`; empty:
 * no reasoning choice).
 */
@Serializable
data class ModelOption(val id: String, val name: String, val provider: String = "", val levels: List<String> = emptyList())

/** The model field: Auto (null), a listed model, or the stored one no longer offered here. */
sealed interface ModelChoice {
    data object Auto : ModelChoice
    data class Listed(val option: ModelOption) : ModelChoice

    /** "{model} (not available in this workspace)": kept as is until the person picks another. */
    data class Unavailable(val id: String) : ModelChoice

    companion object {
        fun of(stored: String?, options: List<ModelOption>): ModelChoice = when {
            stored.isNullOrBlank() -> Auto
            else -> options.firstOrNull { it.id == stored }?.let { Listed(it) } ?: Unavailable(stored)
        }
    }
}

/** The Settings form (name, colour, instructions, model, purpose): one PATCH with every field shown. */
@Serializable
data class SettingsDraft(
    val displayName: String = "",
    val purpose: String = "",
    val instructions: String = "",
    val modelId: String? = null,
    val color: Int? = null,
) {
    val canSave: Boolean get() = displayName.isNotBlank()

    fun update(): CreateAgentRequest = CreateAgentRequest(
        displayName = displayName.trim(),
        purpose = purpose.trim(),
        systemPrompt = instructions,
        modelPreference = modelId,
        avatarColor = color?.toLong(),
    )

    companion object {
        fun of(s: CreateAgentData): SettingsDraft = SettingsDraft(s.displayName, s.purpose, s.systemPrompt, s.modelPreference, s.avatarColor?.toInt())
    }
}

/** The New agent form (admins): the handle is fixed after creation. */
@Serializable
data class NewAgentDraft(val displayName: String = "", val handle: String = "", val purpose: String = "", val instructions: String = "") {
    /** The handle as sent: lowercase, with its leading `@`. */
    val wireHandle: String get() = "@" + handle.trim().removePrefix("@").lowercase()

    val handleValid: Boolean get() = HANDLE.matches(handle.trim().removePrefix("@").lowercase())

    val canCreate: Boolean get() = displayName.isNotBlank() && handleValid

    fun create(): CreateAgentRequest = CreateAgentRequest(
        displayName = displayName.trim(),
        handle = wireHandle,
        purpose = purpose.trim().ifEmpty { null },
        systemPrompt = instructions.ifBlank { null },
    )

    private companion object {
        // The server's HANDLE_RE without the `@`.
        val HANDLE = Regex("^[a-z0-9][a-z0-9_-]{0,30}$")
    }
}
