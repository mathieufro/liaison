// SPDX-License-Identifier: FSL-1.1-ALv2
import Observation
import SwiftUI
@preconcurrency import LiaisonCore

/// Mail > Your email accounts (app-settings:mail:accounts): the server's mailboxes, read through
/// the core's [MailAccountsSettings] rules; Sync Now / Retry Sync, Disconnect (the row's kernel
/// connection) and, through the generic connect form, Connect Gmail (system browser) and Connect
/// IMAP/SMTP.
@MainActor
@Observable
final class MailAccountsModel: ConnLoading {
    let session: ConnectionsSession
    private(set) var accounts = ConnLoad<[ListMailAccountsDataItem]>()
    private(set) var scopes: [String] = []
    private(set) var security = MailboxSecurity.companion.UNKNOWN
    private var busy = false

    init(session: ConnectionsSession) { self.session = session }

    private var service: ConnectionsService { session.service }

    /// The page at [now], once the rows are read.
    func view(now: Date = Date()) -> MailAccountsView? {
        accounts.value.map { MailAccountsSettings.shared.view(accounts: $0, scopes: scopes, nowMillis: Int64(now.timeIntervalSince1970 * 1000), security: security) }
    }

    func start() async {
        scopes = await service.scopes()
        await read(\.accounts, fresh: { [service] in try await service.mailAccounts() })
        if !session.isOffline { security = await service.mailboxSecurity() }
    }

    /// "Turn on this mailbox": arms it to the mailbox password the person already has.
    func setUp() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        await session.write {
            if let refused = try await service.setUpMailbox() {
                session.notify(refused.isEmpty ? CNT.text("kernel.mailboxEncryption.setupCard.turnOnFailed") : refused)
            }
        }
        await start()
    }

    /// "Make private" / "Finish making private": the server re-encrypts it to the person's key.
    func makePrivate(_ row: MailAccountRow) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        await session.write {
            switch try await service.makeMailboxPrivate(row.id) {
            case .converted(let n): session.notify(CNT.format("mail.encryption.converted", "\(n)"))
            case .refused(let m): session.notify(m.isEmpty ? CNT.text("native.mail.actionFailed") : CNT.format("mail.encryption.failed", m))
            }
        }
        await start()
    }

    /// A Gmail sign-in came back: the rows again.
    func onCompleted() async {
        guard let c = session.completion, case .connection(let a, _) = c.target, a == MailAccountsSettings.shared.APP, case .connected = c else { return }
        _ = session.take(c.target)
        await start()
    }

    func sync(_ row: MailAccountRow) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        var refresh = false
        await session.write {
            if let refused = try await service.syncMailAccount(row.id) {
                session.notify(refused.isEmpty ? CNT.text("mail.syncFailed") : refused)
            } else {
                refresh = true
            }
        }
        if refresh { await start() }
    }

    func disconnect(_ row: MailAccountRow) async {
        guard let id = row.connectionId, !busy else { return }
        busy = true
        defer { busy = false }
        var refresh = false
        await session.write {
            switch try await service.disconnect(id) {
            case .removed: refresh = true
            case .refused(let m): session.notify(m)
            }
        }
        if refresh { await start() }
    }
}

/// The row a reset sheet is up for (a sheet item needs an id).
private struct ResettingRow: Identifiable {
    let row: MailAccountRow
    var id: String { row.id }
}

enum MailAccountIds {
    static let page = "mail-accounts"
    static let shared = "mail-accounts.shared"
    static func row(_ id: String) -> String { "mail-account.\(id)" }
    static func action(_ id: String, _ a: MailAccountAction) -> String { "\(row(id)).\(a.name.lowercased())" }
    static func connect(_ o: MailConnectOption) -> String { "mail-accounts.connect.\(o.name.lowercased())" }
}

struct MailAccountsScreen: View {
    let app: AppModel
    @State var model: MailAccountsModel
    @State private var confirm: ConnConfirm?
    /// The mailbox password chosen on this phone (setup, or before making a mailbox private).
    @State private var enrolling: Enrolling?
    @State private var transparent: Transparent?

    struct Enrolling: Identifiable {
        let row: MailAccountRow
        let thenPrivate: Bool
        var id: String { row.id }
    }

    struct Transparent: Identifiable {
        let row: MailAccountRow
        let resume: Bool
        var id: String { row.id }
    }
    @State private var resetting: MailAccountRow?

    var body: some View {
        List {
            Section {
                HStack(spacing: 8) {
                    Text("mail.settingsPage.accounts.title").font(.headline)
                    Text("kernel.settingsPage.justYou").font(.caption2).padding(.horizontal, 8).padding(.vertical, 2)
                        .background(Capsule().fill(Color.secondary.opacity(0.15)))
                }
                Text("mail.settingsPage.accounts.description").font(.footnote).foregroundStyle(.secondary)
            }
            if let view = model.view() {
                Section {
                    ForEach(view.mine, id: \.id) { row($0) }
                    connectButtons(view.connectMine)
                }
                if view.showShared {
                    Section {
                        ForEach(view.shared, id: \.id) { row($0) }
                        connectButtons(view.connectShared)
                    } header: {
                        Text("mail.organizationOwnedAccounts").accessibilityIdentifier(MailAccountIds.shared)
                    } footer: {
                        Text("mail.visibleOnlyToMailAdministrators")
                    }
                }
            } else {
                ConnLoadState(load: model.accounts) { Task { await model.start() } }
            }
        }
        .refreshable { await model.start() }
        .navigationTitle(Text("mail.settingsPage.accounts.title"))
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MailAccountIds.page)
        .connConfirm($confirm)
        .sheet(item: $enrolling) { e in
            if let keys = app.mail?.mailbox.keys {
                MailboxEnrollmentSheet(keys: keys, address: e.row.address) {
                    Task {
                        await app.mail?.mailbox.load()
                        if e.thenPrivate { await model.makePrivate(e.row) } else { await model.start() }
                    }
                }
            }
        }
        .sheet(item: $transparent, onDismiss: { Task { await model.start() } }) { t in
            if let mailbox = app.mail?.mailbox, let keys = mailbox.keys {
                MakeTransparentSheet(mailbox: mailbox, keys: keys, accountId: t.row.id, address: t.row.address, resume: t.resume) {}
            }
        }
        .sheet(item: Binding(get: { resetting.map(ResettingRow.init) }, set: { resetting = $0?.row })) { item in
            MailboxResetSheet(service: model.session.service, address: item.row.address) {
                resetting = nil
                Task { await model.start() }
            }
        }
        .task { await model.start() }
        .onChange(of: model.session.completions) { Task { await model.onCompleted() } }
    }

    @ViewBuilder
    private func row(_ r: MailAccountRow) -> some View {
        let offline = model.session.isOffline
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: r.address)
            if let name = r.displayName { Text(verbatim: name).font(.footnote).foregroundStyle(.secondary) }
            let chips = Self.chips(r)
            if !chips.isEmpty {
                Text(verbatim: chips.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary)
            }
            Text(verbatim: Self.line(r)).font(.footnote).foregroundStyle(.secondary)
                .accessibilityIdentifier(MailAccountIds.row(r.id) + ".line")
            if let at = r.nextRetryAt, let date = Self.date(at) {
                Text(verbatim: CNT.format("mail.syncPausedUntil", date.formatted(date: .abbreviated, time: .shortened)))
                    .font(.footnote).foregroundStyle(.secondary)
            }
            HStack(spacing: 16) {
                ForEach(r.actions, id: \.self) { a in
                    Button(role: a == .disconnect ? .destructive : nil) { act(r, a) } label: { Text(verbatim: CNT.text(Self.actionKey(a))) }
                        .buttonStyle(.borderless)
                        .disabled(offline)
                        .accessibilityIdentifier(MailAccountIds.action(r.id, a))
                }
            }
            .font(.footnote)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MailAccountIds.row(r.id))
    }

    @ViewBuilder
    private func connectButtons(_ options: [MailConnectOption]) -> some View {
        ForEach(options, id: \.self) { o in
            Button { connect(o) } label: { Text(verbatim: CNT.text(Self.connectKey(o))) }
                .disabled(model.session.isOffline)
                .accessibilityIdentifier(MailAccountIds.connect(o))
        }
    }

    private func connect(_ o: MailConnectOption, prefillFrom: String? = nil, prefillEmail: String? = nil) {
        app.push(
            .connectAccount(app: MailAccountsSettings.shared.APP, connection: o.connection, org: o.shared, prefillFrom: prefillFrom, prefillEmail: prefillEmail),
            on: .you)
    }

    private func act(_ r: MailAccountRow, _ a: MailAccountAction) {
        switch a {
        case .syncNow, .retrySync: Task { await model.sync(r) }
        case .reauthorize: connect(MailAccountsSettings.shared.reauthorizeOption(row: r))
        case .setUpMailbox: Task { await model.setUp() }
        case .chooseMailboxPassword: enrolling = Enrolling(row: r, thenPrivate: false)
        case .finishPrivate: Task { await model.makePrivate(r) }
        case .makePrivate:
            confirm = ConnConfirm(
                id: r.id, title: r.address, message: CNT.text("mail.encryption.makePrivateConfirm"), action: CNT.text("mail.encryption.makePrivate")
            ) {
                // Without a mailbox password the move starts with choosing one (web MailAccounts).
                if model.security.hasMailboxPassword { Task { await model.makePrivate(r) } } else { enrolling = Enrolling(row: r, thenPrivate: true) }
            }
        case .makeTransparent: transparent = Transparent(row: r, resume: false)
        case .finishTransparent: transparent = Transparent(row: r, resume: true)
        case .mailboxSecurity: app.push(.mailboxSecurity(accountId: r.id, address: r.address), on: .you)
        case .manageAccess: app.push(.mailboxAccess(mailboxId: r.id, address: r.address), on: .you)
        // The form opens with what the account stores (never the password).
        case .editCredentials: connect(MailAccountsSettings.shared.editCredentialsOption(row: r), prefillFrom: r.connectionId, prefillEmail: r.address)
        case .resetMailbox: resetting = r
        case .disconnect:
            confirm = ConnConfirm(
                id: r.id, title: CNT.format("native.appSettings.disconnectTitle", r.address),
                message: CNT.text("mail.disconnectConfirmBody"), action: CNT.text("kernel.common.disconnect")
            ) { Task { await model.disconnect(r) } }
        }
    }

    static func chips(_ r: MailAccountRow) -> [String] {
        var out: [String] = []
        if !r.shared { out.append(CNT.text("mail.personal")) }
        if let e = r.encryption { out.append(CNT.text(e == .transparent ? "mail.encryption.transparent" : "mail.encryption.private")) }
        if let b = r.badge { out.append(CNT.text(badgeKey(b))) }
        return out
    }

    static func line(_ r: MailAccountRow) -> String {
        switch r.line {
        case .synced:
            let at = r.lastSyncAt.flatMap(date).map { $0.formatted(date: .abbreviated, time: .shortened) } ?? ""
            return CNT.text("mail.lastSynced") + " " + at
        case .syncing: return CNT.text("mail.syncState.syncing")
        case .notSynced: return CNT.text("mail.syncState.notYet")
        case .waitingForSetup: return CNT.text("mail.syncState.waitingForSetup")
        case .failed: return CNT.text("mail.lastSyncFailed")
        }
    }

    static func badgeKey(_ b: MailAccountBadge) -> String {
        switch b {
        case .reauthorizationRequired: "mail.reAuthorizationRequired"
        case .needsReconnection: "mail.needsReconnection"
        case .setupNeeded: "mail.encryptionSetupNeeded"
        case .mailStopped: "mail.mailStopped"
        }
    }

    static func actionKey(_ a: MailAccountAction) -> String {
        switch a {
        case .syncNow: "mail.syncNow"
        case .retrySync: "mail.retrySync"
        case .reauthorize: "mail.reAuthorize"
        case .disconnect: "kernel.common.disconnect"
        case .setUpMailbox: "kernel.mailboxEncryption.setupCard.turnOn"
        case .chooseMailboxPassword: "kernel.mailboxEncryption.enrollment.begin"
        case .makeTransparent: "mail.encryption.makeTransparent"
        case .finishTransparent: "mail.encryption.finishTransparent"
        case .mailboxSecurity: "mail.mailboxSecurity"
        case .makePrivate: "mail.encryption.makePrivate"
        case .finishPrivate: "mail.encryption.finishPrivate"
        case .manageAccess: "mail.manageAccess"
        case .editCredentials: "mail.editCredentials"
        case .resetMailbox: "mail.resetMailbox"
        }
    }

    static func connectKey(_ o: MailConnectOption) -> String {
        switch o {
        case .gmail: "mail.connectGmail"
        case .imap: "mail.connectImapSmtp"
        case .sharedGmail: "mail.connectSharedGmail"
        case .sharedImap: "mail.connectSharedImapSmtp"
        }
    }

    private static func date(_ iso: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
    }
}
