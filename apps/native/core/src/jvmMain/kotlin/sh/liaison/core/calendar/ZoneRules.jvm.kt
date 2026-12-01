// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.calendar

internal actual fun platformZoneOffsetMillis(zone: String, epochMs: Long): Long? =
    try {
        java.time.ZoneId.of(zone).rules.getOffset(java.time.Instant.ofEpochMilli(epochMs)).totalSeconds * 1000L
    } catch (_: java.time.DateTimeException) {
        null
    }

internal actual fun platformDeviceZone(): String = java.util.TimeZone.getDefault().id
