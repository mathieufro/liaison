// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// A person's or an agent's picture, or their initials on a quiet accent wash.
/// An agent carries a small sparkle badge; its name is "{User}'s agent" as the
/// server gives it, never the person's own name.
struct Avatar: View {
    let name: String
    var image: Image?
    var isAgent = false
    var id: String?
    /// Base diameter at the default text size; scales with Dynamic Type up to `maxSize`.
    var baseSize: CGFloat = 40

    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    private var size: CGFloat { min(baseSize * scale, baseSize * 2) }

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            face
                .frame(width: size, height: size)
                .clipShape(Circle())
            if isAgent {
                Image(systemName: "sparkle")
                    .font(.system(size: size * 0.24, weight: .semibold))
                    .foregroundStyle(LiaisonColor.onAccent)
                    .frame(width: size * 0.42, height: size * 0.42)
                    .background(LiaisonColor.accent, in: Circle())
                    .overlay(Circle().stroke(Color(uiColor: .systemBackground), lineWidth: 2))
                    .offset(x: size * 0.06, y: size * 0.06)
                    .accessibilityHidden(true)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(isAgent ? LiaisonStrings.agentAvatarLabel(name) : name)
        .accessibilityAddTraits(.isImage)
        .accessibilityIdentifier(id ?? "")
    }

    @ViewBuilder private var face: some View {
        if let image {
            image.resizable().scaledToFill()
        } else {
            ZStack {
                // An opaque disc under the wash: on a selected row (the accent fill) a bare wash and
                // accent initials would vanish into the selection.
                Color(uiColor: .systemBackground)
                LiaisonColor.accentWash
                Text(verbatim: Self.initials(for: name))
                    .font(.system(size: size * 0.38, weight: .semibold, design: .rounded))
                    .foregroundStyle(LiaisonColor.accent)
                    .minimumScaleFactor(0.5)
            }
        }
    }

    /// Up to two initials: the first letter or digit of the first and last words. Punctuation is
    /// never an initial ("Scheduled job (Invoicing)" is SI, not "S("); a word with none counts for nothing.
    static func initials(for name: String) -> String {
        let firsts = name.split(whereSeparator: { $0.isWhitespace || $0 == "-" })
            .compactMap { $0.first(where: { $0.isLetter || $0.isNumber }) }
        guard let first = firsts.first else { return "" }
        guard firsts.count > 1, let last = firsts.last else { return String(first).uppercased() }
        return (String(first) + String(last)).uppercased()
    }
}
