// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.notifications

import kotlin.coroutines.cancellation.CancellationException
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.GetNotificationConversationsData
import sh.liaison.core.contract.GetNotificationSettingsData
import sh.liaison.core.contract.GetNotificationSettingsDataApprovalReminder
import sh.liaison.core.contract.GetNotificationSettingsDataDigestCadence
import sh.liaison.core.contract.GetNotificationSettingsDataKindModesValue
import sh.liaison.core.contract.GetOnCallData
import sh.liaison.core.contract.SetOnCallRequest
import sh.liaison.core.contract.UpdateNotificationSettingsRequest
import sh.liaison.core.contract.UpdateNotificationSettingsRequestWorkHours
import sh.liaison.core.contract.UpdateThreadStateRequest

/**
 * Settings > Notifications (the web's NotificationSettings: kinds, work hours, digest,
 * approval reminder, muted conversations, on call). Every write is targeted, as on the web:
 * one kind's mode, the cadence, the reminder, the work hours alone; each answers the whole
 * settings, which replace the shown ones.
 */
class NotificationSettingsClient(private val api: LiaisonApi) {
    @Throws(ApiError::class, CancellationException::class)
    suspend fun load(): GetNotificationSettingsData = api.getNotificationSettings()

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setMode(group: String, mode: KindMode): GetNotificationSettingsData =
        api.updateNotificationSettings(NotificationKinds.modePatch(group, mode))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setDigest(cadence: GetNotificationSettingsDataDigestCadence): GetNotificationSettingsData =
        api.updateNotificationSettings(UpdateNotificationSettingsRequest(digestCadence = cadence))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setApprovalReminder(frequency: GetNotificationSettingsDataApprovalReminder): GetNotificationSettingsData =
        api.updateNotificationSettings(UpdateNotificationSettingsRequest(approvalReminder = frequency))

    /** Work hours: `HH:mm` start and end, days 0 (Sunday) to 6. Refused locally when invalid. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setWorkHours(hours: WorkHoursDraft): GetNotificationSettingsData {
        require(hours.problem() == null) { "Invalid work hours: ${hours.problem()}" }
        return api.updateNotificationSettings(
            UpdateNotificationSettingsRequest(
                workHours = UpdateNotificationSettingsRequestWorkHours(
                    start = hours.start,
                    end = hours.end,
                    days = hours.days.sorted().map { it.toLong() },
                ),
            ),
        )
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun conversations(): GetNotificationConversationsData = api.getNotificationConversations()

    /** Unmute a conversation (thread state, as the web's list does). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun unmute(threadId: String) {
        api.updateThreadState(threadId, UpdateThreadStateRequest(isMuted = false))
    }

    /** Put a channel back to mentions only. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun mentionsOnly(threadId: String) {
        api.updateThreadState(threadId, UpdateThreadStateRequest(notifyAllPosts = false))
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun onCall(): GetOnCallData = api.getOnCall()

    /** Admins only (403 otherwise); an empty list puts the admins back on call. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setOnCall(userIds: List<String>): GetOnCallData = api.setOnCall(SetOnCallRequest(userIds.distinct()))
}

/** How a kind of notification reaches the person (rule 10). */
enum class KindMode(val key: String) {
    INTERRUPT("kernel.notificationSettings.kindModes.interrupt"),
    INBOX("kernel.notificationSettings.kindModes.inbox"),
    OFF("kernel.notificationSettings.kindModes.off"),
}

/** One heading of the kinds list and its rows, in the server's order. */
data class KindSection(val id: String, val labelKey: String?, val label: String, val kinds: List<KindRow>)

data class KindRow(val id: String, val labelKey: String, val label: String, val mode: KindMode)

object NotificationKinds {
    /** A kind's mode as shown (web `kindMode`): muted is off, else interrupt when computer or phone is on. */
    fun mode(data: GetNotificationSettingsData, group: String): KindMode {
        if (group in data.mutedGroups) return KindMode.OFF
        data.kindModes[group]?.let { return it.toKindMode() }
        val cells = data.grid[group].orEmpty()
        return if (cells["desktop"] == true || cells["push"] == true) KindMode.INTERRUPT else KindMode.INBOX
    }

    /** The targeted patch that sets a kind to a mode (web `kindModePatch`). */
    fun modePatch(group: String, mode: KindMode): UpdateNotificationSettingsRequest {
        if (mode == KindMode.OFF) return UpdateNotificationSettingsRequest(mutedGroups = mapOf(group to true))
        val on = mode == KindMode.INTERRUPT
        return UpdateNotificationSettingsRequest(
            mutedGroups = mapOf(group to false),
            grid = mapOf(group to mapOf("desktop" to on, "push" to on)),
        )
    }

    /** What the screen shows at once for a mode change, before the server answers (web `withKindMode`). */
    fun withMode(data: GetNotificationSettingsData, group: String, mode: KindMode): GetNotificationSettingsData {
        val muted = data.mutedGroups.toMutableList().apply { remove(group); if (mode == KindMode.OFF) add(group) }
        val grid = if (mode == KindMode.OFF) data.grid else data.grid + (
            group to (data.grid[group].orEmpty() + mapOf("desktop" to (mode == KindMode.INTERRUPT), "push" to (mode == KindMode.INTERRUPT)))
            )
        return data.copy(grid = grid, mutedGroups = muted, kindModes = data.kindModes + (group to mode.toWire()))
    }

    /**
     * The kinds by section, as the web lays them out: groups in no section first (no heading),
     * then each section with its groups; a section's group the server did not list is skipped.
     */
    fun sections(data: GetNotificationSettingsData): List<KindSection> {
        val byId = data.groups.associateBy { it.id }
        fun row(id: String) = byId[id]?.let { KindRow(it.id, "kernel.${it.labelKey}", it.label, mode(data, it.id)) }
        val sectioned = data.sections.flatMap { it.groups }.toSet()
        val loose = data.groups.filter { it.id !in sectioned }.mapNotNull { row(it.id) }
        return buildList {
            if (loose.isNotEmpty()) add(KindSection("", null, "", loose))
            for (s in data.sections) {
                val rows = s.groups.mapNotNull(::row)
                if (rows.isNotEmpty()) add(KindSection(s.id, "kernel.${s.labelKey}", s.label, rows))
            }
        }
    }

    private fun GetNotificationSettingsDataKindModesValue.toKindMode(): KindMode = when (this) {
        GetNotificationSettingsDataKindModesValue.INTERRUPT -> KindMode.INTERRUPT
        GetNotificationSettingsDataKindModesValue.OFF -> KindMode.OFF
        else -> KindMode.INBOX
    }

    private fun KindMode.toWire(): GetNotificationSettingsDataKindModesValue = when (this) {
        KindMode.INTERRUPT -> GetNotificationSettingsDataKindModesValue.INTERRUPT
        KindMode.INBOX -> GetNotificationSettingsDataKindModesValue.INBOX
        KindMode.OFF -> GetNotificationSettingsDataKindModesValue.OFF
    }
}

/** The work hours form: `HH:mm` times and days 0 (Sunday) to 6. */
data class WorkHoursDraft(val start: String, val end: String, val days: Set<Int>) {
    fun problem(): WorkHoursProblem? = when {
        !TIME.matches(start) || !TIME.matches(end) -> WorkHoursProblem.TIME
        start == end -> WorkHoursProblem.SAME
        days.isEmpty() || days.any { it !in 0..6 } -> WorkHoursProblem.DAYS
        else -> null
    }

    companion object {
        private val TIME = Regex("^([01]\\d|2[0-3]):[0-5]\\d$")

        fun of(data: GetNotificationSettingsData): WorkHoursDraft =
            WorkHoursDraft(data.workHours.start, data.workHours.end, data.workHours.days.map { it.toInt() }.toSet())
    }
}

enum class WorkHoursProblem(val key: String) {
    TIME("native.notifications.workHoursTime"),
    SAME("native.notifications.workHoursSame"),
    DAYS("native.notifications.workHoursDays"),
}
