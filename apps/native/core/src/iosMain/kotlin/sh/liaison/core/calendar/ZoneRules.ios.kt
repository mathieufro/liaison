// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.calendar

import platform.Foundation.NSDate
import platform.Foundation.NSTimeZone
import platform.Foundation.dateWithTimeIntervalSince1970
import platform.Foundation.localTimeZone
import platform.Foundation.timeZoneWithName

internal actual fun platformZoneOffsetMillis(zone: String, epochMs: Long): Long? {
    val tz = NSTimeZone.timeZoneWithName(zone) ?: return null
    return tz.secondsFromGMTForDate(NSDate.dateWithTimeIntervalSince1970(epochMs / 1000.0)) * 1000L
}

internal actual fun platformDeviceZone(): String = NSTimeZone.localTimeZone.name
