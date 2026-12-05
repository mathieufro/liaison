// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import UIKit

/// The private mailbox's line on top of the list: locked (Unlock), unlocked (Lock), the
/// downgrade alarm, and the client jobs waiting for an unlocked desktop or web app.
struct MailboxBanner: View {
    let mailbox: MailboxModel
    let jobs: MailJobsItem
    let onUnlock: () -> Void
    let onAlarm: () -> Void

    var body: some View {
        let s = mailbox.snapshot
        if !s.findings.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Label("native.mail.alarmTitle", systemImage: "exclamationmark.shield")
                    .font(.headline)
                    .foregroundStyle(.red)
                Text("native.mail.alarmBody")
                    .font(.subheadline)
                    .fixedSize(horizontal: false, vertical: true)
                SecondaryButton(title: "kernel.mailboxAlarmClear.open", id: "mail.mailbox.alarm.open", action: onAlarm)
            }
            .padding(.vertical, 4)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("mail.mailbox.alarm")
        }
        switch s.status {
        case .locked:
            VStack(alignment: .leading, spacing: 8) {
                Label("kernel.mailboxEncryption.unlock.title", systemImage: "lock")
                    .font(.headline)
                Text("kernel.mailboxEncryption.unlock.intro")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                PrimaryButton(title: "kernel.mailboxEncryption.unlock.submit", systemImage: "lock.open", id: "mail.mailbox.unlock", action: onUnlock)
            }
            .padding(.vertical, 4)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("mail.mailbox.locked")
        case .unlocked:
            HStack {
                Label("native.mail.unlockedLine", systemImage: "lock.open")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                Spacer()
                Button("native.mail.lock") { Task { await mailbox.lock() } }
                    .buttonStyle(.glass)
                    .accessibilityIdentifier("mail.mailbox.lock")
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("mail.mailbox.unlocked")
        default:
            EmptyView()
        }
        if (s.status == .locked || s.status == .unlocked) && !jobs.isEmpty {
            // Agent work over private mail runs where the mailbox is unlocked: on this phone while
            // it is unlocked and in front (with its progress), else on the desktop or web app.
            VStack(alignment: .leading, spacing: 4) {
                if jobs.waiting > 0 && jobs.runningHere {
                    Text("native.mail.jobsRunning").font(.footnote).foregroundStyle(.secondary)
                    ProgressView().accessibilityIdentifier("mail.mailbox.jobs.progress")
                } else if jobs.waiting > 0 {
                    Text("native.mail.jobsWaiting").font(.footnote).foregroundStyle(.secondary)
                }
                if jobs.needsAttention > 0 {
                    Text("native.mail.jobsAttention").font(.footnote).foregroundStyle(.red)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("mail.mailbox.jobs")
        }
    }
}

/// The words of a mailbox failure (the web's unlock failures).
enum MailboxWords {
    static func failure(_ f: MailboxFailure, hasPasskey: Bool) -> String {
        switch f {
        case .locked: String(localized: "native.mail.lockedBody")
        case .refused: String(localized: "kernel.mailboxEncryption.unlock.failures.refused")
        case .devicePrfMismatch: String(localized: "kernel.mailboxEncryption.unlock.failures.devicePrfMismatch")
        case .keyringUnavailable: String(localized: "kernel.mailboxEncryption.unlock.failures.keyringUnavailable")
        case .passkeyCeremonyFailed: String(localized: "kernel.mailboxEncryption.unlock.failures.passkeyCancelled")
        case .passwordFormatUnsupported:
            hasPasskey
                ? String(localized: "kernel.mailboxEncryption.unlock.failures.passwordFormatUnsupported")
                : String(localized: "kernel.mailboxEncryption.unlock.failures.passwordFormatUnsupportedNoPasskey")
        case .runtimeFailed: String(localized: "kernel.mailboxEncryption.unlock.failures.runtimeFailed")
        case .resetElsewhere: String(localized: "kernel.mailboxEncryption.unlock.failures.resetElsewhere")
        }
    }

    static func finding(_ kind: String) -> String {
        switch kind {
        case "unsealed-row": String(localized: "native.mail.findingUnsealed")
        case "unopenable-seal": String(localized: "native.mail.findingUnopenable")
        // The per-device ledger (downgrade-detector.ts): a message changed or gone after it
        // arrived, or this phone's own record altered.
        case "ledger-row-missing": String(localized: "kernel.mailboxEncryption.downgrade.kinds.ledgerRowMissing")
        case "ledger-ciphertext-changed": String(localized: "kernel.mailboxEncryption.downgrade.kinds.ledgerCiphertextChanged")
        case "ledger-chain-broken": String(localized: "native.mail.findingLedgerBroken")
        default: String(localized: "native.mail.findingUnattested")
        }
    }
}

/// The two ways a phone opens the mailbox: the passkey (PRF) and the mailbox password. Shared
/// by the unlock sheet and the alarm's clear. The typed password leaves the field the moment it
/// is submitted.
private struct MailboxSecretForm: View {
    let mailbox: MailboxModel
    let submitTitle: LocalizedStringKey
    let submit: (MailboxOptionItem, MailboxSecretInput) async -> Void
    @State private var password = ""
    @FocusState private var focused: Bool

    var body: some View {
        let s = mailbox.snapshot
        if let passkey = s.options.first(where: { $0.method == .passkey }) {
            Section {
                PrimaryButton(title: "native.mail.unlockWithPasskey", systemImage: "person.badge.key", id: "mail.mailbox.passkey", fullWidth: true) {
                    Task { await submit(passkey, .passkey) }
                }
                .disabled(mailbox.unlocking)
            }
        }
        if let pass = s.options.first(where: { $0.method == .passphrase }) {
            Section {
                SecureField("kernel.mailboxEncryption.unlock.secretLabel", text: $password)
                    .textContentType(.password)
                    .privacySensitive()
                    .focused($focused)
                    .submitLabel(.go)
                    .onSubmit { go(pass) }
                    .accessibilityIdentifier("mail.mailbox.secret")
                Button(submitTitle) { go(pass) }
                    .disabled(password.isEmpty || mailbox.unlocking)
                    .accessibilityIdentifier("mail.mailbox.submit")
            }
        }
        if s.options.isEmpty {
            Section {
                Text("native.mail.noUnlockMethod")
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("mail.mailbox.none")
            }
        }
        if mailbox.unlocking {
            Section {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("kernel.mailboxEncryption.unlock.stillWorking").font(.footnote).foregroundStyle(.secondary)
                }
                .accessibilityIdentifier("mail.mailbox.working")
            }
        }
    }

    private func go(_ option: MailboxOptionItem) {
        guard !password.isEmpty else { return }
        let secret = password
        password = ""
        focused = false
        Task { await submit(option, .passphrase(secret)) }
    }
}

/// Unlock the private mailbox (passkey or mailbox password; never the Liaison login password).
struct MailboxUnlockSheet: View {
    let mailbox: MailboxModel
    @Environment(\.dismiss) private var dismiss
    /// A keyring with no mailbox password, just opened with its passkey: set one (web MailboxUnlock).
    @State private var settingPassword = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("kernel.mailboxEncryption.unlock.intro")
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let error = mailbox.snapshot.lastError {
                    Section {
                        Text(MailboxWords.failure(error, hasPasskey: mailbox.snapshot.hasPasskey))
                            .foregroundStyle(.red)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("mail.mailbox.error")
                    }
                }
                MailboxSecretForm(mailbox: mailbox, submitTitle: "kernel.mailboxEncryption.unlock.submit") { option, secret in
                    guard await mailbox.unlock(option, secret: secret) else { return }
                    if let keys = mailbox.keys {
                        if !mailbox.snapshot.hasPassphrase { settingPassword = true; return }
                        keys.endMinting()
                    }
                    dismiss()
                }
            }
            .navigationTitle("kernel.mailboxEncryption.unlock.title")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("kernel.common.cancel") { dismiss() }.accessibilityIdentifier("mail.mailbox.cancel")
                }
            }
            .sheet(isPresented: $settingPassword) {
                if let keys = mailbox.keys { MailboxSetPasswordSheet(keys: keys) { dismiss() } }
            }
        }
        .mailPrivacy(true)
        .accessibilityIdentifier("mail.mailbox.sheet")
    }
}

/// The downgrade alarm: what the checks found, and clearing it with proof (an unlock).
struct MailboxAlarmSheet: View {
    let mailbox: MailboxModel
    @Environment(\.dismiss) private var dismiss
    @State private var result: AlarmClearResult?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("native.mail.alarmBody").fixedSize(horizontal: false, vertical: true)
                }
                Section("kernel.mailboxAlarmClear.willClear") {
                    ForEach(mailbox.snapshot.findings) { finding in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(MailboxWords.finding(finding.kind))
                            Text(verbatim: finding.subject).font(.caption.monospaced()).foregroundStyle(.secondary)
                        }
                        .accessibilityIdentifier("mail.mailbox.finding-\(finding.kind)")
                    }
                }
                Section {
                    Text("kernel.mailboxAlarmClear.meaning").font(.footnote).fixedSize(horizontal: false, vertical: true)
                    Text("kernel.mailboxAlarmClear.audit").font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    Text(mailbox.snapshot.hasPassphrase ? "kernel.mailboxAlarmClear.passwordHint" : "kernel.mailboxAlarmClear.passkeyHint")
                        .font(.footnote)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let result, result != .cleared {
                    Section {
                        Text(result == .notRecorded ? "kernel.mailboxAlarmClear.err.notRecorded" : "kernel.mailboxAlarmClear.err.refused")
                            .foregroundStyle(.red)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("mail.mailbox.alarm.error")
                    }
                }
                MailboxSecretForm(mailbox: mailbox, submitTitle: "kernel.mailboxAlarmClear.open") { option, secret in
                    let outcome = await mailbox.clearAlarm(option, secret: secret)
                    result = outcome
                    if outcome == .cleared { dismiss() }
                }
            }
            .navigationTitle("kernel.mailboxAlarmClear.title")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("kernel.common.cancel") { dismiss() }
                }
            }
        }
        .mailPrivacy(true)
        .accessibilityIdentifier("mail.mailbox.alarm.sheet")
    }
}

/// Hides a screen that may show a private mailbox's text: covered in the app switcher (the
/// snapshot iOS takes as the app goes inactive) and while the screen is recorded or mirrored.
/// iOS cannot stop a screenshot; nothing here writes the text anywhere.
struct MailPrivacy: ViewModifier {
    let active: Bool
    @Environment(\.scenePhase) private var phase
    @State private var captured = false

    func body(content: Content) -> some View {
        content
            .overlay {
                if active && (phase != .active || captured) {
                    ZStack {
                        Rectangle().fill(.background)
                        Image(systemName: "lock.fill")
                            .font(.largeTitle)
                            .foregroundStyle(.secondary)
                    }
                    .ignoresSafeArea()
                    .accessibilityIdentifier("mail.privacy")
                }
            }
            .onAppear { captured = Self.isCaptured }
            .onReceive(NotificationCenter.default.publisher(for: UIScreen.capturedDidChangeNotification)) { _ in
                captured = Self.isCaptured
            }
    }

    @MainActor
    static var isCaptured: Bool {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.contains { $0.screen.isCaptured }
    }
}

extension View {
    func mailPrivacy(_ active: Bool) -> some View { modifier(MailPrivacy(active: active)) }
}
