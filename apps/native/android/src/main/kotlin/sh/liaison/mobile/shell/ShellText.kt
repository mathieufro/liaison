// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shell

import android.icu.text.RelativeDateTimeFormatter
import android.icu.util.ULocale
import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import sh.liaison.core.agents.AppNames
import sh.liaison.mobile.R
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeFormatterBuilder
import java.time.temporal.ChronoField
import java.time.temporal.ChronoUnit
import java.util.Locale

/*
 * The shell's words for an app and a time (P2W-2): the app as people name it (the web's
 * catalog names, `kernel.capabilities.apps.<id>`), never its id, and one formatter for every
 * time, whatever ISO shape the app that wrote it used. Never the raw text.
 */

/** The catalog name of each app the web names (apps/web/src/lib/app-label.ts). */
private val APP_NAMES: Map<String, Int> = mapOf(
    "ads" to R.string.kernel_capabilities_apps_ads,
    "agreements" to R.string.kernel_capabilities_apps_agreements,
    "api-connector" to R.string.kernel_capabilities_apps_api_connector,
    "shipping" to R.string.kernel_capabilities_apps_shipping,
    "calendar" to R.string.kernel_capabilities_apps_calendar,
    "calls" to R.string.kernel_capabilities_apps_calls,
    "contacts" to R.string.kernel_capabilities_apps_contacts,
    "database" to R.string.kernel_capabilities_apps_database,
    "files" to R.string.kernel_capabilities_apps_files,
    "github" to R.string.kernel_capabilities_apps_github,
    "gitlab" to R.string.kernel_capabilities_apps_gitlab,
    "google-drive" to R.string.kernel_capabilities_apps_google_drive,
    "invoicing" to R.string.kernel_capabilities_apps_invoicing,
    "kernel" to R.string.kernel_capabilities_apps_kernel,
    "knowledge" to R.string.kernel_capabilities_apps_knowledge,
    "kpi" to R.string.kernel_capabilities_apps_kpi,
    "mail" to R.string.kernel_capabilities_apps_mail,
    "mcp-manager" to R.string.kernel_capabilities_apps_mcp_manager,
    "monitoring" to R.string.kernel_capabilities_apps_monitoring,
    "pennylane" to R.string.kernel_capabilities_apps_pennylane,
    "projects" to R.string.kernel_capabilities_apps_projects,
    "remediation" to R.string.kernel_capabilities_apps_remediation,
    "shopify" to R.string.kernel_capabilities_apps_shopify,
    "social" to R.string.kernel_capabilities_apps_social,
    "threads" to R.string.kernel_capabilities_apps_threads,
    "tickets" to R.string.kernel_capabilities_apps_tickets,
)

@StringRes
internal fun appNameRes(app: String): Int? = APP_NAMES[app.trim().replace('_', '-')]

/** The app's name on screen (a scope prefix's `mcp_manager` reads as `mcp-manager`); unknown: its id in words. */
@Composable
fun appDisplayName(app: String): String = appNameRes(app)?.let { stringResource(it) } ?: AppNames.humanize(app)

/** An agent's capability category (an app, or the wildcard) as the Overview chip reads it (web `categoryChip`). */
@Composable
fun capabilityName(category: String): String =
    if (category == AppNames.WILDCARD_CATEGORY || category == "*") stringResource(R.string.kernel_capabilities_everything) else appDisplayName(category)

/** ISO 8601 with or without an offset (none reads as UTC), a fraction of any length, or a date alone. */
private val DATE_TIME: DateTimeFormatter = DateTimeFormatterBuilder()
    .parseCaseInsensitive()
    .append(DateTimeFormatter.ISO_LOCAL_DATE_TIME)
    .optionalStart().appendOffset("+HH:MM:ss", "Z").optionalEnd()
    .optionalStart().appendOffset("+HHmm", "Z").optionalEnd()
    .optionalStart().appendOffset("+HH", "Z").optionalEnd()
    .toFormatter(Locale.ROOT)

/** [text] as an instant; a date alone is the start of that day in [zone]. Null when it is not a date. */
internal fun parseInstant(text: String, zone: ZoneId): Instant? {
    val t = text.trim().replace(' ', 'T')
    if (t.isEmpty()) return null
    if (t.length == 10) return runCatching { LocalDate.parse(t).atStartOfDay(zone).toInstant() }.getOrNull()
    return runCatching {
        val parsed = DATE_TIME.parse(t)
        if (parsed.isSupported(ChronoField.OFFSET_SECONDS)) OffsetDateTime.from(parsed).toInstant() else LocalDateTime.from(parsed).toInstant(ZoneOffset.UTC)
    }.getOrNull()
}

/** `2026-11-29T09:41:00Z` -> `09:41` today, else a short localized day (`28 Nov`); "" when it is not a date. */
internal fun shortTime(iso: String, zone: ZoneId = ZoneId.systemDefault(), today: LocalDate = LocalDate.now(zone)): String {
    val instant = parseInstant(iso, zone) ?: return ""
    return absoluteTime(instant, zone, today, Locale.getDefault(), withTime = iso.trim().length > 10)
}

/**
 * A list row's time, as Messages, Mail and Gmail say it: the time today, "Yesterday", the
 * weekday within the week, then the day ("28 Nov", with the year when it is not this one).
 * One formatter for the chats, mail and ticket rows, so the three lists read alike.
 */
fun rowTime(instant: Instant, zone: ZoneId, today: LocalDate, locale: Locale = Locale.getDefault()): String {
    val at = instant.atZone(zone)
    val day = at.toLocalDate()
    return when {
        day == today || day.isAfter(today) -> DateTimeFormatter.ofPattern(android.text.format.DateFormat.getBestDateTimePattern(locale, "jm"), locale).format(at)
        day == today.minusDays(1) -> RelativeDateTimeFormatter.getInstance(
            ULocale.forLocale(locale),
            null,
            RelativeDateTimeFormatter.Style.LONG,
            android.icu.text.DisplayContext.CAPITALIZATION_FOR_STANDALONE,
        ).format(RelativeDateTimeFormatter.Direction.LAST, RelativeDateTimeFormatter.AbsoluteUnit.DAY)
            // Some ICU builds ignore the standalone capitalisation context: a row starts with a capital.
            .replaceFirstChar { if (it.isLowerCase()) it.titlecase(locale) else it.toString() }
        day.isAfter(today.minusDays(7)) -> at.dayOfWeek.getDisplayName(java.time.format.TextStyle.SHORT, locale)
        else -> absoluteTime(instant, zone, today, locale, withTime = false)
    }
}

private fun absoluteTime(instant: Instant, zone: ZoneId, today: LocalDate, locale: Locale, withTime: Boolean): String {
    val at = instant.atZone(zone)
    val pattern = if (withTime && at.toLocalDate() == today) "jm" else if (at.year == today.year) "dMMM" else "dMMMy"
    val skeleton = android.text.format.DateFormat.getBestDateTimePattern(locale, pattern)
    return DateTimeFormatter.ofPattern(skeleton, locale).format(at)
}

/**
 * The time of a Home row, as iOS and the web say it: "now", "19 minutes ago", "2 hours ago",
 * "yesterday", "4 days ago", then the day ("1 Oct"). "" when [iso] is not a date.
 */
internal fun relativeTime(iso: String, now: Instant, zone: ZoneId, locale: Locale): String {
    val at = parseInstant(iso, zone) ?: return ""
    val f = RelativeDateTimeFormatter.getInstance(ULocale.forLocale(locale))
    val dateOnly = iso.trim().length == 10
    val seconds = Duration.between(at, now).seconds
    val today = now.atZone(zone).toLocalDate()
    val days = ChronoUnit.DAYS.between(at.atZone(zone).toLocalDate(), today)
    return when {
        seconds < -60 -> absoluteTime(at, zone, today, locale, withTime = !dateOnly)
        dateOnly && days == 0L -> f.format(RelativeDateTimeFormatter.Direction.THIS, RelativeDateTimeFormatter.AbsoluteUnit.DAY)
        !dateOnly && seconds < 60 -> f.format(RelativeDateTimeFormatter.Direction.PLAIN, RelativeDateTimeFormatter.AbsoluteUnit.NOW)
        !dateOnly && seconds < 3_600 -> f.format((seconds / 60).toDouble(), RelativeDateTimeFormatter.Direction.LAST, RelativeDateTimeFormatter.RelativeUnit.MINUTES)
        !dateOnly && seconds < 86_400 -> f.format((seconds / 3_600).toDouble(), RelativeDateTimeFormatter.Direction.LAST, RelativeDateTimeFormatter.RelativeUnit.HOURS)
        days <= 1L -> f.format(RelativeDateTimeFormatter.Direction.LAST, RelativeDateTimeFormatter.AbsoluteUnit.DAY)
        days < 7L -> f.format(days.toDouble(), RelativeDateTimeFormatter.Direction.LAST, RelativeDateTimeFormatter.RelativeUnit.DAYS)
        else -> absoluteTime(at, zone, today, locale, withTime = false)
    }
}
