// SPDX-License-Identifier: FSL-1.1-ALv2
import Darwin
import Foundation
@preconcurrency import LiaisonCore

/// The device's clock that a wall-clock change does not move: time since boot counting sleep
/// (`CLOCK_MONOTONIC`, continuous on Darwin), and the boot session's UUID as its id. The
/// decision queue ages stored decisions and drives the Undo countdown with it.
final class DeviceMonotonicClock: MonotonicClock {
    func elapsedMs() -> Int64 {
        Int64(clock_gettime_nsec_np(CLOCK_MONOTONIC) / 1_000_000)
    }

    /// `kern.bootsessionuuid`: fixed for one boot whatever the wall clock does (`kern.boottime`
    /// is derived from wall time and moves when the clock is set, which would make one boot
    /// look like two).
    func bootId() -> String? { Self.bootSessionId() }

    static func bootSessionId() -> String? {
        var size = 0
        guard sysctlbyname("kern.bootsessionuuid", nil, &size, nil, 0) == 0, size > 1 else { return nil }
        var buffer = [CChar](repeating: 0, count: size)
        guard sysctlbyname("kern.bootsessionuuid", &buffer, &size, nil, 0) == 0 else { return nil }
        let id = String(cString: buffer)
        return id.isEmpty ? nil : id
    }
}

/// The Undo window a person using VoiceOver or Switch Control gets: more time to reach Undo
/// (WCAG 2.2.1), never shorter than the 8 s window.
enum DecisionWindow {
    static let assistiveMs: Int64 = 20_000

    static func ms(voiceOver: Bool, switchControl: Bool) -> Int64 {
        voiceOver || switchControl ? max(assistiveMs, DecisionQueue.companion.UNDO_WINDOW_MS) : DecisionQueue.companion.UNDO_WINDOW_MS
    }
}
