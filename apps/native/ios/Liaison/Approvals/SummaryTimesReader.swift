// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

enum ReaderTimes {
    /// How this device writes an approval summary's times (web `localizeApprovalText`, walk
    /// finding P8-F32): a medium date and short time in the device's language, zone and 12/24-hour
    /// setting, and the "Last message: {when}" line in the app's language.
    static func summary(locale: Locale = .current, timeZone: TimeZone = .current) -> SummaryTimes {
        var style = Date.FormatStyle(date: .abbreviated, time: .shortened, locale: locale, timeZone: timeZone)
        style.calendar = Calendar(identifier: .gregorian)
        return SummaryTimes(
            format: { ms in Date(timeIntervalSince1970: Double(ms.int64Value) / 1000).formatted(style) },
            lastMessage: { when in String(format: String(localized: "kernel.approvalsUi.tpl.lastMessage"), when) })
    }
}
