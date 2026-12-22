// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// The one prominent action of a screen or card: system prominent glass tinted
/// with the brand accent.
struct PrimaryButton: View {
    let title: LocalizedStringKey
    var systemImage: String?
    /// Accessibility identifier (the test id).
    let id: String
    var fullWidth = false
    /// One line at its natural width (a row of actions side by side): never wrapped mid-word.
    var singleLine = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            ButtonLabel(title: title, systemImage: systemImage, fullWidth: fullWidth, singleLine: singleLine)
                .foregroundStyle(LiaisonColor.onAccent)
        }
        .buttonStyle(.glassProminent)
        .tint(LiaisonColor.accent)
        .controlSize(.large)
        .accessibilityIdentifier(id)
    }
}

/// Any other action: system regular glass.
struct SecondaryButton: View {
    let title: LocalizedStringKey
    var systemImage: String?
    let id: String
    var fullWidth = false
    var singleLine = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            ButtonLabel(title: title, systemImage: systemImage, fullWidth: fullWidth, singleLine: singleLine)
        }
        .buttonStyle(.glass)
        .controlSize(.large)
        .accessibilityIdentifier(id)
    }
}

/// A label that wraps at large text sizes instead of truncating.
private struct ButtonLabel: View {
    let title: LocalizedStringKey
    let systemImage: String?
    let fullWidth: Bool
    var singleLine = false

    var body: some View {
        Group {
            if let systemImage {
                Label(title, systemImage: systemImage)
            } else {
                Text(title)
            }
        }
        .multilineTextAlignment(.center)
        .lineLimit(singleLine ? 1 : nil)
        .fixedSize(horizontal: singleLine, vertical: true)
        .frame(maxWidth: fullWidth ? .infinity : nil)
    }
}
