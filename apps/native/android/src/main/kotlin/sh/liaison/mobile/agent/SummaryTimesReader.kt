// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import sh.liaison.core.approvals.SummaryTimes
import sh.liaison.mobile.R

/**
 * How this device writes an approval summary's times (web `localizeApprovalText`, walk finding
 * P8-F32): a medium date and a short time in the device's language and zone, on the device's
 * 12/24-hour setting; [lastMessage] is the "Last message: {when}" line in the app's language.
 */
internal fun summaryTimes(locale: Locale, zone: ZoneId, is24Hour: Boolean, lastMessage: (String) -> String): SummaryTimes {
    val pattern = android.text.format.DateFormat.getBestDateTimePattern(locale, if (is24Hour) "yMMMdHm" else "yMMMdhm")
    val formatter = DateTimeFormatter.ofPattern(pattern, locale).withZone(zone)
    return SummaryTimes(format = { ms -> formatter.format(Instant.ofEpochMilli(ms)) }, lastMessage = lastMessage)
}

/** [summaryTimes] for the current device settings. */
@Composable
internal fun rememberSummaryTimes(): SummaryTimes {
    val context = LocalContext.current
    val locale = LocalConfiguration.current.locales[0]
    val is24Hour = android.text.format.DateFormat.is24HourFormat(context)
    return remember(locale, is24Hour) {
        summaryTimes(locale, ZoneId.systemDefault(), is24Hour) { context.getString(R.string.kernel_approvalsUi_tpl_lastMessage, it) }
    }
}
