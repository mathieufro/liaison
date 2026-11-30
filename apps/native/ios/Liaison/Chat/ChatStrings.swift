// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

extension LiaisonStrings {
    /// "3 replies", plural-aware (`native.chat.replyCount`).
    static func replyCount(_ count: Int) -> String {
        String.localizedStringWithFormat(NSLocalizedString("native.chat.replyCount", comment: ""), count)
    }

    /// The VoiceOver label of a reaction chip: "👍, 3 reactions".
    static func reactionLabel(_ emoji: String, _ count: Int) -> String {
        String.localizedStringWithFormat(NSLocalizedString("native.chat.reactionLabel", comment: ""), count, emoji)
    }
}
