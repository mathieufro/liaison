// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.connections

import kotlinx.serialization.Serializable
import sh.liaison.core.contract.ListMyNodesDataNodesItem

/** Where a computer is (web `useStatusLine().presence`): online, last seen when, or never. */
@Serializable
sealed interface Presence {
    @Serializable
    data object Online : Presence

    /** [at] is the ISO time; the screen words it relatively ("Last seen {when}"). */
    @Serializable
    data class LastSeen(val at: String) : Presence

    @Serializable
    data object Never : Presence
}

/** An agent that can run on a computer, and what it may do there (its level pin). */
@Serializable
data class ComputerAgent(val agentId: String, val name: String, val level: String)

/**
 * One computer of the person's (settings:kernel:computers): read only on the phone (D15), with
 * the counts the web's status line shows. [running] and [waiting] come from the person's
 * sessions on it; [folders] from the folders it shares; [agents] from the agents it runs.
 */
@Serializable
data class ComputerRow(
    val id: String,
    val name: String,
    val os: String?,
    val presence: Presence,
    val running: Int,
    val waiting: Int,
    val folders: List<String>,
    val agents: List<ComputerAgent>,
    val enabled: Boolean,
    val appVersion: String?,
) {
    companion object {
        /**
         * The row of [node]. [running] and [waiting] map node ids to the person's sessions in
         * those groups (absent: the node's own queue count, and nothing waiting); [agentNames]
         * names the agents of its level pins (an unknown id keeps the id hidden: "Agent").
         */
        fun of(
            node: ListMyNodesDataNodesItem,
            running: Map<String, Int>?,
            waiting: Map<String, Int>?,
            agentNames: Map<String, String>,
        ): ComputerRow =
            ComputerRow(
                id = node.id,
                name = node.name,
                os = node.os,
                presence = when {
                    node.online -> Presence.Online
                    node.lastSeenAt != null -> Presence.LastSeen(node.lastSeenAt)
                    else -> Presence.Never
                },
                running = running?.let { it[node.id] ?: 0 } ?: node.queue.running.toInt(),
                waiting = waiting?.get(node.id) ?: 0,
                folders = node.sharedFolderNames.orEmpty().sortedBy { it.lowercase() },
                agents = node.levelPins.orEmpty().mapNotNull { pin ->
                    agentNames[pin.agentId]?.let { ComputerAgent(pin.agentId, it, pin.level.wire) }
                }.sortedBy { it.name.lowercase() },
                enabled = node.enabled,
                appVersion = node.appVersion,
            )

        /** Counts of sessions per computer ([nodeIds], one per session row; null rows skip). */
        fun countByNode(nodeIds: List<String?>): Map<String, Int> = nodeIds.filterNotNull().groupingBy { it }.eachCount()
    }
}

/** What removing a computer answered. A 404 is done: it is no longer one of the person's. */
sealed interface RemoveOutcome {
    data object Removed : RemoveOutcome

    data class Refused(val message: String) : RemoveOutcome
}
