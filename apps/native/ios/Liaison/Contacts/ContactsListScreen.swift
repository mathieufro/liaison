/// The people list (charter `app-tab:contacts:contact-list`), with Companies as a segmented
/// scope at its top (People / Companies), as Apple's scope bars.
struct ContactsListScreen: View {
    let app: AppModel
    @State private var model: ContactsListModel?
    @State private var companies: CompaniesListModel?
    @State private var scope: ContactsScope = .people

    var body: some View {
        Group {
            if scope == .companies, let companies {
                CompaniesList(model: companies, scope: $scope)
            } else if let model {
                ContactsList(app: app, model: model, scope: $scope)
            } else {
                ProgressView().accessibilityIdentifier("contacts-loading")
            }
        }
        .navigationTitle("contacts.contacts")
        .task {
            guard model == nil, let client = app.client else { return }
            let made = ContactsListModel(client: client.contacts)
            model = made
            await made.start()
        }
        .task(id: scope) {
            guard scope == .companies, companies == nil, let client = app.client else { return }
            let made = CompaniesListModel(client: client.contacts)
            companies = made
            await made.start()
        }
        .onDisappear {
            model?.stop()
            companies?.stop()
        }
    }
}

/// People / Companies, under the search field.
struct ContactsScopePicker: View {
    @Binding var scope: ContactsScope

    var body: some View {
        Picker("contacts.contacts", selection: $scope) {
            Text("contacts.modePeople").tag(ContactsScope.people)
            Text("contacts.companies.title").tag(ContactsScope.companies)
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .accessibilityIdentifier("contacts-scope")
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)
    }
}

private struct ContactsList: View {
    let app: AppModel
    @Bindable var model: ContactsListModel
    @Binding var scope: ContactsScope
    @Environment(\.openURL) private var openURL
    @Environment(\.inListColumn) private var inListColumn
    @State private var newGroupName = ""
    @State private var naming = false

    var body: some View {
        List {
            if !model.selecting {
                ContactsScopePicker(scope: $scope)
            }
            if model.group != nil || (model.narrowed && model.loaded && !model.rows.isEmpty) {
                Section {
                    if let group = model.group {
                        HStack {
                            Text(String(format: String(localized: "contacts.groups.filteredBy"), group.name))
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer()
                            Button("contacts.groups.clearFilter") { Task { await model.setGroup(nil) } }
                                .accessibilityIdentifier("contacts-group-clear")
                        }
                        .accessibilityIdentifier("contacts-group-filter")
                    }
                    if model.narrowed, model.loaded, !model.rows.isEmpty {
                        // Only a search or a filter makes "N of M" worth a line.
                        Text(String(format: String(localized: "contacts.countOf"), "\(model.rows.count)", "\(model.total)"))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier("contacts-count")
                    }
                }
            }
            if model.searching {
                // A search keeps the server's best matches first, in one block.
                Section {
                    ForEach(model.rows) { row in pagedRow(row, last: model.rows.last?.id) }
                    more
                } footer: {
                    if model.mode == .people {
                        Button("contacts.searchAllSendersInstead") { Task { await model.setMode(.all) } }
                            .accessibilityIdentifier("contacts-search-all")
                    }
                }
            } else {
                let sections = ContactsIndex.sections(model.rows) { $0.displayName }
                let last = sections.last?.rows.last?.id
                ForEach(sections) { section in
                    Section {
                        ForEach(section.rows) { row in pagedRow(row, last: last) }
                    } header: {
                        Text(verbatim: section.key).accessibilityAddTraits(.isHeader)
                    }
                    .sectionIndexLabel(Text(verbatim: section.key))
                }
                more
            }
        }
        .listStyle(.plain)
        .listSectionIndexVisibility(model.searching ? .hidden : .visible)
        .overlay { placeholder }
        .searchable(text: $model.query, prompt: Text(model.mode == .people ? "contacts.searchPeople" : "contacts.searchAllSenders"))
        .onSubmit(of: .search) { Task { await model.reload() } }
        .onChange(of: model.query) { _, new in
            if new.isEmpty { Task { await model.reload() } }
        }
        .refreshable { await model.reload() }
        .toolbar { toolbar }
        .safeAreaInset(edge: .bottom) { selectionBar }
        .toast($model.toast)
        .alert("contacts.groups.newGroup", isPresented: $naming) {
            TextField("contacts.groups.groupName", text: $newGroupName)
                .accessibilityIdentifier("contacts-new-group-name")
            Button("contacts.groups.create") {
                let name = newGroupName
                newGroupName = ""
                Task { await model.createGroupAndAdd(name: name) }
            }
            Button("contacts.cancel", role: .cancel) { newGroupName = "" }
        }
        .accessibilityIdentifier("contacts-list")
    }

    /// A row; the last one shown asks for the next page (paging to the end).
    private func pagedRow(_ row: ContactRow, last: String?) -> some View {
        rowView(row)
            .onAppear {
                if row.id == last { Task { await model.loadMore() } }
            }
    }

    @ViewBuilder
    private var more: some View {
        if model.loadingMore {
            ProgressView().frame(maxWidth: .infinity).accessibilityIdentifier("contacts-more")
        }
    }

    @ViewBuilder
    private func rowView(_ row: ContactRow) -> some View {
        // Apple Contacts: the name, and the company as the only secondary line.
        let content = ListRow(id: "contact-\(row.id)", title: row.displayName, subtitle: row.companyLine) {
            Avatar(name: row.displayName, id: nil, seed: row.id, baseSize: 40)
        } accessory: {
            if model.selecting {
                Image(systemName: model.selection.contains(row.id) ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(model.selection.contains(row.id) ? LiaisonColor.accent : .secondary)
                    .accessibilityLabel(String(format: String(localized: "contacts.groups.selectContact"), row.displayName))
            }
        }
        let automated = Group {
            if row.isAutomated {
                Text("contacts.detectedAsANotificationOrNo")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("contact-\(row.id)-automated")
            }
        }
        Group {
            if model.selecting {
                Button { model.toggle(row.id) } label: { VStack(alignment: .leading) { content; automated } }
                    .buttonStyle(.plain)
            } else {
                NavigationLink(value: AppDestination.contact(id: row.id)) { VStack(alignment: .leading) { content; automated } }
            }
        }
        .swipeActions(edge: .trailing) {
            if let mail = row.mailURL {
                Button { openURL(mail) } label: { Label("contacts.fieldEmail", systemImage: "envelope") }
                    .tint(LiaisonColor.accent)
                    .accessibilityIdentifier("contact-\(row.id)-email")
            }
            if let tel = row.phoneURL {
                Button { openURL(tel) } label: { Label("native.contacts.call", systemImage: "phone") }
                    .tint(.green)
                    .accessibilityIdentifier("contact-\(row.id)-call")
            }
        }
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                Picker("contacts.contactFilter", selection: Binding(get: { model.mode }, set: { mode in Task { await model.setMode(mode) } })) {
                    Text("contacts.modePeople").tag(ContactsMode.people)
                    Text("contacts.modeAll").tag(ContactsMode.all)
                }
                .accessibilityIdentifier("contacts-mode")
                Text(model.mode == .people ? "contacts.modePeopleHint" : "contacts.modeAllHint")
                if !model.groups.isEmpty {
                    Section("contacts.groups.title") {
                        Button("contacts.groups.allContacts") { Task { await model.setGroup(nil) } }
                        ForEach(model.groups) { group in
                            Button(group.name) { Task { await model.setGroup(group) } }
                        }
                    }
                }
                if inListColumn, !model.selecting {
                    // The narrow list column keeps its title readable: Select folds in here.
                    Section {
                        Button("native.contacts.select", systemImage: "checkmark.circle") { model.selecting = true }
                            .accessibilityIdentifier("contacts-select")
                    }
                }
            } label: {
                Label("contacts.contactFilter", systemImage: "line.3.horizontal.decrease.circle")
            }
            .accessibilityIdentifier("contacts-filter")
        }
        if !inListColumn || model.selecting {
            ToolbarItem(placement: .topBarTrailing) {
                Button(model.selecting ? "contacts.groups.clearSelection" : "native.contacts.select") {
                    if model.selecting { model.clearSelection() } else { model.selecting = true }
                }
                .accessibilityIdentifier("contacts-select")
            }
        }
    }

    @ViewBuilder
    private var selectionBar: some View {
        if model.selecting, !model.selection.isEmpty {
            HStack(spacing: 12) {
                Text(String(format: String(localized: "contacts.groups.selectedCount"), "\(model.selection.count)"))
                    .font(.subheadline.weight(.medium))
                    .accessibilityIdentifier("contacts-selected-count")
                Spacer()
                Menu {
                    ForEach(model.groups) { group in
                        Button(group.name) { Task { await model.addSelection(to: group) } }
                    }
                    Button("contacts.groups.newGroup", systemImage: "plus") { naming = true }
                } label: {
                    Label("contacts.groups.addToGroup", systemImage: "person.3")
                }
                .accessibilityIdentifier("contacts-add-to-group")
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .glassEffect(.regular, in: Capsule())
            .padding(.horizontal, 16)
        }
    }

    @ViewBuilder
    private var placeholder: some View {
        if model.rows.isEmpty {
            if !model.loaded || model.loading {
                ProgressView().accessibilityIdentifier("contacts-loading")
            } else if let failure = model.failure {
                if failure == .offline {
                    EmptyState(title: "native.contacts.offlineTitle", systemImage: "icloud.slash", message: "native.contacts.offlineMessage", id: "contacts-offline")
                } else {
                    ErrorState(title: "native.contacts.loadFailed", id: "contacts-error") { Task { await model.reload() } }
                }
            } else if model.searching {
                EmptyState(
                    title: LocalizedStringKey(String(format: String(localized: "contacts.noMatch"), model.query)),
                    systemImage: "magnifyingglass", id: "contacts-no-match")
            } else if model.group != nil {
                EmptyState(title: "contacts.groups.emptyGroup", systemImage: "person.3", id: "contacts-group-empty")
            } else if model.mode == .people {
                EmptyState(title: "contacts.noPeopleYet", systemImage: "person.2", message: "contacts.appearAutomatically", id: "contacts-empty")
            } else {
                EmptyState(title: "contacts.noContactsYet", systemImage: "person.2", message: "contacts.appearAutomatically", id: "contacts-empty")
            }
        }
    }
}
