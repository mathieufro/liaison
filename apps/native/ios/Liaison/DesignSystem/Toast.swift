// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// A short, already localised confirmation ("Saved", "Reply sent").
struct ToastMessage: Identifiable, Equatable {
    let id = UUID()
    let text: String
    var systemImage = "checkmark"
}

/// The toast itself: calm, on system glass, dismissible by tap or VoiceOver action.
struct ToastView: View {
    let message: ToastMessage
    var id = "toast"
    var onDismiss: () -> Void = {}

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(alignment: .center, spacing: 10) {
            Image(systemName: message.systemImage)
                .foregroundStyle(LiaisonColor.accent)
                .accessibilityHidden(true)
            Text(message.text)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)
                .layoutProbe("\(id).text")
            Button(action: onDismiss) {
                Image(systemName: "xmark")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .frame(minWidth: 28, minHeight: 28)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("native.kit.dismiss"))
            .accessibilityIdentifier("\(id).dismiss")
        }
        .padding(.leading, 16)
        .padding(.trailing, 8)
        .padding(.vertical, 8)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: typeSize.isAccessibilitySize ? 20 : 100, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }
}

private struct ToastModifier: ViewModifier {
    @Binding var message: ToastMessage?
    var duration: Duration

    func body(content: Content) -> some View {
        content.overlay(alignment: .top) {
            if let message {
                ToastView(message: message) { self.message = nil }
                    .padding(.horizontal, 16)
                    .padding(.top, 8)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .task(id: message.id) {
                        AccessibilityNotification.Announcement(message.text).post()
                        try? await Task.sleep(for: duration)
                        // A screen that left cancels its task: the message stays for the screen that
                        // shows it next (a shared notice, an invite sent and its form closed).
                        guard !Task.isCancelled else { return }
                        if self.message?.id == message.id {
                            withAnimation(.snappy) { self.message = nil }
                        }
                    }
            }
        }
        .animation(.snappy, value: message)
    }
}

extension View {
    /// Shows a non-blocking toast at the top; it never takes the screen's touches
    /// beyond its own frame and fades after `duration`.
    func toast(_ message: Binding<ToastMessage?>, duration: Duration = .seconds(4)) -> some View {
        modifier(ToastModifier(message: message, duration: duration))
    }
}
