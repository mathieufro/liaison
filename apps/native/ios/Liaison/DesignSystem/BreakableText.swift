// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// An address (an email, a host) that wraps at large text sizes without a hyphen: a hyphen
/// inside "resonantaudiolabs.exam-ple" or "local-host" misstates the address (P2W-12). A
/// zero-width space between characters lets a line break anywhere, so the text never needs
/// one; VoiceOver reads the address as written.
struct BreakableText: View {
    let text: String

    init(_ text: String) { self.text = text }

    var body: some View {
        Text(verbatim: Self.breakable(text))
            .accessibilityLabel(Text(verbatim: text))
    }

    /// [text] with a zero-width space between its characters.
    static func breakable(_ text: String) -> String {
        text.map(String.init).joined(separator: "\u{200B}")
    }
}
