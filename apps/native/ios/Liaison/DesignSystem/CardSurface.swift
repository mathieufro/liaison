// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// The one-container rule for cards.
///
/// A section is a header (plain text, an optional trailing count or link) plus ONE grouped
/// container. So:
/// - a card is never drawn inside another card: `liaisonCard()` draws its rounded surface
///   only at the outermost level and lays nested cards out flat, the outer card being the
///   container;
/// - a card is never stacked inside a system rounded group: a card placed in a `List`
///   goes through `cardRow()` (clear row background, no separator, full-width insets), and a
///   `Section` that holds card rows holds only card rows.
///
/// This file is the only place a card surface is painted (`CardRuleTests` holds it).
extension EnvironmentValues {
    /// True inside a card surface; a card drawn there lays out flat.
    @Entry var insideCard = false
}

enum CardSurface {
    /// Whether a card draws its own rounded surface: only when it is not already inside one.
    static func drawsChrome(insideCard: Bool) -> Bool { !insideCard }
}

private struct LiaisonCardModifier: ViewModifier {
    let radius: CGFloat
    @Environment(\.insideCard) private var insideCard

    func body(content: Content) -> some View {
        if CardSurface.drawsChrome(insideCard: insideCard) {
            content
                .environment(\.insideCard, true)
                .background(LiaisonColor.cardBackground, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
        } else {
            content
        }
    }
}

extension View {
    /// The card surface: the grouped card colour in a continuous rounded rectangle, drawn
    /// only when this view is not already inside a card (then it lays out flat).
    func liaisonCard(radius: CGFloat = LiaisonRadius.card) -> some View {
        modifier(LiaisonCardModifier(radius: radius))
    }

    /// The only sanctioned way to put a card in a `List`: the card is the row's container,
    /// so the row draws no background or separator of its own. `horizontal` is the inset a
    /// plain list needs (an inset-grouped list already insets its sections).
    func cardRow(horizontal: CGFloat = 0) -> some View {
        listRowInsets(EdgeInsets(top: 6, leading: horizontal, bottom: 6, trailing: horizontal))
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
    }
}
