// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// Accessibility ids of mail's Google client section (the same ids as Android's test tags).
enum GoogleClientIds {
    static let view = "settings-google-client"
    static let source = "settings-google-client-source"
    static let clientId = "settings-google-client-id"
    static let open = "settings-google-client-open"
    static let remove = "settings-google-client-remove"
}

/// Mail's "Google credentials" section (web GoogleClientCard) for an org admin: the source line and
/// the client id's tail; setting or replacing the client (a secret pasted from the Google console)
/// opens the server's own page; Remove stays here behind a confirm.
struct GoogleClientView: View {
    let service: YouSettingsService
    var enabled = true
    let onOpenWeb: () -> Void
    @State private var summary: GoogleClientSummary?
    @State private var failed = false
    @State private var confirming = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("mail.1GoogleCredentials").font(.subheadline.weight(.semibold))
            if let s = summary {
                Text(verbatim: CNT.text(s.sourceKey)).accessibilityIdentifier(GoogleClientIds.source)
                if let hint = s.clientIdHint {
                    Text(verbatim: CNT.text("mail.currentClientId") + " " + hint).font(.footnote).foregroundStyle(.secondary)
                        .accessibilityIdentifier(GoogleClientIds.clientId)
                }
            } else if failed {
                Text("kernel.settingsPage.statusUnavailable").foregroundStyle(.secondary)
            }
            HStack(spacing: 16) {
                Button("kernel.settingsPage.fallbackOpen", action: onOpenWeb).accessibilityIdentifier(GoogleClientIds.open)
                if summary?.removable == true {
                    Button("mail.removeGoogleClient", role: .destructive) { confirming = true }
                        .disabled(!enabled)
                        .accessibilityIdentifier(GoogleClientIds.remove)
                }
            }
            .buttonStyle(.borderless)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(GoogleClientIds.view)
        .task {
            do { summary = try await service.googleClient() } catch { failed = true }
        }
        .confirmationDialog("mail.removeGoogleClient", isPresented: $confirming, titleVisibility: .visible) {
            Button("mail.removeGoogleClient", role: .destructive) {
                Task { if let s = try? await service.removeGoogleClient() { summary = s } }
            }
            Button("kernel.common.cancel", role: .cancel) {}
        } message: {
            Text("native.appSettings.googleClientRemoveBody")
        }
    }
}
