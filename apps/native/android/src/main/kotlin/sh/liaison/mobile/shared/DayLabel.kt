// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shared

import java.time.format.DateTimeFormatter
import java.util.Locale

/** The locale's own order for a day and month without a year: "Aug 31" in en-US, "31 août" in fr-FR. */
fun dayMonthFormatter(locale: Locale): DateTimeFormatter =
    DateTimeFormatter.ofPattern(android.text.format.DateFormat.getBestDateTimePattern(locale, "MMMd"), locale)
