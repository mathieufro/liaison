// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// The one composer of the app (D34 addendum): a single enclosed, rounded box holding the
/// growing text field with its actions inside it: attach (+) at the leading edge, the screen's
/// extras (emoji, the wand, the microphone) and Send, a filled accent circle enabled only with
/// something to send, at the trailing edge. The field grows with the text up to six lines, then
/// scrolls. Every composer screen (a thread, a DM, an agent chat, an agent session, a ticket
/// reply) draws this box, so they all look and behave the same.
///
/// Empty, the box is one row. Once something is typed (`stacked`), and always at accessibility
/// text sizes, the field takes the box's whole first row and the actions a row beneath it, still
/// inside the box, so what is typed gets the full width instead of a strip between the buttons.
struct ComposerBox<Leading: View, Field: View, Trailing: View>: View {
    var id = "composer.box"
    /// Something is typed: the field goes full width above the actions.
    var stacked = false
    @ViewBuilder var leading: Leading
    @ViewBuilder var field: Field
    @ViewBuilder var trailing: Trailing

    @Environment(\.dynamicTypeSize) private var typeSize

    /// The actions stop growing at the largest standard size, as bar buttons do (their glyphs
    /// show large in the Large Content Viewer): four of them still fit one row at AX5, under
    /// the field, which keeps the full size.
    private var actionsLeading: some View {
        leading.dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    private var actionsTrailing: some View {
        trailing.dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    var body: some View {
        // One structure for both layouts, the field always in the same place: switching between
        // two separate stacks would rebuild the field and drop the keyboard on the first letter.
        let below = stacked || typeSize.isAccessibilitySize
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .bottom, spacing: 2) {
                if !below { actionsLeading }
                field.frame(maxWidth: .infinity, alignment: .leading)
                if !below { actionsTrailing }
            }
            if below {
                // The actions wrap to a second line when they do not fit beside each other.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 4) {
                        actionsLeading
                        Spacer(minLength: 4)
                        actionsTrailing
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        actionsLeading
                        HStack(spacing: 4) {
                            Spacer(minLength: 0)
                            actionsTrailing
                        }
                    }
                }
            }
        }
        .padding(4)
        .animation(.snappy(duration: 0.2), value: stacked)
        .composerBoxChrome()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }
}

extension View {
    /// The composer box's own look: continuous corners, a subtle fill and hairline that read in
    /// light and dark over the conversation behind it. The recorder line wears it too.
    func composerBoxChrome() -> some View { modifier(ComposerBoxChrome()) }
}

private struct ComposerBoxChrome: ViewModifier {
    @ScaledMetric(relativeTo: .body) private var radius: CGFloat = 24

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: min(radius, 30), style: .continuous)
        content
            .background(Color(uiColor: .secondarySystemBackground), in: shape)
            .overlay { shape.strokeBorder(Color(uiColor: .separator).opacity(0.6), lineWidth: 0.5) }
            .contentShape(shape)
    }
}

/// The field inside a composer box: no chrome of its own, it grows to six lines then scrolls.
/// Its margins belong to it (a screen's focus target covers them), so a touch beside the text
/// line lands on the field, not on the action next to it.
struct ComposerField: ViewModifier {
    @ScaledMetric(relativeTo: .body) private var control: CGFloat = 44

    func body(content: Content) -> some View {
        content
            .font(.body)
            .lineLimit(1...6)
            .padding(.vertical, 8)
            .frame(minHeight: control, alignment: .center)
            .padding(.leading, 12)
            .padding(.trailing, 6)
    }
}

/// A secondary action inside the box (attach, emoji, microphone): a glyph with a full-size target.
struct ComposerIconLabel: View {
    let systemImage: String
    var weight: Font.Weight = .regular
    @ScaledMetric(relativeTo: .body) private var control: CGFloat = 44

    var body: some View {
        Image(systemName: systemImage)
            .font(.title3.weight(weight))
            .foregroundStyle(.secondary)
            .frame(width: control, height: control)
            .contentShape(Rectangle())
            .accessibilityShowsLargeContentViewer()
    }
}

/// Send inside the box: a filled accent circle with something to send, a quiet circle without.
struct ComposerSendButton: View {
    var systemImage = "arrow.up"
    let enabled: Bool
    let label: Text
    var id = "composer.send"
    let action: () -> Void

    @ScaledMetric(relativeTo: .body) private var control: CGFloat = 44
    @ScaledMetric(relativeTo: .body) private var disc: CGFloat = 34

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.body.weight(.bold))
                .foregroundStyle(enabled ? LiaisonColor.onAccent : Color(uiColor: .tertiaryLabel))
                .frame(width: min(disc, control), height: min(disc, control))
                .background(Circle().fill(enabled ? LiaisonColor.accent : Color(uiColor: .tertiarySystemFill)))
                .frame(width: control, height: control)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .accessibilityShowsLargeContentViewer()
        .animation(.snappy(duration: 0.15), value: enabled)
        .accessibilityLabel(label)
        .accessibilityIdentifier(id)
    }
}

/// The plain composer: attach, the field and Send in the box. No logic: the screen owns the
/// text and actions.
struct ComposerBar: View {
    @Binding var text: String
    var id = "composer"
    var canSend: Bool
    let onAttach: () -> Void
    let onSend: () -> Void

    var body: some View {
        ComposerBox(id: "\(id).box", stacked: !text.isEmpty) {
            Button(action: onAttach) { ComposerIconLabel(systemImage: "plus", weight: .semibold) }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("native.kit.attach"))
                .accessibilityIdentifier("\(id).attach")
        } field: {
            TextField("native.kit.composerPlaceholder", text: $text, axis: .vertical)
                .modifier(ComposerField())
                .layoutProbe("\(id).field")
                .accessibilityLabel(Text("native.kit.composerPlaceholder"))
                .accessibilityIdentifier("\(id).field")
        } trailing: {
            ComposerSendButton(enabled: canSend, label: Text("native.kit.send"), id: "\(id).send", action: onSend)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }
}
