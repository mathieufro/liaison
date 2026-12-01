// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.api

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * What a built-in app tool answered ([LiaisonApi.runAppTool]): the tool's data, or the
 * approval its call parked on (nothing ran yet; the person sees it pending).
 */
sealed interface AppToolAnswer {
    /** The tool ran: its own answer. */
    data class Done(val data: JsonElement) : AppToolAnswer

    /** The call waits for approval: `blocked` names it (`approvalRequestId`, ...). */
    data class Blocked(val blocked: JsonElement) : AppToolAnswer

    companion object {
        /** Reads the envelope's `data`: `{ blocked }` alone is a parked call, as on the web. */
        fun of(data: JsonElement): AppToolAnswer {
            val obj = data as? JsonObject
            val blocked = obj?.get("blocked")
            return if (obj != null && obj.size == 1 && blocked != null) Blocked(blocked) else Done(data)
        }
    }
}

/** Whose settings: the workspace's (`org`) or the person's own (`user`). */
enum class AppSettingsScope { ORG, USER }
