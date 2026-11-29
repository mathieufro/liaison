// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// An empty screen or section: the system ContentUnavailableView, with an
/// optional next step (an empty screen is an invitation to act).
struct EmptyState: View {
    let title: LocalizedStringKey
    let systemImage: String
    var message: LocalizedStringKey?
    var actionTitle: LocalizedStringKey?
    var action: (() -> Void)?
    var id = "empty-state"

    var body: some View {
        ContentUnavailableView {
            Label(title, systemImage: systemImage)
                .layoutProbe("\(id).title")
        } description: {
            if let message { Text(message) }
        } actions: {
            if let actionTitle, let action {
                SecondaryButton(title: actionTitle, id: "\(id).action", action: action)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }
}

/// A load that failed: what went wrong, and a way to try again.
struct ErrorState: View {
    let title: LocalizedStringKey
    var message: LocalizedStringKey?
    var id = "error-state"
    let retry: () -> Void

    var body: some View {
        ContentUnavailableView {
            Label(title, systemImage: "exclamationmark.icloud")
                .layoutProbe("\(id).title")
        } description: {
            if let message { Text(message) }
        } actions: {
            SecondaryButton(
                title: "native.kit.retry", systemImage: "arrow.clockwise", id: "\(id).retry", action: retry)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }
}

/// A calm note that the app is offline and shows cached data. Floats in the
/// control layer on system glass; no alarm colour.
struct OfflineBanner: View {
    var id = "offline-banner"

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Label {
            Text("native.kit.offline")
                .fixedSize(horizontal: false, vertical: true)
                .layoutProbe("\(id).text")
        } icon: {
            Image(systemName: "icloud.slash")
        }
        .font(.footnote.weight(.medium))
        .foregroundStyle(.secondary)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: typeSize.isAccessibilitySize ? 20 : 100, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(id)
    }
}
