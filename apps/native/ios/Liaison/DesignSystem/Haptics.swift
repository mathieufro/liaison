// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit

/// The app's haptics: the system feedback generators, played where an action lands, as
/// Messages, Mail and Slack do. A decision taken (approve: success, reject or deny: warning),
/// a message, reply or mail sent (a light tap), a failure (error), a view or filter picked
/// (selection), an Undo (a soft tap). Toggles, pickers and full swipes already play the
/// system's own. The system mutes them all when the person turned System Haptics off.
@MainActor
enum Haptics {
    enum Kind: String, Equatable, Sendable { case success, warning, error, selection, sent, undo }

    /// Tests read what played; nil in the app.
    static var recorder: ((Kind) -> Void)?

    static func play(_ kind: Kind) {
        recorder?(kind)
        switch kind {
        case .success: UINotificationFeedbackGenerator().notificationOccurred(.success)
        case .warning: UINotificationFeedbackGenerator().notificationOccurred(.warning)
        case .error: UINotificationFeedbackGenerator().notificationOccurred(.error)
        case .selection: UISelectionFeedbackGenerator().selectionChanged()
        case .sent: UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .undo: UIImpactFeedbackGenerator(style: .soft).impactOccurred()
        }
    }
}
