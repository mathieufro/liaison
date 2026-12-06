// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

// The private mailbox's keys on iOS: the setup (web MailboxEnrollment), the security page
// (MailboxSecuritySettings: change the password, add or remove a passkey), the set-password step
// after a passkey-only unlock (MailboxUnlock), and the move to transparent (MailAccounts). The
// shared core makes, wraps and opens the keys; these screens only ask for the secrets and say what
// happened. Every password field is a SecureField, privacy sensitive, and cleared as soon as it is
// handed over; the screens sit behind the mail privacy cover.

enum MailboxKeyResult: Equatable, Sendable {
    case done, currentWrong, empty, tooShort, tooCommon, passkeyCancelled, passkeyNoPrf, alreadySetUp, failed
}

enum MailboxCodeResult: Equatable, Sendable { case sent, rateLimited, notSent }

enum MailboxTransparentResult: Equatable, Sendable {
    case moved(done: Bool, converted: Int64, remaining: Int64)
    case needsUnlock
    case refused(String)
}

/// What the live mailbox adds for its keys (the stub has none: these screens then stay hidden).
@MainActor
protocol MailboxKeysBackend: AnyObject {
    func beginEnrollment(password: String) async -> MailboxKeyResult
    func enrollmentPasskey(userName: String) async -> MailboxKeyResult
    func finishEnrollment() async -> MailboxKeyResult
    func discardEnrollment()
    func changePassword(current: String, new: String) async -> MailboxKeyResult
    func setPassword(_ new: String) async -> MailboxKeyResult
    func endMinting()
    func addPasskey(currentPassword: String, userName: String) async -> MailboxKeyResult
    func removePasskey(_ id: String) async -> Bool
    func requestTransparentCode() async -> MailboxCodeResult
    func makeTransparent(accountId: String, code: String?, progress: @escaping @MainActor (Int64) -> Void) async -> MailboxTransparentResult
}

extension MailboxModel {
    var keys: MailboxKeysBackend? { backend as? MailboxKeysBackend }
}

enum MailboxKeyIds {
    static let enrollSheet = "mailbox-enrollment"
    static let enrollPassword = "mailbox-enrollment.password"
    static let enrollPasswordAgain = "mailbox-enrollment.password-again"
    static let enrollAccept = "mailbox-enrollment.accept"
    static let enrollAddPasskey = "mailbox-enrollment.add-passkey"
    static let enrollSkipPasskey = "mailbox-enrollment.skip-passkey"
    static let enrollError = "mailbox-enrollment.error"
    static let enrollDone = "mailbox-enrollment.done"
    static let enrollClose = "mailbox-enrollment.close"
    static let security = "mailbox-security"
    static let securityMethods = "mailbox-security.unlock-methods"
    static let securityChange = "mailbox-security.change-password"
    static let securityCurrent = "mailbox-security.current-password"
    static let securityNew = "mailbox-security.new-password"
    static let securityNewAgain = "mailbox-security.new-password-again"
    static let securitySave = "mailbox-security.save-password"
    static let securityAddPasskey = "mailbox-security.add-passkey"
    static let securityReset = "mailbox-security.reset"
    static let securityNotice = "mailbox-security.notice"
    static let setPasswordSheet = "mailbox-set-password"
    static let transparent = "mail-account-mode-switch"
    static let transparentSendCode = "mail-account-mode-switch-send-code"
    static let transparentCode = "mail-account-mode-switch-code"
    static let transparentConfirm = "mail-account-mode-switch-confirm"
    static let transparentUnlock = "mail-account-mode-switch-unlock"
    static func removePasskey(_ id: String) -> String { "mailbox-security.remove-passkey.\(id)" }
}

enum MailboxKeyWords {
    static func text(_ r: MailboxKeyResult, failed: String) -> String {
        switch r {
        case .done: CNT.text("kernel.mailboxEncryption.security.passwordChanged")
        case .currentWrong: CNT.text("kernel.mailboxEncryption.security.currentPasswordWrong")
        case .empty: CNT.text("kernel.mailboxEncryption.enrollment.emptyPassword")
        case .tooShort: CNT.text("kernel.mailboxEncryption.enrollment.passwordTooShort")
        case .tooCommon: CNT.text("kernel.mailboxEncryption.enrollment.passwordTooCommon")
        case .passkeyCancelled: CNT.text("kernel.mailboxEncryption.unlock.passkeyNotSaved")
        case .passkeyNoPrf: CNT.text("kernel.mailboxEncryption.unlock.passkeyNoSecret")
        case .alreadySetUp: CNT.text("kernel.mailboxEncryption.enrollment.existingKeyring")
        case .failed: CNT.text(failed)
        }
    }
}

/// A secure field that offers no suggestion: the mailbox password is not the login password.
private struct MailboxSecret: View {
    let label: LocalizedStringKey
    @Binding var text: String
    let id: String
    var isNew = true

    var body: some View {
        SecureField(label, text: $text)
            .textContentType(isNew ? .newPassword : .password)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .privacySensitive()
            .accessibilityIdentifier(id)
    }
}

private struct MailboxWorking: View {
    var body: some View {
        HStack(spacing: 10) {
            ProgressView()
            Text("kernel.mailboxEncryption.unlock.stillWorking").font(.footnote).foregroundStyle(.secondary)
        }
    }
}

/// "Choose a password for your mail" (web MailboxEnrollment): the password twice and the strength
/// check, then the passkey offer, then "Your mailbox is ready." The keys are made on this phone;
/// nothing is sent until the end, and closing the sheet before it drops everything.
struct MailboxEnrollmentSheet: View {
    let keys: MailboxKeysBackend
    let address: String
    let onDone: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var password = ""
    @State private var again = ""
    @State private var busy = false
    @State private var error: String?
    @State private var step = Step.password

    enum Step { case password, passkey, done }

    var body: some View {
        NavigationStack {
            Form {
                switch step {
                case .password:
                    Section {
                        Text("kernel.mailboxEncryption.enrollment.setupIntro").fixedSize(horizontal: false, vertical: true)
                        Text(verbatim: address).font(.footnote).foregroundStyle(.secondary)
                    }
                    Section {
                        MailboxSecret(label: "kernel.mailboxEncryption.unlock.passwordLabel", text: $password, id: MailboxKeyIds.enrollPassword)
                        MailboxSecret(label: "kernel.mailboxEncryption.unlock.passwordAgainLabel", text: $again, id: MailboxKeyIds.enrollPasswordAgain)
                        Text("kernel.mailboxEncryption.enrollment.passwordAdvice").font(.footnote).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                        Button("kernel.mailboxEncryption.enrollment.acceptPassword") { accept() }
                            .disabled(busy || password.isEmpty)
                            .accessibilityIdentifier(MailboxKeyIds.enrollAccept)
                    }
                case .passkey:
                    Section {
                        Text("kernel.mailboxEncryption.enrollment.passkeyOffer").font(.headline).fixedSize(horizontal: false, vertical: true)
                        Text("kernel.mailboxEncryption.enrollment.passkeyPrompts").font(.footnote).fixedSize(horizontal: false, vertical: true)
                        Button("kernel.mailboxEncryption.enrollment.addPasskey") { addPasskey() }
                            .disabled(busy)
                            .accessibilityIdentifier(MailboxKeyIds.enrollAddPasskey)
                        Button("kernel.mailboxEncryption.enrollment.skipPasskey") { finish() }
                            .disabled(busy)
                            .accessibilityIdentifier(MailboxKeyIds.enrollSkipPasskey)
                    }
                case .done:
                    Section {
                        Text("kernel.mailboxEncryption.enrollment.done").font(.headline).accessibilityIdentifier(MailboxKeyIds.enrollDone)
                    }
                }
                if busy { Section { MailboxWorking() } }
                if let error {
                    Section {
                        Text(verbatim: error).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier(MailboxKeyIds.enrollError)
                    }
                }
            }
            .navigationTitle("kernel.mailboxEncryption.enrollment.setupTitle")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if step == .done {
                        Button("native.mail.dismiss") { onDone(); dismiss() }.accessibilityIdentifier(MailboxKeyIds.enrollClose)
                    } else {
                        Button("kernel.common.cancel") { keys.discardEnrollment(); dismiss() }.disabled(busy)
                    }
                }
            }
        }
        .interactiveDismissDisabled(busy)
        .mailPrivacy(true)
        .accessibilityIdentifier(MailboxKeyIds.enrollSheet)
        .onDisappear { if step != .done { keys.discardEnrollment() } }
    }

    private func accept() {
        error = nil
        guard password == again else {
            error = CNT.text("kernel.mailboxEncryption.passwordsMismatch")
            return
        }
        let typed = password
        password = ""
        again = ""
        busy = true
        Task {
            let r = await keys.beginEnrollment(password: typed)
            busy = false
            if r == .done { step = .passkey } else { error = MailboxKeyWords.text(r, failed: "kernel.mailboxEncryption.enrollment.saveFailed") }
        }
    }

    private func addPasskey() {
        error = nil
        busy = true
        Task {
            let r = await keys.enrollmentPasskey(userName: address)
            busy = false
            switch r {
            case .done: finish()
            case .passkeyCancelled: error = CNT.text("kernel.mailboxEncryption.enrollment.passkeyIncomplete")
            default: error = CNT.text("kernel.mailboxEncryption.enrollment.passkeyNoSecret")
            }
        }
    }

    private func finish() {
        busy = true
        Task {
            let r = await keys.finishEnrollment()
            busy = false
            if r == .done {
                step = .done
            } else {
                error = CNT.text("kernel.mailboxEncryption.enrollment.saveFailed")
                step = .password
            }
        }
    }
}

/// "Set a mailbox password" (web MailboxUnlock `set-password`): a keyring opened with its passkey
/// and holding no mailbox password gains one. "Not now" closes the minting window.
struct MailboxSetPasswordSheet: View {
    let keys: MailboxKeysBackend
    let onDone: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var password = ""
    @State private var again = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section { Text("kernel.mailboxEncryption.unlock.noPasswordNote").fixedSize(horizontal: false, vertical: true) }
                Section {
                    MailboxSecret(label: "kernel.mailboxEncryption.unlock.passwordLabel", text: $password, id: MailboxKeyIds.enrollPassword)
                    MailboxSecret(label: "kernel.mailboxEncryption.unlock.passwordAgainLabel", text: $again, id: MailboxKeyIds.enrollPasswordAgain)
                    Button("kernel.mailboxEncryption.unlock.savePassword") { save() }
                        .disabled(busy || password.isEmpty)
                        .accessibilityIdentifier(MailboxKeyIds.enrollAccept)
                }
                if busy { Section { MailboxWorking() } }
                if let error { Section { Text(verbatim: error).foregroundStyle(.red).accessibilityIdentifier(MailboxKeyIds.enrollError) } }
            }
            .navigationTitle("kernel.mailboxEncryption.unlock.setPasswordTitle")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("kernel.mailboxEncryption.unlock.notNow") { close() }.disabled(busy)
                }
            }
        }
        .interactiveDismissDisabled(true)
        .mailPrivacy(true)
        .accessibilityIdentifier(MailboxKeyIds.setPasswordSheet)
        // However the sheet goes (saved, Not now, the screen behind it closing), the window closes.
        .onDisappear { keys.endMinting() }
    }

    private func close() {
        keys.endMinting()
        onDone()
        dismiss()
    }

    private func save() {
        guard password == again else {
            error = CNT.text("kernel.mailboxEncryption.passwordsMismatch")
            return
        }
        let typed = password
        password = ""
        again = ""
        busy = true
        Task {
            let r = await keys.setPassword(typed)
            busy = false
            if r == .done { onDone(); dismiss() } else { error = MailboxKeyWords.text(r, failed: "kernel.mailboxEncryption.unlock.passwordNotSaved") }
        }
    }
}

/// The mailbox security page (web MailboxSecuritySettings): personal-mailbox wording and the
/// approved claim, the unlock methods with "added {date}" and Remove (a passkey, while a password
/// remains), Change mailbox password, Add a passkey on this phone (after the mailbox password),
/// Reset mailbox (the row's native reset sheet; done, the page closes), and what admins and Liaison can still see.
struct MailboxSecurityScreen: View {
    @Environment(\.dismiss) private var dismiss
    let app: AppModel
    let service: ConnectionsService
    let accountId: String
    let address: String
    @State private var mode = Mode.idle
    @State private var current = ""
    @State private var new = ""
    @State private var newAgain = ""
    @State private var busy = false
    @State private var notice: String?
    @State private var resetting = false

    enum Mode { case idle, change, addPasskey }

    private var mailbox: MailboxModel? { app.mail?.mailbox }

    var body: some View {
        Form {
            if let mailbox, let keys = mailbox.keys {
                content(mailbox, keys)
            }
        }
        .navigationTitle(Text("kernel.mailboxEncryption.security.title"))
        .navigationBarTitleDisplayMode(.inline)
        .mailPrivacy(true)
        .accessibilityIdentifier(MailboxKeyIds.security)
        .task { await mailbox?.load() }
        .sheet(isPresented: $resetting) {
            MailboxResetSheet(service: service, address: address) {
                resetting = false
                // The keyring is gone: this page has nothing left to show (Android pops it too).
                Task { await mailbox?.load() }
                dismiss()
            }
        }
    }

    @ViewBuilder
    private func content(_ mailbox: MailboxModel, _ keys: MailboxKeysBackend) -> some View {
        let s = mailbox.snapshot
        Section {
            Text(verbatim: CNT.format("kernel.mailboxEncryption.security.personalMode", address)).fixedSize(horizontal: false, vertical: true)
            Text("kernel.mailboxEncryption.copy.approvedClaim").font(.footnote).fixedSize(horizontal: false, vertical: true)
        }
        Section("kernel.mailboxEncryption.security.unlockMethods") {
            ForEach(s.options) { o in
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(o.method == .passkey ? "kernel.mailboxEncryption.copy.wrapPasskey" : "kernel.mailboxEncryption.copy.wrapPassword")
                        if o.createdAt.count >= 10 {
                            Text(verbatim: CNT.format("kernel.mailboxEncryption.security.wrapAdded", String(o.createdAt.prefix(10))))
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    // A passkey is a shortcut: removable only while a password opens the mailbox everywhere.
                    if o.method == .passkey && s.hasPassphrase {
                        Button("kernel.mailboxEncryption.security.removePasskey", role: .destructive) {
                            busy = true
                            Task {
                                let ok = await keys.removePasskey(o.id)
                                await mailbox.load()
                                notice = CNT.text(ok ? "kernel.mailboxEncryption.security.passkeyRemoved" : "kernel.mailboxEncryption.security.passkeyNotRemoved")
                                busy = false
                            }
                        }
                        .buttonStyle(.borderless)
                        .disabled(busy)
                        .accessibilityIdentifier(MailboxKeyIds.removePasskey(o.id))
                    }
                }
            }
            Text("kernel.mailboxEncryption.security.forgotPassword").font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityIdentifier(MailboxKeyIds.securityMethods)
        if s.hasPassphrase {
            Section {
                switch mode {
                case .change:
                    MailboxSecret(label: "kernel.mailboxEncryption.security.currentPasswordLabel", text: $current, id: MailboxKeyIds.securityCurrent, isNew: false)
                    MailboxSecret(label: "kernel.mailboxEncryption.security.newPasswordLabel", text: $new, id: MailboxKeyIds.securityNew)
                    MailboxSecret(label: "kernel.mailboxEncryption.unlock.passwordAgainLabel", text: $newAgain, id: MailboxKeyIds.securityNewAgain)
                    Button("kernel.mailboxEncryption.security.savePassword") { change(mailbox, keys) }
                        .disabled(busy || current.isEmpty || new.isEmpty)
                        .accessibilityIdentifier(MailboxKeyIds.securitySave)
                    Button("kernel.common.cancel") { reset() }.disabled(busy)
                case .addPasskey:
                    Text("native.mail.addPasskeyProof").fixedSize(horizontal: false, vertical: true)
                    Text("kernel.mailboxEncryption.enrollment.passkeyPrompts").font(.footnote).fixedSize(horizontal: false, vertical: true)
                    MailboxSecret(label: "kernel.mailboxEncryption.security.currentPasswordLabel", text: $current, id: MailboxKeyIds.securityCurrent, isNew: false)
                    Button("kernel.mailboxEncryption.unlock.addPasskey") { addPasskey(mailbox, keys) }
                        .disabled(busy || current.isEmpty)
                        .accessibilityIdentifier(MailboxKeyIds.securitySave)
                    Button("kernel.common.cancel") { reset() }.disabled(busy)
                case .idle:
                    Button("kernel.mailboxEncryption.security.changePassword") { notice = nil; mode = .change }
                        .disabled(busy)
                        .accessibilityIdentifier(MailboxKeyIds.securityChange)
                    if !s.hasPasskey {
                        Button("kernel.mailboxEncryption.unlock.addPasskey") { notice = nil; mode = .addPasskey }
                            .disabled(busy)
                            .accessibilityIdentifier(MailboxKeyIds.securityAddPasskey)
                    }
                }
            }
        }
        Section {
            Button("kernel.mailboxEncryption.security.resetMailbox", role: .destructive) { resetting = true }
                .disabled(busy)
            .accessibilityIdentifier(MailboxKeyIds.securityReset)
        }
        if busy { Section { MailboxWorking() } }
        if let notice {
            Section { Text(verbatim: notice).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier(MailboxKeyIds.securityNotice) }
        }
        Section("kernel.mailboxEncryption.security.stillVisible") {
            ForEach(Self.metadata, id: \.self) { key in Text(LocalizedStringKey(key)).font(.footnote) }
            Text("kernel.mailboxEncryption.security.metadataWhy").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }

    static let metadata = [
        "kernel.mailboxEncryption.copy.metadata.exists",
        "kernel.mailboxEncryption.copy.metadata.correspondents",
        "kernel.mailboxEncryption.copy.metadata.arrivalTimes",
        "kernel.mailboxEncryption.copy.metadata.frequency",
        "kernel.mailboxEncryption.copy.metadata.threadShape",
        "kernel.mailboxEncryption.copy.metadata.size",
        "kernel.mailboxEncryption.copy.metadata.attachmentNames",
        "kernel.mailboxEncryption.copy.metadata.auditEvents",
    ]

    private func reset() {
        mode = .idle
        current = ""
        new = ""
        newAgain = ""
    }

    private func change(_ mailbox: MailboxModel, _ keys: MailboxKeysBackend) {
        guard new == newAgain else {
            notice = CNT.text("kernel.mailboxEncryption.passwordsMismatch")
            return
        }
        let (c, n) = (current, new)
        reset()
        mode = .change
        busy = true
        Task {
            let r = await keys.changePassword(current: c, new: n)
            await mailbox.load()
            notice = MailboxKeyWords.text(r, failed: "kernel.mailboxEncryption.security.passwordNotChanged")
            if r == .done { mode = .idle }
            busy = false
        }
    }

    private func addPasskey(_ mailbox: MailboxModel, _ keys: MailboxKeysBackend) {
        let c = current
        current = ""
        busy = true
        Task {
            let r = await keys.addPasskey(currentPassword: c, userName: address)
            await mailbox.load()
            notice = r == .done ? CNT.text("native.mail.passkeyAdded") : MailboxKeyWords.text(r, failed: "kernel.mailboxEncryption.unlock.passkeyNotSaved")
            if r == .done { mode = .idle }
            busy = false
        }
    }
}

/// "Make transparent" / "Finish making transparent" (web MailAccounts mode switch): the confirm,
/// the emailed `mailbox_transparent` code to start (none to finish), the unlock when the mailbox is
/// locked here, then the conversion with its running count.
struct MakeTransparentSheet: View {
    let mailbox: MailboxModel
    let keys: MailboxKeysBackend
    let accountId: String
    let address: String
    let resume: Bool
    let onDone: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var sent = false
    @State private var code = ""
    @State private var busy = false
    @State private var message: String?
    @State private var unlocking = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(verbatim: address).font(.headline)
                    Text("native.mail.makeTransparentConfirm").fixedSize(horizontal: false, vertical: true)
                }
                if !mailbox.isUnlocked {
                    Section {
                        Text("native.mail.transparentNeedsUnlock").fixedSize(horizontal: false, vertical: true)
                        Button("kernel.mailboxEncryption.unlock.submit") { unlocking = true }
                            .accessibilityIdentifier(MailboxKeyIds.transparentUnlock)
                    }
                }
                if !resume {
                    Section {
                        Text("mail.encryption.stepUpPrompt").fixedSize(horizontal: false, vertical: true)
                        Button("mail.encryption.emailCode") { sendCode() }
                            .disabled(busy)
                            .accessibilityIdentifier(MailboxKeyIds.transparentSendCode)
                        if sent {
                            TextField("mail.encryption.codeLabel", text: $code)
                                .keyboardType(.numberPad)
                                .textContentType(.oneTimeCode)
                                .onChange(of: code) { code = String(code.filter(\.isNumber).prefix(6)) }
                                .accessibilityIdentifier(MailboxKeyIds.transparentCode)
                        }
                    }
                }
                Section {
                    Button(resume ? "mail.encryption.finishTransparent" : "mail.encryption.makeTransparent") { run() }
                        .disabled(busy || !mailbox.isUnlocked || (!resume && code.count != 6))
                        .accessibilityIdentifier(MailboxKeyIds.transparentConfirm)
                }
                if busy { Section { MailboxWorking() } }
                if let message { Section { Text(verbatim: message).fixedSize(horizontal: false, vertical: true) } }
            }
            .navigationTitle(resume ? "mail.encryption.finishTransparent" : "mail.encryption.makeTransparent")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("kernel.common.cancel") { dismiss() }.disabled(busy) }
            }
            .sheet(isPresented: $unlocking) { MailboxUnlockSheet(mailbox: mailbox) }
        }
        .interactiveDismissDisabled(busy)
        .mailPrivacy(true)
        .accessibilityIdentifier(MailboxKeyIds.transparent)
    }

    private func sendCode() {
        busy = true
        Task {
            switch await keys.requestTransparentCode() {
            case .sent: sent = true; message = CNT.text("mail.encryption.codeSent")
            case .rateLimited: message = CNT.text("kernel.mailboxEncryption.unlock.codeRateLimited")
            case .notSent: message = CNT.text("kernel.mailboxEncryption.unlock.codeNotSent")
            }
            busy = false
        }
    }

    private func run() {
        let used = code
        code = ""
        busy = true
        Task {
            let r = await keys.makeTransparent(accountId: accountId, code: resume ? nil : used) { n in
                message = CNT.format("mail.encryption.converting", "\(n)")
            }
            busy = false
            switch r {
            case .moved(let done, let converted, let remaining):
                message = done ? CNT.format("mail.encryption.converted", "\(converted)") : CNT.format("mail.encryption.notFinished", "\(remaining)")
                if done { onDone() }
            case .needsUnlock: message = CNT.text("native.mail.transparentNeedsUnlock")
            // A code is used once, right or wrong: the next try takes a fresh one.
            case .refused(let m): sent = false; message = CNT.format("mail.encryption.failed", m)
            }
        }
    }
}
