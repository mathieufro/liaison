// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.agents

import sh.liaison.core.calendar.CivilDate
import sh.liaison.core.calendar.TimeZones
import sh.liaison.core.calendar.WallTime

/** The schedule shapes the web's picker writes (`routines-store.ts` SchedulePreset). */
enum class SchedulePreset { DAILY, WEEKDAYS, WEEKLY, MONTHLY, CUSTOM }

/** A cron read back as a preset, a `HH:MM` time and a weekday (0 Sunday .. 6 Saturday). */
data class CronShape(val preset: SchedulePreset, val hour: Int, val minute: Int, val dayOfWeek: Int = 1) {
    val time: String get() = "${pad(hour)}:${pad(minute)}"
}

/**
 * How a routine's schedule reads, as a plan the platforms put words on (the web's
 * `describeSchedule`): never the raw cron for a preset shape, the event's label for an event
 * routine. The keys are the web's `kernel.agentUi.schedule.*`.
 */
sealed interface ScheduleText {
    data object None : ScheduleText
    data class Daily(val hour: Int, val minute: Int) : ScheduleText
    data class Weekdays(val hour: Int, val minute: Int) : ScheduleText
    /** [dayOfWeek] 0 Sunday .. 6 Saturday. */
    data class Weekly(val dayOfWeek: Int, val hour: Int, val minute: Int) : ScheduleText
    data class Monthly(val hour: Int, val minute: Int) : ScheduleText
    /** A hand-typed cron the presets do not cover: shown as written (the web does the same). */
    data class Custom(val cron: String) : ScheduleText
    data class WhenEvent(val label: String) : ScheduleText
    data object WhenAnyEvent : ScheduleText
    data object Once : ScheduleText
    data class OnceAt(val epochMs: Long) : ScheduleText
}

/** Routine schedules: cron presets both ways, the next fire, and how a schedule reads. */
object RoutineSchedule {
    /** `presetFromCron`: a five-field cron of a preset shape, else CUSTOM (09:00). */
    fun shapeOf(cron: String?): CronShape {
        val parts = cron.orEmpty().trim().split(Regex("\\s+"))
        if (parts.size != 5) return CronShape(SchedulePreset.CUSTOM, 9, 0)
        val (min, hr, dom, mon, dow) = parts
        val m = min.toIntOrNull()
        val h = hr.toIntOrNull()
        if (m == null || h == null || m !in 0..59 || h !in 0..23) return CronShape(SchedulePreset.CUSTOM, 9, 0)
        return when {
            dom == "*" && mon == "*" && dow == "*" -> CronShape(SchedulePreset.DAILY, h, m)
            dom == "*" && mon == "*" && dow == "1-5" -> CronShape(SchedulePreset.WEEKDAYS, h, m)
            dom == "1" && mon == "*" && dow == "*" -> CronShape(SchedulePreset.MONTHLY, h, m)
            dom == "*" && mon == "*" && dow.length == 1 && dow[0] in '0'..'6' -> CronShape(SchedulePreset.WEEKLY, h, m, dow.toInt())
            else -> CronShape(SchedulePreset.CUSTOM, h, m)
        }
    }

    /** `cronFromPreset`: the cron for a preset shape; null for CUSTOM (the person types it). */
    fun cronOf(preset: SchedulePreset, hour: Int, minute: Int, dayOfWeek: Int = 1): String? {
        val h = hour.coerceIn(0, 23)
        val m = minute.coerceIn(0, 59)
        return when (preset) {
            SchedulePreset.DAILY -> "$m $h * * *"
            SchedulePreset.WEEKDAYS -> "$m $h * * 1-5"
            SchedulePreset.WEEKLY -> "$m $h * * ${dayOfWeek.coerceIn(0, 6)}"
            SchedulePreset.MONTHLY -> "$m $h 1 * *"
            SchedulePreset.CUSTOM -> null
        }
    }

    /** A `HH:MM` field, or null when it is not a time. */
    fun parseTime(text: String): Pair<Int, Int>? {
        val m = Regex("^(\\d{1,2}):(\\d{2})$").matchEntire(text.trim()) ?: return null
        val h = m.groupValues[1].toInt()
        val min = m.groupValues[2].toInt()
        return if (h in 0..23 && min in 0..59) h to min else null
    }

    /** `describeRoutineEvent`: `app:entity:action` as "App: entity action". */
    fun eventLabel(event: String): String {
        val parts = event.split(":")
        if (parts.size != 3) return event
        fun words(s: String) = s.replace(Regex("[_-]+"), " ").trim()
        val app = words(parts[0])
        return "${app.replaceFirstChar { it.uppercaseChar() }}: ${words(parts[1])} ${words(parts[2])}"
    }

    /** How a routine's schedule reads (`describeSchedule`). */
    fun text(kind: String, cron: String?, runAt: String?, event: String?): ScheduleText = when (kind) {
        "event" -> if (event.isNullOrBlank()) ScheduleText.WhenAnyEvent else ScheduleText.WhenEvent(eventLabel(event))
        "scheduled" -> runAt?.let(::parseInstant)?.let { ScheduleText.OnceAt(it) } ?: ScheduleText.Once
        else -> {
            val trimmed = cron.orEmpty().trim()
            if (trimmed.isEmpty()) {
                ScheduleText.None
            } else {
                val s = shapeOf(trimmed)
                when (s.preset) {
                    SchedulePreset.DAILY -> ScheduleText.Daily(s.hour, s.minute)
                    SchedulePreset.WEEKDAYS -> ScheduleText.Weekdays(s.hour, s.minute)
                    SchedulePreset.WEEKLY -> ScheduleText.Weekly(s.dayOfWeek, s.hour, s.minute)
                    SchedulePreset.MONTHLY -> ScheduleText.Monthly(s.hour, s.minute)
                    SchedulePreset.CUSTOM -> ScheduleText.Custom(trimmed)
                }
            }
        }
    }

    /**
     * The next time a recurring routine fires after [nowMs], in [timezone] (an unknown zone
     * reads as UTC, as on the server). Null for a switched-off routine (it has no next run,
     * the web's rule), a non-recurring one, or a hand-typed cron the presets do not cover.
     */
    fun nextFire(enabled: Boolean, kind: String, cron: String?, timezone: String?, nowMs: Long): Long? {
        if (!enabled || kind != "recurring") return null
        val s = shapeOf(cron)
        if (s.preset == SchedulePreset.CUSTOM) return null
        val today = TimeZones.dateOf(nowMs, timezone)
        // At most a month and a week ahead covers every preset.
        for (offset in 0L..40L) {
            val day = today.plusDays(offset)
            if (!fires(s, day)) continue
            val at = TimeZones.instantOf(WallTime.of(day, s.hour, s.minute), timezone)
            if (at > nowMs) return at
        }
        return null
    }

    private fun fires(s: CronShape, day: CivilDate): Boolean = when (s.preset) {
        SchedulePreset.DAILY -> true
        SchedulePreset.WEEKDAYS -> day.weekday in 1..5
        SchedulePreset.WEEKLY -> day.weekday == s.dayOfWeek
        SchedulePreset.MONTHLY -> day.day == 1
        SchedulePreset.CUSTOM -> false
    }

    /** An ISO instant (`2026-12-02T09:00:00.000Z`, or with an offset) in epoch milliseconds. */
    fun parseInstant(iso: String?): Long? {
        val m = ISO.matchEntire(iso?.trim() ?: return null) ?: return null
        val (y, mo, d, h, mi, sec, frac, zone) = m.destructured
        val date = CivilDate(y.toInt(), mo.toInt(), d.toInt())
        val millis = frac.takeIf { it.isNotEmpty() }?.padEnd(3, '0')?.take(3)?.toInt() ?: 0
        val local = date.epochDay * DAY_MS + h.toLong() * 3_600_000 + mi.toLong() * 60_000 + (sec.ifEmpty { "0" }).toLong() * 1000 + millis
        val offset = when {
            zone.isEmpty() || zone == "Z" || zone == "z" -> 0L
            else -> {
                val sign = if (zone[0] == '-') -1 else 1
                val digits = zone.substring(1).replace(":", "")
                sign * (digits.take(2).toLong() * 60 + digits.drop(2).take(2).ifEmpty { "0" }.toLong()) * 60_000
            }
        }
        return local - offset
    }

    private const val DAY_MS = 86_400_000L
    private val ISO = Regex("^(\\d{4})-(\\d{2})-(\\d{2})[T ](\\d{2}):(\\d{2})(?::(\\d{2}))?(?:\\.(\\d{1,9}))?(Z|z|[+-]\\d{2}:?\\d{2})?$")
}

/** A routine's lifecycle status and a run's outcome as catalog keys (web `routine-status-copy.ts`). */
object RoutineStatus {
    private val ROUTINE = mapOf(
        "active" to "kernel.agents.status.active",
        "completed" to "kernel.agents.status.completed",
        "paused_user" to "kernel.agents.status.pausedUser",
        "paused_scope_mismatch" to "kernel.agents.status.pausedScopeMismatch",
        "paused_no_credits" to "kernel.agents.status.pausedNoCredits",
    )

    private val RUN = mapOf(
        "running" to "kernel.agents.status.running",
        "succeeded" to "kernel.agents.status.succeeded",
        "failed" to "kernel.agents.status.failed",
        "no_run" to "kernel.agents.status.noRun",
        "skipped_scope_mismatch" to "kernel.agents.status.skippedScopeMismatch",
        "skipped_no_credits" to "kernel.agents.status.skippedNoCredits",
        "waiting_approval" to "kernel.agents.status.waitingApproval",
        "waiting_mailbox" to "kernel.agents.status.waitingMailbox",
        "mailbox_wait_expired" to "kernel.agents.status.mailboxWaitExpired",
        "mailbox_wait_dismissed" to "kernel.agents.status.mailboxWaitDismissed",
    )

    /** The routine status's catalog key; null for a status no catalog names (show [humanize]). */
    fun routineKey(status: String): String? = ROUTINE[status]

    /** The run status's catalog key; null for a status no catalog names (show [humanize]). */
    fun runKey(status: String): String? = RUN[status]

    /** An unknown status with its underscores opened up, never a blank chip. */
    fun humanize(status: String): String = status.replace('_', ' ')

    /** The sentence under a stopped routine: the worker's own reason when it wrote one, else null (show the label). */
    fun stoppedReason(lastRunError: String?): String? = lastRunError?.trim()?.takeIf { it.isNotEmpty() }

    /**
     * A no-credits status. It shows no top-up or upgrade link on either platform (S14): the
     * screens have no such control to put next to it, and this flag lets a test say so.
     */
    fun isNoCredits(status: String?): Boolean = status == "paused_no_credits" || status == "skipped_no_credits"
}

private fun pad(n: Int): String = if (n < 10) "0$n" else "$n"
