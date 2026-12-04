// SPDX-License-Identifier: FSL-1.1-ALv2
import Observation
import SwiftUI

/// The companies list (charter `app-tab:contacts:company-list`): search, paging to the end,
/// cached offline, refreshed on `kernel/company` events.
@Observable
@MainActor
final class CompaniesListModel {
    let client: ContactsClient
    private(set) var rows: [CompanyRow] = []
    private(set) var total = 0
    private(set) var loaded = false
    private(set) var failure: CoreFailure?
    var query = ""
    private var page = 1
    private var generation = 0
    private var eventsTask: Task<Void, Never>?

    init(client: ContactsClient) { self.client = client }

    var hasMore: Bool { rows.count < total }
    var searching: Bool { !query.trimmingCharacters(in: .whitespaces).isEmpty }

    func start() async {
        if eventsTask == nil {
            let stream = client.events()
            eventsTask = Task { [weak self] in
                for await event in stream {
                    switch event {
                    case .companyChanged, .resync: await self?.reload()
                    case .contactChanged: continue
                    }
                }
            }
        }
        if !loaded, let cached = client.cachedCompanies() {
            rows = cached.rows
            total = cached.total
            loaded = true
        }
        await reload()
    }

    func stop() {
        eventsTask?.cancel()
        eventsTask = nil
    }

    func reload() async {
        generation += 1
        let mine = generation
        let q = searching ? query.trimmingCharacters(in: .whitespaces) : nil
        do {
            let first = try await client.fetchCompanies(page: 1, query: q)
            guard mine == generation else { return }
            rows = first.rows
            total = first.total
            page = 1
            failure = nil
        } catch {
            guard mine == generation else { return }
            failure = error
            if q != nil { rows = [] }
        }
        loaded = true
    }

    func loadMore() async {
        guard hasMore, failure == nil else { return }
        let mine = generation
        let q = searching ? query.trimmingCharacters(in: .whitespaces) : nil
        guard let next = try? await client.fetchCompanies(page: page + 1, query: q), mine == generation else { return }
        let known = Set(rows.map(\.id))
        rows += next.rows.filter { !known.contains($0.id) }
        total = next.rows.isEmpty ? rows.count : next.total
        page += 1
    }
}

struct CompaniesListScreen: View {
    let app: AppModel
    @State private var model: CompaniesListModel?

    var body: some View {
        Group {
            if let model { CompaniesList(model: model) } else { ProgressView() }
        }
        .navigationTitle("contacts.companies.title")
        .task {
            guard model == nil, let client = app.client else { return }
            let made = CompaniesListModel(client: client.contacts)
            model = made
            await made.start()
        }
        .onDisappear { model?.stop() }
    }
}

private struct CompaniesList: View {
    @Bindable var model: CompaniesListModel

    var body: some View {
        List {
            Section {
                ForEach(model.rows) { row in
                    NavigationLink(value: AppDestination.company(id: row.id)) {
                        ListRow(id: "company-\(row.id)", title: row.name, subtitle: Self.subtitle(row)) {
                            Image(systemName: "building.2").font(.title3).foregroundStyle(LiaisonColor.accent).frame(width: 32)
                        }
                    }
                    .onAppear { if row.id == model.rows.last?.id { Task { await model.loadMore() } } }
                }
            } header: {
                if model.loaded, !model.rows.isEmpty, !model.searching {
                    Text(String(format: String(localized: "contacts.companies.countLine"), "\(model.total)"))
                        .accessibilityIdentifier("companies-count")
                }
            }
        }
        .listStyle(.insetGrouped)
        .overlay { placeholder }
        .searchable(text: $model.query, prompt: Text("contacts.companies.search"))
        .onSubmit(of: .search) { Task { await model.reload() } }
        .onChange(of: model.query) { _, new in if new.isEmpty { Task { await model.reload() } } }
        .refreshable { await model.reload() }
        .accessibilityIdentifier("companies-list")
    }

    static func subtitle(_ row: CompanyRow) -> String {
        var parts: [String] = [
            row.peopleCount == 1
                ? String(localized: "contacts.companies.personOne")
                : String(format: String(localized: "contacts.companies.personMany"), "\(row.peopleCount)")
        ]
        if let stage = row.dealStage { parts.append(String(format: String(localized: "contacts.companies.dealIn"), stage)) }
        if row.possibleDuplicate { parts.append(String(localized: "contacts.companies.possibleDuplicate")) }
        if row.closed { parts.append(String(localized: "contacts.companies.relationshipEnded")) }
        return parts.joined(separator: " · ")
    }

    @ViewBuilder
    private var placeholder: some View {
        if model.rows.isEmpty {
            if !model.loaded {
                ProgressView().accessibilityIdentifier("companies-loading")
            } else if let failure = model.failure {
                if failure == .offline {
                    EmptyState(title: "native.contacts.offlineTitle", systemImage: "icloud.slash", message: "native.contacts.offlineMessage", id: "companies-offline")
                } else {
                    ErrorState(title: "contacts.companies.loadError", id: "companies-error") { Task { await model.reload() } }
                }
            } else if model.searching {
                EmptyState(
                    title: LocalizedStringKey(String(format: String(localized: "contacts.companies.noMatch"), model.query)),
                    systemImage: "magnifyingglass", id: "companies-no-match")
            } else {
                EmptyState(title: "contacts.companies.emptyTitle", systemImage: "building.2", message: "contacts.companies.emptyHint", id: "companies-empty")
            }
        }
    }
}

// ---- company detail ------------------------------------------------------------------

/// One company (charter `app-tab:contacts:company-detail`): on a phone three sections
/// (Overview, Timeline, Discussion), the duplicate suggestion, add a person, the client
/// portal admin panel only when the server lets this user read it, delete behind a confirm.
@Observable
@MainActor
final class CompanyDetailModel {
    enum Section: String, CaseIterable { case overview, timeline, discussion }

    let client: ContactsClient
    let id: String
    private(set) var company: CompanyDetail?
    private(set) var notFound = false
    private(set) var failure: CoreFailure?
    private(set) var similar: [SimilarCompany] = []
    private(set) var dismissedSimilar = Set<String>()
    private(set) var activity: [ActivityItem] = []
    private(set) var activityNext: String?
    private(set) var activityUnavailable: [String] = []
    private(set) var activityFailed = false
    private(set) var portalPeople: [PortalPerson]?
    private(set) var portalLog: [PortalLogEntry]?
    private(set) var busy = false
    private(set) var gone = false
    var section: Section = .overview
    var toast: ToastMessage?
    private var eventsTask: Task<Void, Never>?

    init(client: ContactsClient, id: String) {
        self.client = client
        self.id = id
    }

    func start() async {
        if eventsTask == nil {
            let stream = client.events()
            eventsTask = Task { [weak self] in
                for await event in stream {
                    guard let self else { return }
                    switch event {
                    case .companyChanged(let changed, let deleted) where changed == self.id:
                        if deleted { self.company = nil; self.notFound = true } else { await self.load() }
                    case .resync: await self.load()
                    default: continue
                    }
                }
            }
        }
        if company == nil { company = client.cachedCompany(id: id) }
        await load()
    }

    func stop() {
        eventsTask?.cancel()
        eventsTask = nil
    }

    func load() async {
        do {
            let fresh = try await client.fetchCompany(id: id)
            company = fresh
            failure = nil
            notFound = false
            similar = (try? await client.similarCompanies(to: fresh)) ?? []
            portalPeople = try? await client.fetchPortalPeople(companyId: id) ?? nil
            portalLog = try? await client.fetchPortalLog(companyId: id) ?? nil
            await loadActivity()
        } catch .rejected(let status, _) where status == 404 || status == 403 {
            company = nil
            notFound = true
        } catch {
            failure = error
        }
    }

    func loadActivity() async {
        do {
            let page = try await client.fetchCompanyActivity(id: id, before: nil)
            activity = page.items
            activityNext = page.nextBefore
            activityUnavailable = page.unavailable
            activityFailed = false
        } catch {
            activityFailed = true
        }
    }

    func loadOlderActivity() async {
        guard let before = activityNext, let page = try? await client.fetchCompanyActivity(id: id, before: before) else { return }
        let known = Set(activity.map(\.id))
        activity += page.items.filter { !known.contains($0.id) }
        activityNext = page.nextBefore
    }

    var suggestion: SimilarCompany? { similar.first { !dismissedSimilar.contains($0.id) } }

    func keepSeparate(_ other: SimilarCompany) {
        dismissedSimilar.insert(other.id)
        toast = ToastMessage(text: String(format: String(localized: "contacts.companies.keptSeparate"), other.name))
    }

    private func write(_ failedKey: String.LocalizationValue, _ body: () async throws(CoreFailure) -> Void) async -> Bool {
        guard !busy else { return false }
        busy = true
        defer { busy = false }
        do {
            try await body()
            return true
        } catch {
            toast = ToastMessage(
                text: error == .offline ? String(localized: "native.contacts.offlineWrite") : String(localized: failedKey),
                systemImage: "exclamationmark.triangle")
            return false
        }
    }

    func addPerson(_ person: ContactRow) async {
        guard let company else { return }
        let failed = String.LocalizationValue(stringLiteral: "native.contacts.addPersonFailed")
        if await write(failed, { () throws(CoreFailure) in
            try await client.linkPeople(companyId: id, contactIds: [person.id])
        }) {
            toast = ToastMessage(text: String(format: String(localized: "contacts.companies.addPersonDone"), person.displayName, company.name))
            await load()
        }
    }

    func endPortal() async {
        if await write("native.contacts.saveFailed", { () throws(CoreFailure) in
            try await client.endPortalAccess(companyId: id)
        }) { portalPeople = try? await client.fetchPortalPeople(companyId: id) ?? nil }
    }

    func delete() async {
        if await write("native.contacts.deleteFailed", { () throws(CoreFailure) in
            try await client.deleteCompany(id: id)
        }) { gone = true }
    }

    func openDiscussion() async -> String? {
        do {
            return try await client.openCompanyDiscussion(id: id)
        } catch {
            toast = ToastMessage(
                text: error == .offline ? String(localized: "native.contacts.offlineWrite") : String(localized: "contacts.companies.discussionUnavailable"),
                systemImage: "exclamationmark.triangle")
            return nil
        }
    }
}

struct CompanyDetailScreen: View {
    let app: AppModel
    let companyId: String
    @State private var model: CompanyDetailModel?

    var body: some View {
        Group {
            if let model { CompanyDetailBody(app: app, model: model) } else { ProgressView() }
        }
        .navigationBarTitleDisplayMode(.inline)
        .task {
            guard model == nil, let client = app.client else { return }
            let made = CompanyDetailModel(client: client.contacts, id: companyId)
            model = made
            await made.start()
        }
        .onDisappear { model?.stop() }
    }
}

private struct CompanyDetailBody: View {
    let app: AppModel
    @Bindable var model: CompanyDetailModel
    @Environment(\.dismiss) private var dismiss
    @State private var addingPerson = false
    @State private var confirmDelete = false
    @State private var confirmEndPortal = false

    var body: some View {
        content
            .toast($model.toast)
            .toolbar { toolbar }
            .sheet(isPresented: $addingPerson) {
                if let client = app.client {
                    AddPersonSheet(client: client.contacts) { person in await model.addPerson(person) }
                        .presentationDetents([.large])
                }
            }
            .confirmationDialog("native.contacts.deleteCompanyConfirm", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("native.contacts.deleteCompany", role: .destructive) { Task { await model.delete() } }
                    .accessibilityIdentifier("company-delete-confirm")
                Button("contacts.cancel", role: .cancel) {}
            }
            .confirmationDialog("native.contacts.endPortalConfirm", isPresented: $confirmEndPortal, titleVisibility: .visible) {
                Button("native.contacts.endPortal", role: .destructive) { Task { await model.endPortal() } }
                Button("contacts.cancel", role: .cancel) {}
            }
            .onChange(of: model.gone) { _, gone in if gone { dismiss() } }
    }

    @ViewBuilder
    private var content: some View {
        if let company = model.company {
            List {
                Section {
                    Picker("contacts.companies.phoneTabs", selection: $model.section) {
                        Text("contacts.companies.phoneOverview").tag(CompanyDetailModel.Section.overview)
                        Text("contacts.companies.phoneTimeline").tag(CompanyDetailModel.Section.timeline)
                        Text("contacts.companies.phoneDiscussion").tag(CompanyDetailModel.Section.discussion)
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("company-sections")
                }
                switch model.section {
                case .overview:
                    overview(company)
                    AddOnSlotCards(slot: "company_detail", entityId: company.id)
                case .timeline:
                    ActivitySection(
                        items: model.activity, failed: model.activityFailed, unavailable: model.activityUnavailable,
                        hasOlder: model.activityNext != nil, emptyKey: "contacts.activity.empty", idPrefix: "company",
                        open: { app.openDetail($0) },
                        retry: { Task { await model.loadActivity() } },
                        older: { Task { await model.loadOlderActivity() } })
                case .discussion:
                    Section {
                        Button {
                            Task {
                                if let thread = await model.openDiscussion() {
                                    app.push(.thread(id: thread, replyRootId: nil, focusMessageId: nil))
                                }
                            }
                        } label: {
                            Label("contacts.companies.discussion", systemImage: "bubble.left.and.bubble.right")
                        }
                        .accessibilityIdentifier("company-discussion")
                    } footer: {
                        Text(String(format: String(localized: "contacts.companies.discussionPlaceholder"), company.name))
                    }
                }
            }
            .listStyle(.insetGrouped)
            .refreshable { await model.load() }
            .navigationTitle(company.name)
            .addOnSlot("company_detail")
            .accessibilityIdentifier("company-detail")
        } else if model.notFound {
            EmptyState(title: "contacts.companies.noAccess", systemImage: "lock", message: "contacts.companies.noAccessHint", id: "company-no-access")
        } else if let failure = model.failure {
            if failure == .offline {
                EmptyState(title: "native.contacts.offlineTitle", systemImage: "icloud.slash", message: "native.contacts.offlineMessage", id: "company-offline")
            } else {
                ErrorState(title: "native.contacts.loadFailed", id: "company-error") { Task { await model.load() } }
            }
        } else {
            ProgressView().accessibilityIdentifier("company-loading")
        }
    }

    @ViewBuilder
    private func overview(_ company: CompanyDetail) -> some View {
        if let other = model.suggestion {
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    Text(String(format: String(localized: "contacts.companies.duplicateTitle"), other.name)).font(.headline)
                    Text(Self.reasonKey(other.reason)).font(.subheadline).foregroundStyle(.secondary)
                    HStack {
                        NavigationLink(value: AppDestination.company(id: other.id)) {
                            Text(String(format: String(localized: "native.contacts.openCompany"), other.name))
                        }
                        .accessibilityIdentifier("company-duplicate-open")
                    }
                    Button("contacts.companies.keepSeparate") { model.keepSeparate(other) }
                        .buttonStyle(.borderless)
                        .accessibilityIdentifier("company-keep-separate")
                }
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("company-duplicate")
            }
        }
        Section {
            if let domain = company.domain { LabeledContent("contacts.companies.newCompanyDomain", value: domain) }
            Text(Self.visibilityKey(company.visibility)).accessibilityIdentifier("company-visibility")
            if company.closed { Text("contacts.companies.relationshipEnded").foregroundStyle(.secondary) }
            if let description = company.description, !description.isEmpty { Text(description).fixedSize(horizontal: false, vertical: true) }
        }
        Section("contacts.companies.peopleSection") {
            Text(company.peopleCount == 1
                ? String(localized: "contacts.companies.personOne")
                : String(format: String(localized: "contacts.companies.personMany"), "\(company.peopleCount)"))
                .accessibilityIdentifier("company-people-count")
            if let main = company.mainContactId {
                NavigationLink(value: AppDestination.contact(id: main)) { Text("contacts.companies.mainContact") }
                    .accessibilityIdentifier("company-main-contact")
            }
            if company.peopleCount == 0 { Text("contacts.companies.noPeopleNew").font(.footnote).foregroundStyle(.secondary) }
            Button("contacts.companies.addPerson", systemImage: "person.badge.plus") { addingPerson = true }
                .disabled(model.busy)
                .accessibilityIdentifier("company-add-person")
        }
        Section("contacts.companies.deals") {
            if let title = company.dealTitle {
                Text(title)
                if let stage = company.dealStage { Text(String(format: String(localized: "contacts.companies.dealIn"), stage)).foregroundStyle(.secondary) }
            } else {
                Text("contacts.companies.noOpenDeal").foregroundStyle(.secondary)
            }
        }
        if let people = model.portalPeople {
            Section {
                if people.isEmpty { Text("native.contacts.portalNobody").foregroundStyle(.secondary) }
                ForEach(people) { person in
                    LabeledContent(person.name) { Text(Self.portalStatusKey(person.status)) }
                        .accessibilityIdentifier("portal-person-\(person.id)")
                }
                if people.contains(where: { $0.status == "active" }) {
                    Button("native.contacts.endPortal", role: .destructive) { confirmEndPortal = true }
                        .accessibilityIdentifier("portal-end")
                }
            } header: {
                Text("native.contacts.portalTitle")
            } footer: {
                Text("native.contacts.portalInviteOnWeb")
            }
            .accessibilityIdentifier("company-portal")
        }
        if let log = model.portalLog, !log.isEmpty {
            Section("native.contacts.portalLog") {
                ForEach(log) { entry in
                    LabeledContent(entry.action.replacingOccurrences(of: "_", with: " ")) {
                        Text(entry.at?.formatted(.relative(presentation: .named)) ?? "")
                    }
                }
            }
            .accessibilityIdentifier("company-portal-log")
        }
    }

    static func reasonKey(_ reason: String) -> LocalizedStringKey {
        switch reason {
        case "domain": "contacts.companies.duplicateSameDomain"
        case "name": "contacts.companies.duplicateSameName"
        default: "contacts.companies.duplicateBoth"
        }
    }

    static func visibilityKey(_ v: ContactVisibility) -> LocalizedStringKey {
        switch v {
        case .organisation: "contacts.companies.visibleToTeam"
        case .private: "contacts.companies.onlyYou"
        case .shared: "contacts.companies.sharedWithSome"
        }
    }

    static func portalStatusKey(_ status: String) -> LocalizedStringKey {
        switch status {
        case "active": "native.contacts.portalActive"
        case "invited": "native.contacts.portalInvited"
        default: "native.contacts.portalEnded"
        }
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        if model.company != nil {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("native.contacts.deleteCompany", systemImage: "trash", role: .destructive) { confirmDelete = true }
                        .accessibilityIdentifier("company-delete")
                } label: {
                    Label("contacts.companies.moreActions", systemImage: "ellipsis.circle")
                }
                .disabled(model.busy)
                .accessibilityIdentifier("company-more")
            }
        }
    }
}

/// "Add person": search the people list, pick one; a full-height sheet.
struct AddPersonSheet: View {
    let client: ContactsClient
    let add: (ContactRow) async -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var results: [ContactRow] = []
    @State private var searched = false

    var body: some View {
        NavigationStack {
            List {
                ForEach(results) { row in
                    Button {
                        Task {
                            await add(row)
                            dismiss()
                        }
                    } label: {
                        ListRow(id: "add-person-\(row.id)", title: row.displayName, subtitle: row.company ?? row.email)
                    }
                    .buttonStyle(.plain)
                }
            }
            .overlay {
                if searched, results.isEmpty {
                    EmptyState(title: "contacts.companies.addPersonNone", systemImage: "person.crop.circle.badge.questionmark", id: "add-person-none")
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: Text("contacts.companies.addPersonSearch"))
            .onSubmit(of: .search) {
                Task {
                    let q = query.trimmingCharacters(in: .whitespaces)
                    results = (try? await client.fetchContacts(page: 1, query: q.isEmpty ? nil : q, mode: .people, groupId: nil))?.rows ?? []
                    searched = true
                }
            }
            .navigationTitle("contacts.companies.addPerson")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("contacts.cancel") { dismiss() } }
            }
        }
    }
}
