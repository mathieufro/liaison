// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// The attention feed's failed sources, the core's way (AttentionSources): a source the server
/// is recomputing reads as updating for a grace period, then as failed.
struct AttentionSourceSplit: Equatable, Sendable {
    let failed: [String]
    let updating: [String]
    /// When each source was first seen refreshing: hand it to the next split.
    let since: [String: Int64]

    /// How long to wait before reading the feed again while a source is updating.
    static var recheck: Duration { .milliseconds(AttentionSources.shared.UPDATING_RECHECK_MS) }

    static func of(_ errors: [AttentionSourceError], since: [String: Int64], now: Date = Date()) -> AttentionSourceSplit {
        let split = AttentionSources.shared.split(
            errors: errors.map { AttentionSources.SourceError(app: $0.app, message: $0.message) },
            since: since.mapValues { KotlinLong(value: $0) },
            nowMillis: Int64(now.timeIntervalSince1970 * 1000))
        return AttentionSourceSplit(failed: split.failed, updating: split.updating,
                                    since: split.since.mapValues { $0.int64Value })
    }
}
