// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.agents

import sh.liaison.core.calendar.TimeZones
import sh.liaison.core.contract.ListRoutinesDataItem
import sh.liaison.core.realtime.RealtimeEvent

/**
 * The agents core in shapes Swift reads without default arguments, generics or the JSON
 * types crossing: the access rules from plain values, a routine's schedule and status keys,
 * the list sections at a given instant, a form from a routine, a realtime frame applied.
 * Android reads the Kotlin types directly and does not need it.
 */
object SwiftAgents {
    /** The access rules for a page: [kind] the wire kind (`role`, `personal`, `system`) or null while unknown. */
    fun access(kind: String?, ownerUserId: String?, viewerId: String?, scopes: List<String>): AgentAccess =
        AgentAccess(AgentKind.of(kind), ownerUserId, viewerId, scopes)

    /** The tab a link's sub route names (null path: Overview), or null for an unknown one. */
    fun tab(path: String?): AgentTab? = AgentTab.ofPath(path)

    fun schedule(r: ListRoutinesDataItem): ScheduleText = RoutineSchedule.text(r.kind, r.cron, r.runAt, r.event)

    /** The routine's next fire after [nowMs] (epoch ms), or null (switched off, not recurring, custom cron). */
    fun nextFire(r: ListRoutinesDataItem, nowMs: Long): Long? = RoutineSchedule.nextFire(r.enabled, r.kind, r.cron, r.timezone, nowMs)

    fun sections(routines: List<ListRoutinesDataItem>, nowMs: Long): List<RoutineSection> = Routines.sections(routines, nowMs)

    /** The routine status's catalog key, or null (show [RoutineStatus.humanize]). */
    fun routineStatusKey(status: String): String? = RoutineStatus.routineKey(status)

    fun runStatusKey(status: String): String? = RoutineStatus.runKey(status)

    /** The New routine form in the device's zone. */
    fun newRoutine(): RoutineDraft = RoutineDraft.blank(TimeZones.device())

    /** The Edit form of [r] (its zone, else the device's). */
    fun editRoutine(r: ListRoutinesDataItem): RoutineDraft = RoutineDraft.of(r, TimeZones.device())

    /** A realtime frame as an agent change, or null when it is not one. */
    fun change(event: RealtimeEvent): AgentChange? = AgentChange.of(event)

    /** [routines] with [change] applied to the one row it names. */
    fun apply(routines: List<ListRoutinesDataItem>, change: AgentChange): List<ListRoutinesDataItem> = Routines.apply(routines, change)

    /** The colour an agent's disc wears (its stored slot, else the hash of its id). */
    fun color(agentId: String, stored: Long?): AgentColor = AgentColor.of(agentId, stored)

    /** Why a picture is refused before sending, or null. */
    fun pictureRefusal(contentType: String?, sizeBytes: Long): PictureRefusal? = AgentPicture.refusal(contentType, sizeBytes)
}
