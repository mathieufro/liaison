// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// Accessibility ids of the reset sheet (the same ids as Android's test tags).
enum MailboxResetIds {
    static let sheet = "mail.reset.dialog"
    static let send = "mail.reset.send"
    static let code = "mail.reset.code"
    static let confirm = "mail.reset.confirm"
    static let error = "mail.reset.error"
}

/// "Reset mailbox" for a stopped personal mailbox (web MailboxUnlock's reset): what the reset
/// deletes, an emailed code (purpose `mailbox_reset`), then the reset (core MailAccountsClient).
/// [onDone] closes the sheet and reloads the list.
struct MailboxResetSheet: View {
    let service: ConnectionsService
    let address: String
    let onDone: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var sent = false
    @State private var code = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(verbatim: address).font(.headline)
                    Text("kernel.mailboxEncryption.copy.resetConsequences.mailRedownloads")
                    Text("kernel.mailboxEncryption.copy.resetConsequences.draftsDeleted")
                    Text("native.mail.resetSetUpOnWeb").foregroundStyle(.secondary)
                }
                Section {
                    if sent {
                        TextField("native.twoFactor.emailCode", text: $code)
                            .keyboardType(.numberPad)
                            .textContentType(.oneTimeCode)
                            .onChange(of: code) { code = String(code.filter(\.isNumber).prefix(6)) }
                            .accessibilityIdentifier(MailboxResetIds.code)
                        Button("mail.resetMailbox", role: .destructive) { Task { await reset() } }
                            .disabled(busy || code.count != 6)
                            .accessibilityIdentifier(MailboxResetIds.confirm)
                    } else {
                        Button("kernel.settingsUi.emailMeACode") { Task { await send() } }
                            .disabled(busy)
                            .accessibilityIdentifier(MailboxResetIds.send)
                    }
                } footer: {
                    if let error { Text(verbatim: error).foregroundStyle(.red).accessibilityIdentifier(MailboxResetIds.error) }
                }
            }
            .navigationTitle("mail.resetMailbox")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("native.kit.cancel") { dismiss() } }
            }
            .accessibilityIdentifier(MailboxResetIds.sheet)
        }
    }

    private func send() async {
        busy = true
        defer { busy = false }
        switch await service.requestMailResetCode() {
        case .sent: sent = true; error = nil
        case .rateLimited: error = CNT.text("kernel.mailboxEncryption.unlock.codeRateLimited")
        case .failed: error = CNT.text("kernel.mailboxEncryption.unlock.codeNotSent")
        }
    }

    private func reset() async {
        busy = true
        defer { busy = false }
        switch await service.resetMailbox(code: code) {
        case .reset: onDone()
        case .refused(let key): error = CNT.text(key)
        }
    }
}
