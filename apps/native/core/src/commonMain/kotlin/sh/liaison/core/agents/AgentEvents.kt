// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.agents

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.realtime.RealtimeEvent

/**
 * What a realtime frame means for the agent screens (web `agent-app.ts` wsHandlers): the
 * kernel's `skill` `updated`, `routine` `status` / `run_started` / `run_completed` / `update`.
 * A routine change patches the one row it names in place; a skill change re-reads the list.
 */
sealed interface AgentChange {
    data class SkillUpdated(val skillId: String?) : AgentChange

    /** A routine's lifecycle status moved. [hasLastRunError]: the frame named the reason (maybe null: cleared). */
    data class RoutineStatus(
        val routineId: String,
        val status: String?,
        val ranAt: String?,
        val lastRunError: String?,
        val hasLastRunError: Boolean,
    ) : AgentChange

    /** A run started ([status] "running") or finished: the row's last run, and the run history. */
    data class RoutineRun(val routineId: String, val runId: String?, val status: String?, val ranAt: String?) : AgentChange

    /** Switched on or off (by anyone). */
    data class RoutineEnabled(val routineId: String, val enabled: Boolean) : AgentChange

    /** Something else about a routine changed: re-read. */
    data class RoutineChanged(val routineId: String) : AgentChange

    /** The socket resumed without what it missed: every screen reads again. */
    data object Resync : AgentChange

    fun concernsRoutine(id: String): Boolean = when (this) {
        is RoutineStatus -> routineId == id
        is RoutineRun -> routineId == id
        is RoutineEnabled -> routineId == id
        is RoutineChanged -> routineId == id
        Resync -> true
        else -> false
    }

    companion object {
        fun of(event: RealtimeEvent): AgentChange? {
            if (event is RealtimeEvent.ResyncRequired) return Resync
            if (event !is RealtimeEvent.Event) return null
            val p = event.payload
            if (p.app != "kernel") return null
            val data = p.data as? JsonObject
            fun str(o: JsonObject?, key: String) = (o?.get(key) as? JsonPrimitive)?.contentOrNull
            return when (p.entity) {
                "skill" -> if (p.action == "updated") SkillUpdated(str(data, "skillId") ?: p.entityId) else null
                "routine" -> {
                    val id = str(data, "routineId") ?: p.entityId ?: return null
                    when (p.action) {
                        "status" -> RoutineStatus(
                            id,
                            str(data, "status"),
                            str(data, "ranAt") ?: str(data, "lastRunAt"),
                            str(data, "lastRunError"),
                            data?.containsKey("lastRunError") == true,
                        )
                        "run_started" -> RoutineRun(id, null, "running", str(data, "startedAt"))
                        "run_completed" -> {
                            val run = data?.get("run") as? JsonObject
                            RoutineRun(id, str(run, "id"), str(run, "status"), str(run, "ranAt"))
                        }
                        "update" -> {
                            val enabled = (data?.get("enabled") as? JsonPrimitive)?.takeIf { it !is JsonNull }?.booleanOrNull
                            if (enabled != null) RoutineEnabled(id, enabled) else RoutineChanged(id)
                        }
                        else -> RoutineChanged(id)
                    }
                }
                else -> null
            }
        }
    }
}
