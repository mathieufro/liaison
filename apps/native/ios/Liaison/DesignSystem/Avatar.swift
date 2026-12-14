// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// A person's or an agent's picture, or their white initials on the web's palette: a person
/// on one of eight solid discs, an agent on one of eight gradients (never a person's colour).
/// An agent carries a small sparkle badge; its name is "{User}'s agent" as the
/// server gives it, never the person's own name.
struct Avatar: View {
    let name: String
    var image: Image?
    var isAgent = false
    var id: String?
    /// What picks the colour: a user or agent id when known, else the name.
    var seed: String?
    /// An agent's stored colour slot (`avatarColor`), when the read carried one.
    var agentColor: Int64?
    /// Base diameter at the default text size; scales with Dynamic Type up to `maxSize`.
    var baseSize: CGFloat = 40
    /// A disc, or a rounded square (a team conversation's author column, as Slack draws it).
    var outline: Outline = .circle

    enum Outline: Equatable {
        case circle
        case roundedSquare
    }

    /// The rounded square's corner, of its side.
    static let squareCornerFraction: CGFloat = 0.22

    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
    @Environment(\.colorSchemeContrast) private var contrast

    private var size: CGFloat { min(baseSize * scale, baseSize * 2) }

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            face
                .frame(width: size, height: size)
                .clipShape(clip)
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

    private var clip: AnyShape {
        switch outline {
        case .circle: AnyShape(Circle())
        case .roundedSquare: AnyShape(RoundedRectangle(cornerRadius: size * Self.squareCornerFraction, style: .continuous))
        }
    }

    @ViewBuilder private var face: some View {
        if let image {
            image.resizable().scaledToFill()
        } else {
            ZStack {
                fill
                Text(verbatim: Self.initials(for: name))
                    .font(.system(size: size * 0.38, weight: .semibold, design: .rounded))
                    .foregroundStyle(.white)
                    .minimumScaleFactor(0.5)
            }
        }
    }

    /// Increased contrast takes the gradient's darker stop as a solid fill.
    @ViewBuilder private var fill: some View {
        let key = seed ?? name
        if isAgent {
            let a = LiaisonColor.agent(key, stored: agentColor)
            if contrast == .increased {
                a.to
            } else {
                LinearGradient(colors: [a.from, a.to], startPoint: .topLeading, endPoint: .bottomTrailing)
            }
        } else {
            LiaisonColor.person(key)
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
