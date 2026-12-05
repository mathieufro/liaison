// SPDX-License-Identifier: FSL-1.1-ALv2
import Observation
import SwiftUI
@preconcurrency import LiaisonCore

/// "Manage access" of an organization-owned mailbox: who reads it, read through the core's
/// [MailboxAccessClient] (the `mail:inbox` dimension = the mailbox), and the switch granting or
/// revoking it to one person directly; the roles granting it too are named under the person.
@MainActor
@Observable
final class MailboxAccessModel: ConnLoading {
    let session: ConnectionsSession
    let mailboxId: String
    private(set) var people = ConnLoad<[MailboxAccessRow]>()
    private var busy = false

    init(session: ConnectionsSession, mailboxId: String) {
        self.session = session
        self.mailboxId = mailboxId
    }

    private var service: ConnectionsService { session.service }

    func start() async {
        await read(\.people, fresh: { [service, mailboxId] in try await service.mailboxAccess(mailboxId) })
    }

    func set(_ row: MailboxAccessRow, on: Bool) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        await session.write {
            let next = try await service.setMailboxAccess(userId: row.userId, mailboxId: mailboxId, on: on)
            people = .loaded((people.value ?? []).map { $0.userId == next.userId ? next : $0 })
        }
    }
}

enum MailboxAccessIds {
    static let page = "mailbox-access"
    static let empty = "mailbox-access.empty"
    static func person(_ id: String) -> String { "mailbox-access.person.\(id)" }
}

struct MailboxAccessScreen: View {
    let address: String
    @State var model: MailboxAccessModel

    var body: some View {
        List {
            Section {
                Text(verbatim: address).font(.headline)
            }
            if let rows = model.people.value {
                Section {
                    if rows.isEmpty {
                        Text("kernel.noTeammatesYet").foregroundStyle(.secondary).accessibilityIdentifier(MailboxAccessIds.empty)
                    }
                    ForEach(rows, id: \.userId) { person($0) }
                }
            } else {
                ConnLoadState(load: model.people) { Task { await model.start() } }
            }
        }
        .refreshable { await model.start() }
        .navigationTitle(Text("mail.manageAccess"))
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MailboxAccessIds.page)
        .task { await model.start() }
    }

    private func person(_ r: MailboxAccessRow) -> some View {
        Toggle(isOn: Binding(get: { r.direct }, set: { on in Task { await model.set(r, on: on) } })) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: r.name)
                ForEach(Self.lines(r), id: \.self) { Text(verbatim: $0).font(.footnote).foregroundStyle(.secondary) }
            }
        }
        .disabled(model.session.isOffline)
        .accessibilityIdentifier(MailboxAccessIds.person(r.userId))
    }

    /// The lines under a person: the address, the roles granting it, a deactivated person's note.
    static func lines(_ r: MailboxAccessRow) -> [String] {
        var out = [r.email]
        if !r.viaRoles.isEmpty { out.append(CNT.text("kernel.settingsUi.fromRole") + " " + r.viaRoles.joined(separator: ", ")) }
        if r.inactive { out.append(CNT.text("kernel.settingsUi.thisTeammateIsDeactivatedExistingGrants")) }
        return out
    }
}
