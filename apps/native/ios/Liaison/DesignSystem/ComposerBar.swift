// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// The message composer's chrome: attach, a growing text field and send, as
/// one group of system glass. No logic: the screen owns the text and actions.
///
/// At accessibility text sizes the field takes its own full-width row above
/// the two buttons, so what is typed stays readable.
struct ComposerBar: View {
    @Binding var text: String
    var id = "composer"
    var canSend: Bool
    let onAttach: () -> Void
    let onSend: () -> Void

    @ScaledMetric(relativeTo: .body) private var control: CGFloat = 44
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        GlassEffectContainer(spacing: 8) {
            if typeSize.isAccessibilitySize {
                VStack(spacing: 8) {
                    field
                    HStack {
                        attachButton
                        Spacer(minLength: 8)
                        sendButton
                    }
                }
            } else {
                HStack(alignment: .bottom, spacing: 8) {
                    attachButton
                    field
                    sendButton
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }

    private var attachButton: some View {
        Button(action: onAttach) {
            Image(systemName: "plus")
                .font(.body.weight(.semibold))
                .frame(width: control, height: control)
        }
        .buttonStyle(.glass)
        .buttonBorderShape(.circle)
        .accessibilityLabel(Text("native.kit.attach"))
        .accessibilityIdentifier("\(id).attach")
    }

    private var field: some View {
        TextField("native.kit.composerPlaceholder", text: $text, axis: .vertical)
            .font(.body)
            .lineLimit(1...6)
            .padding(.horizontal, 16)
            .padding(.vertical, 11)
            .frame(maxWidth: .infinity, minHeight: control, alignment: .leading)
            .glassEffect(
                .regular.interactive(),
                in: RoundedRectangle(cornerRadius: min(control / 2, 28), style: .continuous)
            )
            .layoutProbe("\(id).field")
            .accessibilityLabel(Text("native.kit.composerPlaceholder"))
            .accessibilityIdentifier("\(id).field")
    }

    private var sendButton: some View {
        Button(action: onSend) {
            Image(systemName: "arrow.up")
                .font(.body.weight(.bold))
                .foregroundStyle(LiaisonColor.onAccent)
                .frame(width: control, height: control)
        }
        .buttonStyle(.glassProminent)
        .buttonBorderShape(.circle)
        .tint(LiaisonColor.accent)
        .disabled(!canSend)
        .accessibilityLabel(Text("native.kit.send"))
        .accessibilityIdentifier("\(id).send")
    }
}
