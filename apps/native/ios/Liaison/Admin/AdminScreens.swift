// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// Where an admin push lands: the index, a section, one of its items, or a form.
struct AdminDestination: View {
    let app: AppModel
    let destination: AppDestination

    var body: some View {
        AdminHost(app: app) { session in
            switch destination {
            case .adminIndex: AdminIndexScreen(app: app, session: session)
            case .adminInvite: InviteScreen(app: app, session: session)
            case .adminNewRole: NewRoleScreen(app: app, session: session)
            case .adminNewImport: NewImportScreen(app: app, session: session)
            case .admin(let section, let itemId): section_(session, AdminSection.companion.ofId(id: section), itemId)
            default: EmptyView()
            }
        }
    }

    @ViewBuilder
    private func section_(_ session: AdminSession, _ section: AdminSection?, _ itemId: String?) -> some View {
        switch section {
        case .users?:
            if let itemId { PersonScreen(app: app, session: session, userId: itemId).id(itemId) } else { PeopleScreen(app: app, session: session) }
        case .roles?:
            if let itemId { RoleScreen(app: app, session: session, roleId: itemId).id(itemId) } else { RolesScreen(app: app, session: session) }
        case .org?: OrgScreen(app: app, session: session)
        case .usage?: UsageScreen(app: app, session: session)
        case .system?: SystemScreen(session: session)
        case .documents?:
            if let itemId { TemplateScreen(app: app, session: session, templateId: itemId).id(itemId) } else { TemplatesScreen(app: app, session: session) }
        case nil: AdminIndexScreen(app: app, session: session)
        }
    }
}

/// You's "Workspace admin" row: shown only when the person's scopes open a section
/// ([AdminYouRow.visible], read by the You list itself: an absent row runs no task).
struct AdminYouRow: View {
    let app: AppModel

    var body: some View {
        Button { app.select(.adminIndex, in: nil, on: .you) } label: {
            LabeledContent {
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
            } label: {
                SettingsLabel("native.admin.title", systemImage: "building.columns.fill", tint: .grey)
            }
        }
        .foregroundStyle(.primary)
        .accessibilityIdentifier(AdminIds.youRow)
    }

    /// Whether the signed-in person may open any admin section.
    @MainActor
    static func visible(_ app: AppModel) async -> Bool {
        guard let service = app.admin?.service else { return false }
        return !SwiftAdmin.shared.sections(scopes: await service.scopes()).isEmpty
    }
}

/// You > Workspace admin: the sections this person's scopes open, web order.
struct AdminIndexScreen: View {
    let app: AppModel
    let session: AdminSession
    @State private var sections: [AdminSection]?
    @State private var callsVisible = false

    var body: some View {
        List {
            ForEach(sections ?? [], id: \.self) { s in
                Button { app.select(.admin(section: s.id, itemId: nil), in: .adminIndex, on: .you) } label: {
                    Label { Text(verbatim: AdminFormat.sectionTitle(s)) } icon: { Image(systemName: AdminFormat.sectionSymbol(s)) }
                }
                .foregroundStyle(.primary)
                .accessibilityIdentifier(AdminIds.section(s.id))
            }
            // Workspace > Calls (settings:kernel:calls): org admins only, absent otherwise.
            if callsVisible {
                NavigationLink {
                    CallSettingsScreen(model: CallSettingsModel(service: session.service))
                } label: {
                    Label("calls.settings.title", systemImage: "phone")
                }
                .accessibilityIdentifier("settings.calls.row")
            }
        }
        .overlay { if sections == nil { ProgressView() } }
        .navigationTitle(Text("native.admin.title"))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AdminIds.index)
        .task {
            let scopes = await session.service.scopes()
            sections = SwiftAdmin.shared.sections(scopes: scopes)
            callsVisible = SwiftAdmin.shared.rights(scopes: scopes).org
        }
    }
}

// ---- people ---------------------------------------------------------------------------------

/// Settings > Users: People / Imported, searchable, paged to the last person with Load more.
struct PeopleScreen: View {
    let app: AppModel
    let session: AdminSession
    @State private var model: PeopleModel?

    var body: some View {
        Group {
            if let model { PeopleList(app: app, model: model) } else { ProgressView() }
        }
        .navigationTitle(Text("kernel.nav.section.users"))
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("kernel.settingsUi.inviteUser") { app.push(.adminInvite, on: .you) }
                    .disabled(session.isOffline)
                    .accessibilityIdentifier(AdminIds.inviteButton)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AdminIds.people)
        .task {
            if model == nil {
                let made = PeopleModel(session: session)
                model = made
                await made.start()
            }
        }
    }
}

private struct PeopleList: View {
    let app: AppModel
    @Bindable var model: PeopleModel

    var body: some View {
        List {
            Section {
                Picker(selection: Binding(get: { model.view }, set: { v in Task { await model.setView(v) } })) {
                    Text("kernel.settingsUi.usersViewPeople").tag(UsersView.people)
                    Text(verbatim: ADT.format("kernel.settingsUi.usersViewImported", String(model.importedCount ?? 0))).tag(UsersView.imported)
                } label: {
                    EmptyView()
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier(AdminIds.viewPicker)
                if model.view == .imported {
                    Text("kernel.settingsUi.importedUsersExplainer").font(.footnote).foregroundStyle(.secondary)
                }
            }
            if let page = model.page.value {
                Section {
                    let rows = model.rows
                    if rows.isEmpty && !page.hasMore {
                        Text("native.admin.noPeople").foregroundStyle(.secondary)
                    }
                    ForEach(rows, id: \.id) { row in
                        Button { app.push(.admin(section: "users", itemId: row.id), on: .you) } label: {
                            AdminRow(
                                title: row.name.isEmpty ? row.email : row.name,
                                subtitle: ([row.email] + [row.roles.map(\.name).joined(separator: ", ")]).filter { !$0.isEmpty }.joined(separator: " · "),
                                meta: AdminFormat.status(SwiftAdmin.shared.status(row: row)))
                        }
                        .accessibilityIdentifier(AdminIds.person(row.id))
                    }
                    if page.hasMore {
                        VStack(spacing: 8) {
                            // Never presented as complete while people are left (checklist 4).
                            Text(verbatim: ADT.format("native.admin.loadedOf", String(page.rows.count), String(page.total)))
                                .font(.footnote).foregroundStyle(.secondary)
                            SecondaryButton(title: "kernel.usage.loadMore", id: AdminIds.loadMore) { Task { await model.loadMore() } }
                                .disabled(model.loadingMore || model.session.isOffline)
                        }
                        .frame(maxWidth: .infinity)
                    }
                }
                if let p = model.page.problem, model.page.value != nil, p != .offline {
                    Text("native.admin.loadFailed").font(.footnote).foregroundStyle(.secondary)
                }
            } else {
                AdminLoadState(load: model.page) { Task { await model.reload() } }
            }
        }
        .searchable(text: $model.query, prompt: Text("native.admin.searchPeople"))
        .refreshable { await model.reload() }
    }
}

// ---- invite ---------------------------------------------------------------------------------

/// Invite user: email and role, keyed send; the server's refusal in its words.
struct InviteScreen: View {
    let app: AppModel
    let session: AdminSession
    @State private var model: InviteModel?

    var body: some View {
        Group {
            if let model { InviteForm(app: app, model: model) } else { ProgressView() }
        }
        .navigationTitle(Text("kernel.settingsUi.inviteUser"))
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AdminIds.invite)
        .task {
            if model == nil {
                let made = InviteModel(session: session)
                model = made
                await made.start()
            }
        }
    }
}

private struct InviteForm: View {
    let app: AppModel
    @Bindable var model: InviteModel

    var body: some View {
        Form {
            Section {
                TextField("kernel.settingsUi.emailAddress", text: $model.email)
                    .keyboardType(.emailAddress)
                    .textContentType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .accessibilityIdentifier(AdminIds.inviteEmail)
            } footer: {
                Text("kernel.settingsUi.sendAnInvitationEmailToAdd")
            }
            Section {
                if let roles = model.roles.value {
                    ForEach(roles, id: \.id) { r in
                        Button { model.roleId = r.id } label: {
                            LabeledContent {
                                if model.roleId == r.id { Image(systemName: "checkmark").foregroundStyle(.tint) }
                            } label: {
                                Text(verbatim: r.name).foregroundStyle(.primary)
                            }
                        }
                        .accessibilityIdentifier(AdminIds.inviteRole(r.id))
                        .accessibilityAddTraits(model.roleId == r.id ? .isSelected : [])
                    }
                } else {
                    AdminLoadState(load: model.roles) { Task { await model.start() } }
                }
            } header: {
                Text("kernel.role")
            } footer: {
                Text("kernel.settingsUi.youCanTAssignARole")
            }
            if let p = model.problem {
                Section {
                    switch p {
                    case .key(let key): problemLine(ADT.text(key))
                    case .server(let message): problemLine(message)
                    case .exists(let message, let userId):
                        problemLine(message)
                        if let userId {
                            Button("kernel.settingsUi.viewExistingUser") { app.push(.admin(section: "users", itemId: userId), on: .you) }
                                .accessibilityIdentifier(AdminIds.viewExisting)
                        }
                    }
                }
            }
            Section {
                PrimaryButton(title: "kernel.settingsUi.sendInvitation", id: AdminIds.inviteSend, fullWidth: true) {
                    Task {
                        if await model.send() {
                            var path = app.path(for: .you)
                            if path.last == .adminInvite { path.removeLast() }
                            app.setPath(path, for: .you)
                        }
                    }
                }
                .disabled(model.sending || model.session.isOffline)
            }
            .listRowBackground(Color.clear)
        }
    }

    private func problemLine(_ text: String) -> some View {
        Text(verbatim: text).foregroundStyle(.red).accessibilityIdentifier(AdminIds.inviteProblem)
    }
}

// ---- one person -----------------------------------------------------------------------------

/// A person: identity, roles, what they can do (direct toggles, inherited lines), dimension
/// grants, hidden apps, then Deactivate or Reactivate behind one confirm naming them. An import
/// placeholder offers Link to a person instead.
struct PersonScreen: View {
    let app: AppModel
    let session: AdminSession
    let userId: String
    @State private var model: PersonModel?
    @State private var people: PeopleModel?

    var body: some View {
        Group {
            if let model, let people { PersonBody(app: app, model: model, people: people) } else { ProgressView() }
        }
        .navigationTitle(Text(verbatim: model?.person.value.map { $0.name.isEmpty ? $0.email : $0.name } ?? ADT.text("kernel.nav.section.users")))
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AdminIds.personPage)
        .task {
            if model == nil {
                let made = PersonModel(session: session, userId: userId)
                let list = PeopleModel(session: session)
                model = made
                people = list
                await made.start()
            }
        }
    }
}

private struct PersonBody: View {
    let app: AppModel
    @Bindable var model: PersonModel
    let people: PeopleModel
    @State private var name = ""
    @State private var confirm: AdminConfirm?
    @State private var editingDimension: String?

    var body: some View {
        if let u = model.person.value {
            content(u)
                .onAppear { if name.isEmpty { name = u.name } }
                .onChange(of: u.name) { _, n in name = n }
        } else {
            AdminLoadState(load: model.person, notFound: "kernel.settingsUi.userNotFound") { Task { await model.start() } }
        }
    }

    private var writable: Bool { !model.session.isOffline }

    /// The people who can take over or be linked to: active, real, not this person.
    private func candidates(_ u: GetAdminUserData) -> [ListAdminUsersDataItem] {
        (people.page.value?.rows ?? []).filter {
            $0.id != u.id && $0.status == .active && !ImportPlaceholder.shared.isPlaceholder(email: $0.email)
        }
    }

    private func content(_ u: GetAdminUserData) -> some View {
        let placeholder = ImportPlaceholder.shared.isPlaceholder(email: u.email)
        let deactivated = u.status == .deactivated
        let who = u.name.isEmpty ? u.email : u.name
        return List {
            Section("kernel.settingsUi.identity") {
                if deactivated && !placeholder { Text("native.admin.deactivatedBanner").font(.footnote).foregroundStyle(.secondary) }
                if placeholder { Text("kernel.settingsUi.importedUserCannotBeReactivated").font(.footnote).foregroundStyle(.secondary) }
                HStack {
                    TextField("kernel.name", text: $name)
                        .disabled(!writable)
                        .accessibilityIdentifier(AdminIds.rename)
                    Button("kernel.common.save") { Task { await model.rename(name) } }
                        .disabled(!writable || name.trimmingCharacters(in: .whitespaces).isEmpty || name.trimmingCharacters(in: .whitespaces) == u.name)
                        .accessibilityIdentifier(AdminIds.renameSave)
                }
                Text(verbatim: u.email).font(.footnote).foregroundStyle(.secondary)
            }
            Section {
                ForEach(model.roles, id: \.id) { r in
                    Toggle(isOn: Binding(get: { model.held(role: r) }, set: { v in Task { await model.setRole(r.id, v) } })) {
                        AdminRow(title: r.name, subtitle: r.description_)
                    }
                    .disabled(!writable || placeholder)
                    .accessibilityIdentifier(AdminIds.personRole(r.id))
                }
            } header: {
                Text("kernel.roles")
            } footer: {
                Text("kernel.settingsUi.clickARoleToGrantOr")
            }
            Section("kernel.settingsUi.whatCanThisUserDo") {
                ForEach(SwiftAdmin.shared.effectiveScopes(user: u), id: \.scope) { s in
                    Toggle(isOn: Binding(get: { model.shown(scope: s) }, set: { v in Task { await model.setScope(s.scope, v) } })) {
                        AdminRow(title: s.scope, subtitle: inherited(s))
                    }
                    .disabled(!writable || placeholder)
                    .accessibilityIdentifier(AdminIds.personScope(s.scope))
                }
            }
            if !model.dimensions.isEmpty {
                Section {
                    ForEach(SwiftAdmin.shared.userDimensions(user: u, catalog: model.dimensions), id: \.key) { d in
                        DimensionRowView(row: d, writable: writable && !placeholder) { editingDimension = d.key }
                    }
                } header: {
                    Text("kernel.settingsUi.whichTeamsAndSensitivityLevels")
                } footer: {
                    Text(verbatim: ADT.format("native.admin.dimensionsIntro", who))
                }
            }
            if let hidden = model.hiddenApps, !model.apps.isEmpty {
                Section {
                    ForEach(model.apps, id: \.self) { a in
                        Toggle(isOn: Binding(get: { !hidden.contains(a) }, set: { shown in Task { await model.setHidden(a, hidden: !shown) } })) {
                            Text(verbatim: a)
                        }
                        .disabled(!writable)
                        .accessibilityIdentifier(AdminIds.hiddenApp(a))
                    }
                } header: {
                    Text("kernel.sidebarSettings.title")
                } footer: {
                    Text(verbatim: ADT.format("kernel.sidebarSettings.adminIntro", who))
                }
            }
            Section {
                if placeholder {
                    Button("native.admin.linkToPerson") {
                        model.startMerge()
                        Task { await people.start(); await people.loadAll() }
                    }
                    .disabled(!writable)
                    .accessibilityIdentifier(AdminIds.link)
                } else if deactivated {
                    Button("kernel.settingsUi.reactivate") {
                        confirm = AdminConfirm(id: "reactivate", title: ADT.format("native.admin.reactivateTitle", who),
                                               action: ADT.text("kernel.settingsUi.reactivate"))
                    }
                    .disabled(!writable || model.busy)
                    .accessibilityIdentifier(AdminIds.reactivate)
                } else if model.selfId != u.id {
                    Button("kernel.settingsUi.deactivateUser", role: .destructive) {
                        confirm = AdminConfirm(id: "deactivate", title: ADT.format("native.admin.deactivateTitle", who),
                                               message: ADT.text("native.admin.deactivateBody"), action: ADT.text("kernel.settingsUi.deactivate"))
                    }
                    .disabled(!writable || model.busy)
                    .accessibilityIdentifier(AdminIds.deactivate)
                }
            }
        }
        .refreshable { await model.start() }
        .adminConfirm($confirm) { c in
            Task {
                if c.id == "deactivate" {
                    await model.deactivate(nil)
                    if model.accountsQuestion != nil { await people.start(); await people.loadAll() }
                } else {
                    await model.reactivate()
                }
            }
        }
        .sheet(item: Binding(get: { model.accountsQuestion.map { _ in AdminSheetId(id: "accounts") } }, set: { if $0 == nil { model.accountsQuestion = nil } })) { _ in
            AccountsSheet(who: who, people: candidates(u)) { answer in Task { await model.deactivate(answer) } }
        }
        .sheet(item: Binding(get: { model.merge.map { _ in AdminSheetId(id: "merge") } }, set: { if $0 == nil { model.cancelMerge() } })) { _ in
            MergeSheet(model: model, who: u.name, people: candidates(u)) {
                Task {
                    if await model.confirmMerge() {
                        var path = app.path(for: .you)
                        if !path.isEmpty { path.removeLast() }
                        app.setPath(path, for: .you)
                    }
                }
            }
        }
        .sheet(item: Binding(get: { editingDimension.map { AdminSheetId(id: $0) } }, set: { editingDimension = $0?.id })) { s in
            if let row = SwiftAdmin.shared.userDimensions(user: u, catalog: model.dimensions).first(where: { $0.key == s.id }) {
                DimensionSheet(row: row) { values in
                    editingDimension = nil
                    Task { await model.setDimension(s.id, values) }
                }
            }
        }
    }

    private func inherited(_ s: EffectiveScope) -> String? {
        if s.everyMember { return ADT.text("native.admin.everyMember") }
        if !s.viaRoles.isEmpty { return ADT.format("native.admin.inheritedVia", s.viaRoles.joined(separator: ", ")) }
        return nil
    }
}

struct AdminSheetId: Identifiable {
    let id: String
}

/// A dimension grant: its label, the values granted here and through roles; tap edits when
/// the catalog lists the values.
struct DimensionRowView: View {
    let row: DimensionGrantRow
    let writable: Bool
    let edit: () -> Void

    var body: some View {
        let direct = row.direct.isEmpty ? ADT.text("native.admin.none") : row.direct.joined(separator: ", ")
        let inherited = row.inherited.compactMap { p -> String? in
            guard let role = p.first as String?, let values = p.second as? [String] else { return nil }
            return "\(role): \(values.joined(separator: ", "))"
        }.joined(separator: "; ")
        let subtitle = [direct, inherited].filter { !$0.isEmpty }.joined(separator: " · ")
        if writable && row.choices != nil {
            Button(action: edit) { AdminRow(title: row.label, subtitle: subtitle) }
                .accessibilityIdentifier(AdminIds.dimension(row.key))
        } else {
            AdminRow(title: row.label, subtitle: subtitle).accessibilityIdentifier(AdminIds.dimension(row.key))
        }
    }
}

/// The values of one dimension granted directly: ticks over the catalog's values, one save.
struct DimensionSheet: View {
    let row: DimensionGrantRow
    let done: ([String]) -> Void
    @State private var picked: Set<String> = []

    var body: some View {
        NavigationStack {
            List(row.choices ?? [], id: \.self) { v in
                Button {
                    if picked.contains(v) { picked.remove(v) } else { picked.insert(v) }
                } label: {
                    LabeledContent {
                        if picked.contains(v) { Image(systemName: "checkmark").foregroundStyle(.tint) }
                    } label: {
                        Text(verbatim: v).foregroundStyle(.primary)
                    }
                }
                .accessibilityIdentifier(AdminIds.dimensionValue(v))
                .accessibilityAddTraits(picked.contains(v) ? .isSelected : [])
            }
            .navigationTitle(Text(verbatim: row.label))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("kernel.common.save") { done((row.choices ?? []).filter { picked.contains($0) }) }
                        .accessibilityIdentifier(AdminIds.dimensionSave)
                }
            }
        }
        .onAppear { picked = Set(row.direct) }
    }
}

/// The server's one question on deactivate: who takes over the companies and open deals.
private struct AccountsSheet: View {
    let who: String
    let people: [ListAdminUsersDataItem]
    let answer: (any AccountsTo) -> Void

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(people, id: \.id) { p in
                        Button { answer(SwiftAdminCalls.shared.accountsToPerson(userId: p.id)) } label: { AdminRow(title: p.name, subtitle: p.email) }
                            .accessibilityIdentifier(AdminIds.accountsTo(p.id))
                    }
                } header: {
                    Text(verbatim: ADT.format("native.admin.accountsQuestion", who)).textCase(nil)
                } footer: {
                    Text("kernel.settingsUi.accountsToGiveTo")
                }
                Section {
                    Button("kernel.settingsUi.accountsToNobody") { answer(SwiftAdminCalls.shared.accountsToNobody()) }
                        .accessibilityIdentifier(AdminIds.accountsNobody)
                }
            }
            .navigationTitle(Text("kernel.settingsUi.deactivateUser"))
            .navigationBarTitleDisplayMode(.inline)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AdminIds.accounts)
    }
}

/// Link an imported author to a person: pick, preview what moves, one confirm "Link and merge".
private struct MergeSheet: View {
    let model: PersonModel
    let who: String
    let people: [ListAdminUsersDataItem]
    let confirm: () -> Void

    var body: some View {
        NavigationStack {
            List {
                Section { Text("kernel.settingsUi.mergeImportedDescription").font(.footnote).foregroundStyle(.secondary) }
                if model.merge?.targetId == nil {
                    Section("kernel.settingsUi.mergeImportedPickPerson") {
                        ForEach(people, id: \.id) { p in
                            Button { Task { await model.pickMergeTarget(id: p.id, name: p.name) } } label: { AdminRow(title: p.name, subtitle: p.email) }
                                .accessibilityIdentifier(AdminIds.accountsTo(p.id))
                        }
                    }
                } else {
                    Section {
                        if let c = model.merge?.preview?.counts {
                            Text(verbatim: ADT.format(
                                "kernel.settingsUi.mergeImportedPreview", String(c.messagesAuthored), String(c.messagesMentioning),
                                String(c.reactionsMoved), String(c.filesMoved), model.merge?.targetName ?? "", String(c.threadsCreated)))
                        } else {
                            Text("kernel.settingsUi.mergeImportedLoading").foregroundStyle(.secondary)
                        }
                        PrimaryButton(title: "kernel.settingsUi.mergeImportedConfirm", id: AdminIds.confirm, fullWidth: true, action: confirm)
                            .disabled(model.merge?.preview == nil || model.busy)
                    }
                }
            }
            .navigationTitle(Text(verbatim: ADT.format("kernel.settingsUi.mergeImportedTitle", who)))
            .navigationBarTitleDisplayMode(.inline)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AdminIds.merge)
    }
}

// ---- roles ----------------------------------------------------------------------------------

struct RolesScreen: View {
    let app: AppModel
    let session: AdminSession
    @State private var model: RolesModel?

    var body: some View {
        Group {
            if let model {
                if let roles = model.roles.value {
                    if roles.isEmpty {
                        ContentUnavailableView("kernel.settingsUi.noRolesDefinedYet", systemImage: "person.badge.key")
                    } else {
                        List(roles, id: \.id) { r in
                            Button { app.push(.admin(section: "roles", itemId: r.id), on: .you) } label: {
                                AdminRow(title: r.name, subtitle: r.description_, meta: AdminFormat.members(Int(r.memberCount)))
                            }
                            .accessibilityIdentifier(AdminIds.role(r.id))
                        }
                        .refreshable { await model.start() }
                    }
                } else {
                    AdminLoadState(load: model.roles) { Task { await model.start() } }
                }
            } else {
                ProgressView()
            }
        }
        .navigationTitle(Text("kernel.nav.section.roles"))
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("native.admin.newRole") { app.push(.adminNewRole, on: .you) }
                    .disabled(session.isOffline)
                    .accessibilityIdentifier(AdminIds.newRoleButton)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AdminIds.roles)
        .task {
            if model == nil { model = RolesModel(session: session) }
            await model?.start()
        }
    }
}

struct NewRoleScreen: View {
    let app: AppModel
    let session: AdminSession
    @State private var model: NewRoleModel?

    var body: some View {
        Group {
            if let model { NewRoleForm(app: app, model: model) } else { ProgressView() }
        }
        .navigationTitle(Text("native.admin.newRole"))
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AdminIds.newRole)
        .task { if model == nil { model = NewRoleModel(session: session) } }
    }
}

private struct NewRoleForm: View {
    let app: AppModel
    @Bindable var model: NewRoleModel

    var body: some View {
        Form {
            Section {
                TextField("kernel.name", text: $model.name).accessibilityIdentifier(AdminIds.newRoleName)
                TextField("kernel.description", text: $model.description, axis: .vertical).accessibilityIdentifier(AdminIds.newRoleDescription)
            } footer: {
                if model.missingName { Text("native.admin.nameRequired").foregroundStyle(.red) } else { Text("kernel.settingsUi.aPermissionPresetTickTheCapabilities") }
            }
            Section {
                PrimaryButton(title: "kernel.common.create", id: AdminIds.newRoleCreate, fullWidth: true) {
                    Task {
                        guard let id = await model.create() else { return }
                        var path = app.path(for: .you)
                        if path.last == .adminNewRole { path.removeLast() }
                        path.append(.admin(section: "roles", itemId: id))
                        app.setPath(path, for: .you)
                    }
                }
                .disabled(model.sending || model.session.isOffline)
            }
            .listRowBackground(Color.clear)
        }
    }
}

/// A role: capabilities grouped by app as on the web, dimension grants, members, Delete.
struct RoleScreen: View {
    let app: AppModel
    let session: AdminSession
    let roleId: String
    @State private var model: RoleModel?

    var body: some View {
        Group {
            if let model { RoleBody(app: app, model: model) } else { ProgressView() }
        }
        .navigationTitle(Text(verbatim: model?.role.value?.name ?? ADT.text("kernel.nav.section.roles")))
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AdminIds.rolePage)
        .task {
            if model == nil {
                let made = RoleModel(session: session, roleId: roleId)
                model = made
                await made.start()
            }
        }
    }
}

private struct RoleBody: View {
    let app: AppModel
    @Bindable var model: RoleModel
    @State private var confirm: AdminConfirm?
    @State private var editingDimension: String?

    private var writable: Bool { !model.session.isOffline }

    var body: some View {
        if let r = model.role.value {
            content(r)
        } else {
            AdminLoadState(load: model.role, notFound: "kernel.settingsUi.roleNotFound") { Task { await model.start() } }
        }
    }

    private func grants(_ r: GetRoleData) -> [DimensionGrantRow] { SwiftAdmin.shared.roleDimensions(role: r, catalog: model.dimensions) }

    private func content(_ r: GetRoleData) -> some View {
        List {
            Section {
                if let d = r.description_, !d.isEmpty { Text(verbatim: d) }
                Text("kernel.settingsUi.aPermissionPresetTickTheCapabilities").font(.footnote).foregroundStyle(.secondary)
            }
            ForEach(model.groups, id: \.app) { g in
                Section {
                    if let w = g.wildcard {
                        capability(w.scope, title: ADT.format("kernel.capabilities.fullAppAccess", g.app), detail: w.description_)
                    }
                    ForEach(g.scopes, id: \.scope) { s in capability(s.scope, title: s.scope, detail: s.description_) }
                } header: {
                    Text(verbatim: [g.app, ADT.format("native.admin.grantedOf", String(SwiftAdmin.shared.grantedCount(group: g, granted: model.granted)), String(g.total))].joined(separator: "  "))
                }
            }
            if !model.dimensions.isEmpty {
                Section("kernel.settingsUi.whichTeamsAndSensitivityLevels") {
                    ForEach(grants(r), id: \.key) { d in DimensionRowView(row: d, writable: writable) { editingDimension = d.key } }
                }
            }
            Section {
                ForEach(r.members, id: \.id) { m in
                    HStack {
                        Button { app.push(.admin(section: "users", itemId: m.id), on: .you) } label: { AdminRow(title: m.name, subtitle: m.email) }
                            .accessibilityIdentifier(AdminIds.member(m.id))
                        Button("native.admin.remove") {
                            confirm = AdminConfirm(id: "member:\(m.id)", title: ADT.format("native.admin.removeMemberTitle", m.name, r.name),
                                                   action: ADT.text("native.admin.remove"))
                        }
                        .buttonStyle(.borderless)
                        .disabled(!writable)
                        .accessibilityIdentifier(AdminIds.memberRemove(m.id))
                    }
                }
            } header: {
                Text("kernel.members")
            } footer: {
                Text(verbatim: AdminFormat.members(r.members.count))
            }
            Section {
                Button("kernel.settingsUi.deleteRole", role: .destructive) {
                    confirm = AdminConfirm(id: "delete", title: ADT.format("native.admin.deleteRoleTitle", r.name),
                                           message: ADT.text("kernel.settingsUi.thisActionCannotBeUndonePermissions"),
                                           action: ADT.text("kernel.settingsUi.deleteRole"))
                }
                .disabled(!writable || model.busy)
                .accessibilityIdentifier(AdminIds.deleteRole)
            }
        }
        .searchable(text: $model.query, prompt: Text("kernel.searchPermissions"))
        .refreshable { await model.start() }
        .adminConfirm($confirm) { c in
            Task {
                if c.id == "delete" {
                    if await model.delete() {
                        var path = app.path(for: .you)
                        if !path.isEmpty { path.removeLast() }
                        app.setPath(path, for: .you)
                    }
                } else if c.id.hasPrefix("member:") {
                    await model.removeMember(String(c.id.dropFirst("member:".count)))
                }
            }
        }
        .sheet(item: Binding(get: { editingDimension.map { AdminSheetId(id: $0) } }, set: { editingDimension = $0?.id })) { s in
            if let row = grants(r).first(where: { $0.key == s.id }) {
                DimensionSheet(row: row) { values in
                    editingDimension = nil
                    Task { await model.setDimension(s.id, values) }
                }
            }
        }
    }

    private func capability(_ scope: String, title: String, detail: String?) -> some View {
        Toggle(isOn: Binding(get: { model.shown(scope) }, set: { v in Task { await model.setScope(scope, v) } })) {
            AdminRow(title: title, subtitle: detail)
        }
        .disabled(!writable)
        .accessibilityIdentifier(AdminIds.capability(scope))
    }
}
