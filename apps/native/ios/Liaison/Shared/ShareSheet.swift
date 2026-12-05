// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import UIKit
@preconcurrency import LiaisonCore

/// Loads and saves one resource's sharing: the core's [SharingClient] on a server, or a stand-in.
@MainActor
protocol SharingService: AnyObject {
    func load(_ resource: ShareResource, id: String) async throws -> ShareState
    func save(_ resource: ShareResource, id: String, state: ShareState) async throws -> ShareState
    func members(_ resource: ShareResource) async throws -> [ShareMember]
    func roles(_ resource: ShareResource) async throws -> [ShareRoleTarget]
}

/// The core's sharing client: the resource's own `GET|PUT .../sharing` routes, whole-sharing saves.
@MainActor
final class CoreSharingService: SharingService {
    private let client: SharingClient

    init(api: LiaisonApi) { client = SharingClient(api: api) }

    func load(_ resource: ShareResource, id: String) async throws -> ShareState { try await client.load(resource: resource, id: id) }
    func save(_ resource: ShareResource, id: String, state: ShareState) async throws -> ShareState { try await client.save(resource: resource, id: id, state: state) }
    func members(_ resource: ShareResource) async throws -> [ShareMember] { try await client.members(resource: resource) }
    func roles(_ resource: ShareResource) async throws -> [ShareRoleTarget] { try await client.roles(resource: resource) }
}

/// Why the sharing could not be loaded or saved.
enum ShareProblem: Equatable {
    case forbidden, failed, offline

    static func of(_ error: Error) -> ShareProblem {
        if let kotlin = (error as NSError).userInfo["KotlinException"] as? KotlinThrowable, SharingClient.companion.isForbidden(error: kotlin) {
            return .forbidden
        }
        switch CoreFailure.from(error) {
        case .offline: return .offline
        case .rejected(let status, _) where status == 403 || status == 404: return .forbidden
        default: return .failed
        }
    }
}

/// The share sheet's model (web `ShareDialog`): loads the sharing and the people and roles to
/// pick from, edits the core's [ShareDraft], and saves the whole sharing on Done (one PUT, one
/// at a time). A failed save keeps the sheet and every choice; Done again sends the same sharing.
@MainActor
@Observable
final class ShareSheetModel {
    let resource: ShareResource
    let options: [GeneralAccessOption]
    private let id: String
    private let service: SharingService

    private(set) var loading = true
    private(set) var loadProblem: ShareProblem?
    private(set) var draft: ShareDraft?
    private(set) var members: [ShareMember] = []
    private(set) var roles: [ShareRoleTarget] = []
    private(set) var saving = false
    private(set) var saveProblem: ShareProblem?
    /// Set once the save went through (or there was nothing to save): the host closes the sheet.
    private(set) var saved = false

    init(service: SharingService, resource: ShareResource, id: String) {
        self.service = service
        self.resource = resource
        self.id = id
        options = ShareOptions.shared.of(resource: resource)
    }

    func load() async {
        loading = true
        loadProblem = nil
        do {
            let sharing = try await service.load(resource, id: id)
            draft = ShareDraft(loaded: sharing, current: sharing)
            loading = false
        } catch {
            loading = false
            loadProblem = ShareProblem.of(error)
            return
        }
        // The pickers' lists: a failure leaves them empty, the sharing still shows.
        if let m = try? await service.members(resource) { members = m }
        if let r = try? await service.roles(resource) { roles = r }
    }

    func edit(_ change: (ShareDraft) -> ShareDraft) {
        guard let draft else { return }
        self.draft = change(draft)
        saveProblem = nil
    }

    /// Done: saves when something changed (else just closes), the whole sharing at once.
    func save(offline: Bool) async {
        guard let draft, !saving else { return }
        if !draft.changed || !draft.canManage {
            saved = true
            return
        }
        if offline {
            saveProblem = .offline
            return
        }
        saving = true
        saveProblem = nil
        defer { saving = false }
        do {
            let stored = try await service.save(resource, id: id, state: draft.current)
            self.draft = ShareDraft(loaded: stored, current: stored)
            saved = true
        } catch {
            saveProblem = ShareProblem.of(error)
        }
    }

    /// The general-access option's text (the web's key, from the generated catalog).
    static func text(_ key: String) -> String { SharedText.text(key) }
}

/// The share sheet (charter ui:share-dialog): sections People, Roles and General access,
/// Copy link, the owner-only read view. Present it full height on a phone and as a form
/// sheet on a tablet ([shareSheet]).
struct ShareSheetView: View {
    /// A dimension grant's line (web `describeDimension`): the mailbox, a shared mailbox, or `key = value`.
    static func dimensionText(_ label: DimensionLabel) -> String {
        if let mailbox = label as? DimensionLabelMailbox { return SharedText.format("contacts.sharing.mailboxMembers", mailbox.name) }
        if label is DimensionLabelSharedMailbox { return SharedText.text("contacts.sharing.sharedMailboxMembers") }
        return (label as? DimensionLabelRaw)?.text ?? ""
    }

    let title: String
    @Bindable var model: ShareSheetModel
    let offline: Bool
    let selfId: String?
    /// Copies the resource's link; nil: the host has none to give.
    var copyLink: (() -> Void)?
    let onClose: () -> Void

    @State private var picking: Picking?
    @State private var linkCopied = false

    enum Picking: String, Identifiable {
        case people, roles
        var id: String { rawValue }
    }

    private var editable: Bool { (model.draft?.canManage ?? false) && !offline && !model.saving }

    var body: some View {
        NavigationStack {
            content
                .navigationTitle(Text(verbatim: title))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(action: onClose) { Text("kernel.common.cancel") }
                            .accessibilityIdentifier(SharedTags.shareCancel)
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button {
                            Task {
                                await model.save(offline: offline)
                                if model.saved { onClose() }
                            }
                        } label: {
                            Text(model.saving ? "kernel.common.saving" : "native.share.done")
                        }
                        .disabled(model.draft == nil || model.saving)
                        .accessibilityIdentifier(SharedTags.shareDone)
                    }
                }
                .navigationDestination(item: $picking) { kind in
                    SharePicker(kind: kind, model: model, selfId: selfId) { id in
                        model.edit { kind == .people ? $0.addPerson(userId: id) : $0.addRole(roleId: id) }
                        picking = nil
                    }
                }
        }
        .accessibilityIdentifier(SharedTags.shareSheet)
        .task { if model.draft == nil { await model.load() } }
    }

    @ViewBuilder
    private var content: some View {
        if model.loading {
            List {
                ForEach(0..<4, id: \.self) { _ in
                    RoundedRectangle(cornerRadius: 8).fill(LiaisonColor.wellBackground).frame(height: 36)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text("native.share.loading"))
            .accessibilityIdentifier(SharedTags.shareLoading)
        } else if let draft = model.draft, model.loadProblem == nil {
            form(draft)
        } else if model.loadProblem == .forbidden {
            ContentUnavailableView { Label("kernel.sharing.forbidden", systemImage: "lock") }
                .accessibilityIdentifier(SharedTags.shareFailed)
        } else {
            ErrorState(title: "native.share.loadFailed", id: SharedTags.shareFailed) { Task { await model.load() } }
        }
    }

    private func form(_ draft: ShareDraft) -> some View {
        List {
            if offline {
                Section { OfflineBanner() }.listRowBackground(Color.clear)
            }
            if let problem = model.saveProblem {
                Section {
                    Text(verbatim: Self.saveText(problem))
                        .foregroundStyle(.red)
                        .accessibilityIdentifier(SharedTags.shareSaveError)
                }
            }
            if !draft.canManage || draft.loaded.ownerName != nil {
                Section {
                    if !draft.canManage {
                        Text("kernel.sharing.ownerOnly")
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier(SharedTags.shareOwnerOnly)
                    }
                    if let owner = draft.loaded.ownerName {
                        Text(verbatim: SharedText.format("native.share.owner", owner)).font(.footnote).foregroundStyle(.secondary)
                    }
                }
            }
            Section {
                if draft.current.users.isEmpty {
                    Text("kernel.sharing.noOneElseHasBeenAdded").foregroundStyle(.secondary)
                }
                ForEach(draft.current.users, id: \.userId) { user in
                    let name = ShareDraft.companion.personName(share: user, members: model.members) ?? SharedText.text("native.share.unknownPerson")
                    let email = model.members.first { $0.userId == user.userId }?.email
                    GrantRow(
                        name: name, detail: email, role: user.role, editable: editable,
                        id: SharedTags.sharePerson(user.userId), roleId: SharedTags.sharePersonRole(user.userId), removeId: SharedTags.sharePersonRemove(user.userId),
                        onRole: { r in model.edit { $0.setPersonRole(userId: user.userId, role: r) } },
                        onRemove: { model.edit { $0.removePerson(userId: user.userId) } }
                    )
                }
                if editable {
                    Button { picking = .people } label: { Label("kernel.sharing.addPeople", systemImage: "person.badge.plus") }
                        .accessibilityIdentifier(SharedTags.shareAddPeople)
                }
            } header: { Text("kernel.sharing.peopleWithAccess") }
            Section {
                if draft.current.roles.isEmpty {
                    Text("kernel.sharing.noRolesHaveBeenAddedYet").foregroundStyle(.secondary)
                }
                ForEach(draft.current.roles, id: \.roleId) { role in
                    let name = ShareDraft.companion.roleName(share: role, roles: model.roles) ?? SharedText.text("native.share.unknownRole")
                    let count = model.roles.first { $0.roleId == role.roleId }?.memberCount
                    GrantRow(
                        name: name, detail: count.map { SharedText.count("native.share.memberCount", Int($0)) }, role: role.role, editable: editable,
                        id: SharedTags.shareRole(role.roleId), roleId: SharedTags.shareRoleRole(role.roleId), removeId: SharedTags.shareRoleRemove(role.roleId),
                        onRole: { r in model.edit { $0.setRoleRole(roleId: role.roleId, role: r) } },
                        onRemove: { model.edit { $0.removeRole(roleId: role.roleId) } }
                    )
                }
                if editable {
                    Button { picking = .roles } label: { Label("kernel.sharing.addRoles", systemImage: "person.2.badge.plus") }
                        .accessibilityIdentifier(SharedTags.shareAddRoles)
                }
            } header: { Text("kernel.sharing.rolesWithAccess") }
            if !draft.current.dimensions.isEmpty {
                Section {
                    ForEach(draft.current.dimensions, id: \.self) { grant in
                        let label = Self.dimensionText(ShareDraft.companion.dimensionLabel(resource: model.resource, share: grant))
                        HStack {
                            Text(verbatim: label)
                            Spacer()
                            if editable {
                                Button {
                                    model.edit { $0.removeDimension(key: grant.key, value: grant.value) }
                                } label: {
                                    Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                                }
                                .buttonStyle(.borderless)
                                .accessibilityLabel(SharedText.format("kernel.sharing.removeShare", label))
                                .accessibilityIdentifier("share.dimension.\(grant.key)=\(grant.value).remove")
                            } else {
                                Text(grant.role == .editor ? "kernel.sharing.editor" : "kernel.sharing.viewer").foregroundStyle(.secondary)
                            }
                        }
                        .accessibilityIdentifier("share.dimension.\(grant.key)=\(grant.value)")
                    }
                } header: { Text("kernel.sharing.alsoSharedWith") }
            }
            Section {
                let selected = draft.selected(options: model.options)
                ForEach(model.options, id: \.key) { option in
                    Button {
                        model.edit { $0.setGeneral(option: option) }
                    } label: {
                        HStack(alignment: .top, spacing: 12) {
                            Image(systemName: option == selected ? "largecircle.fill.circle" : "circle")
                                .foregroundStyle(option == selected ? LiaisonColor.accent : .secondary)
                                .accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: ShareSheetModel.text(option.label)).foregroundStyle(.primary)
                                Text(verbatim: ShareSheetModel.text(option.hint)).font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                    }
                    .disabled(!editable)
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(option == selected ? [.isSelected] : [])
                    .accessibilityIdentifier(SharedTags.shareGeneral(option.key))
                }
            } header: { Text("kernel.sharing.generalAccess") }
            if let copyLink {
                Section {
                    Button {
                        copyLink()
                        linkCopied = true
                        AccessibilityNotification.Announcement(SharedText.text("native.share.linkCopied")).post()
                    } label: {
                        Label(linkCopied ? "native.share.linkCopied" : "native.share.copyLink", systemImage: linkCopied ? "checkmark" : "link")
                    }
                    .accessibilityIdentifier(SharedTags.shareCopyLink)
                }
            }
        }
    }

    static func saveText(_ problem: ShareProblem) -> String {
        switch problem {
        case .forbidden: SharedText.text("kernel.sharing.forbidden")
        case .offline: SharedText.text("native.share.offline")
        case .failed: SharedText.text("kernel.sharing.saveFailed")
        }
    }
}

/// A person or role with access: name, detail, and Viewer / Editor with Remove (read-only for non-owners).
private struct GrantRow: View {
    let name: String
    let detail: String?
    let role: ShareRole
    let editable: Bool
    let id: String
    let roleId: String
    let removeId: String
    let onRole: (ShareRole) -> Void
    let onRemove: () -> Void

    var body: some View {
        let roleText: LocalizedStringKey = role == .editor ? "kernel.sharing.editor" : "kernel.sharing.viewer"
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) { labels; Spacer(minLength: 8); control(roleText) }
            VStack(alignment: .leading, spacing: 6) { labels; control(roleText) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }

    private var labels: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: name)
            if let detail { Text(verbatim: detail).font(.footnote).foregroundStyle(.secondary) }
        }
    }

    @ViewBuilder
    private func control(_ roleText: LocalizedStringKey) -> some View {
        if editable {
            Menu {
                Button { onRole(.viewer) } label: { Text("kernel.sharing.viewer") }
                    .accessibilityIdentifier("\(roleId).viewer")
                Button { onRole(.editor) } label: { Text("kernel.sharing.editor") }
                    .accessibilityIdentifier("\(roleId).editor")
                Button(role: .destructive, action: onRemove) { Text(verbatim: SharedText.format("kernel.sharing.removeShare", name)) }
                    .accessibilityIdentifier(removeId)
            } label: {
                HStack(spacing: 4) {
                    Text(roleText)
                    Image(systemName: "chevron.up.chevron.down").font(.caption)
                }
            }
            .accessibilityIdentifier(roleId)
        } else {
            Text(roleText).foregroundStyle(.secondary)
        }
    }
}

/// "Add people…" / "Add roles…": search the ones not added yet, pick one (added as Viewer).
private struct SharePicker: View {
    let kind: ShareSheetView.Picking
    let model: ShareSheetModel
    let selfId: String?
    let onPick: (String) -> Void
    @State private var query = ""

    var body: some View {
        List {
            if let draft = model.draft {
                if kind == .people {
                    ForEach(draft.availableMembers(members: model.members, query: query, selfId: selfId), id: \.userId) { member in
                        Button { onPick(member.userId) } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: member.name).foregroundStyle(.primary)
                                Text(verbatim: member.email).font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                        .accessibilityIdentifier(SharedTags.sharePick(member.userId))
                    }
                } else {
                    ForEach(draft.availableRoles(roles: model.roles, query: query), id: \.roleId) { role in
                        Button { onPick(role.roleId) } label: {
                            Label {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(verbatim: role.name).foregroundStyle(.primary)
                                    Text(verbatim: SharedText.count("native.share.memberCount", Int(role.memberCount))).font(.footnote).foregroundStyle(.secondary)
                                }
                            } icon: { Image(systemName: "person.2") }
                        }
                        .accessibilityIdentifier(SharedTags.sharePick(role.roleId))
                    }
                }
            }
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: Text(kind == .people ? "kernel.sharing.addPeople" : "kernel.sharing.addRoles"))
        .navigationTitle(Text(kind == .people ? "kernel.sharing.addPeople" : "kernel.sharing.addRoles"))
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityIdentifier(SharedTags.sharePicker)
    }
}

extension View {
    /// Presents the share sheet: full height on a phone (cognitive work, not a popup), a form
    /// sheet on a tablet.
    func shareSheet(isPresented: Binding<Bool>, @ViewBuilder content: @escaping () -> some View) -> some View {
        sheet(isPresented: isPresented) {
            content()
                .presentationDetents([.large])
                .presentationSizing(.form)
        }
    }
}
