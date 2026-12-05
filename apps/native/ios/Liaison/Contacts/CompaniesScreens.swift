// SPDX-License-Identifier: FSL-1.1-ALv2
import Observation
import SwiftUI
@preconcurrency import LiaisonCore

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
    /// The companies this one looks like; the panel shows the first.
    private(set) var duplicates: [SimilarCompany] = []
    /// The first duplicate as read: its people and deal, and which company a merge keeps.
    private(set) var duplicateOther: CompanyDetail?
    /// "Merge into" waiting its few seconds with Undo: the company merged away and the one kept.
    private(set) var holding: (away: String, keep: String)?
    /// The pair just kept apart, for Undo.
    private(set) var keptApart: SimilarCompany?
    /// Set after a merge that kept the other company: the screen opens it.
    private(set) var mergedInto: String?
    private var holdTask: Task<Void, Never>?
    private(set) var activity: [ActivityItem] = []
    private(set) var activityNext: String?
    private(set) var activityUnavailable: [String] = []
    private(set) var activityFailed = false
    private(set) var portalPeople: [PortalPerson]?
    private(set) var portalLog: [PortalLogEntry]?
    /// The company's sign-in rule (second step required), or nil when not read.
    private(set) var portalSignIn: Bool?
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
        undoMerge()
    }

    func load() async {
        do {
            let fresh = try await client.fetchCompany(id: id)
            company = fresh
            failure = nil
            notFound = false
            await loadDuplicates()
            portalPeople = try? await client.fetchPortalPeople(companyId: id) ?? nil
            portalLog = try? await client.fetchPortalLog(companyId: id) ?? nil
            if portalPeople != nil { portalSignIn = await client.fetchPortalSignIn(companyId: id) }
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

    var suggestion: SimilarCompany? { duplicates.first }

    func loadDuplicates() async {
        duplicates = (try? await client.companyDuplicates(of: id)) ?? []
        duplicateOther = nil
        if let first = duplicates.first { duplicateOther = try? await client.fetchCompany(id: first.id) }
    }

    private static func candidate(_ c: CompanyDetail) -> MergeCandidate {
        MergeCandidate(id: c.id, name: c.name, domain: c.domain, hasOpenDeal: c.dealTitle != nil, peopleCount: Int64(c.peopleCount), createdAt: c.createdAt)
    }

    /// The company a duplicate merge keeps and the one it merges away (the core's rule, as on the web).
    var mergePlan: (away: MergeCandidate, keep: MergeCandidate)? {
        guard let company, let dup = duplicates.first else { return nil }
        let here = Self.candidate(company)
        let other = duplicateOther.map(Self.candidate)
        let keep = CompanyMerge.shared.survivor(here: here, other: other)
        let away = keep.id == here.id ? (other ?? MergeCandidate(id: dup.id, name: dup.name, domain: nil, hasOpenDeal: false, peopleCount: 0, createdAt: nil)) : here
        return (away, keep)
    }

    /// "Merge into": held a few seconds with Undo, then merged; leaving the page merges nothing.
    func startMerge() {
        guard holding == nil, let plan = mergePlan else { return }
        keptApart = nil
        holding = (plan.away.name, plan.keep.name)
        holdTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(CompanyMerge.shared.HOLD_MS))
            guard !Task.isCancelled, let self else { return }
            await self.merge(away: plan.away, keep: plan.keep)
        }
    }

    func undoMerge() {
        holdTask?.cancel()
        holdTask = nil
        holding = nil
    }

    private func merge(away: MergeCandidate, keep: MergeCandidate) async {
        defer { holding = nil }
        var done = false
        if await write("contacts.companies.mergeFailed", { () throws(CoreFailure) in
            done = try await client.mergeCompany(away.id, into: keep.id)
        }) {
            guard done else {
                toast = ToastMessage(text: String(localized: "native.appSettings.pending"))
                return
            }
            toast = ToastMessage(text: String(format: String(localized: "contacts.companies.mergeDone"), away.name, keep.name))
            if keep.id == id { await load() } else { mergedInto = keep.id }
        }
    }

    /// "Keep them separate" (and its Undo): the pair is no longer suggested.
    func keepSeparate(_ other: SimilarCompany, undo: Bool = false) async {
        var done = false
        if await write("contacts.companies.notSameFailed", { () throws(CoreFailure) in
            done = try await client.keepCompaniesApart(id, other.id, undo: undo)
        }) {
            guard done else {
                toast = ToastMessage(text: String(localized: "native.appSettings.pending"))
                return
            }
            if undo {
                keptApart = nil
                await loadDuplicates()
            } else {
                keptApart = other
                duplicates.removeAll { $0.id == other.id }
                duplicateOther = nil
            }
        }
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

    /// A Client portal act (web CompanyPortalSection); the server's answer is said as the web says it.
    func portal(_ act: PortalAct) async {
        var said: PortalMessage?
        if await write("portal.staff.failed", { () throws(CoreFailure) in
            said = try await client.portal(act, companyId: id)
        }) {
            if let said { toast = ToastMessage(text: said.text) }
            await load()
        }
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
    @State private var endReason = ""
    @State private var sharing = false
    @State private var shareModel: ShareSheetModel?

    var body: some View {
        content
            .toast($model.toast)
            .toolbar { toolbar }
            .shareSheet(isPresented: $sharing) {
                if let shareModel, let company = model.company {
                    ShareSheetView(
                        title: String(format: String(localized: "contacts.companies.shareTitle"), company.name), model: shareModel,
                        offline: app.isOffline, selfId: app.meId, copyLink: nil
                    ) {
                        sharing = false
                        Task { await model.load() }
                    }
                }
            }
            .onChange(of: model.mergedInto) { _, kept in
                guard let kept else { return }
                dismiss()
                app.push(.company(id: kept))
            }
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
            .alert("portal.staff.end", isPresented: $confirmEndPortal) {
                TextField("portal.staff.endReason", text: $endReason)
                    .accessibilityIdentifier("portal-end-reason")
                Button("portal.staff.endConfirm", role: .destructive) {
                    let reason = endReason
                    endReason = ""
                    Task { await model.portal(.end(reason: reason)) }
                }
                .accessibilityIdentifier("portal-end-confirm")
                Button("portal.staff.cancel", role: .cancel) { endReason = "" }
            } message: {
                Text("portal.staff.endExplain")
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
        if let holding = model.holding {
            Section {
                HStack {
                    Text(String(format: String(localized: "contacts.companies.mergeHolding"), holding.away, holding.keep))
                    Spacer()
                    Button("contacts.companies.undo") { model.undoMerge() }
                        .buttonStyle(.borderless)
                        .accessibilityIdentifier("company-merge-undo")
                }
                .accessibilityIdentifier("company-merge-holding")
            }
        } else if let kept = model.keptApart {
            Section {
                HStack {
                    Text(String(format: String(localized: "contacts.companies.keptSeparate"), kept.name))
                    Spacer()
                    Button("contacts.companies.undo") { Task { await model.keepSeparate(kept, undo: true) } }
                        .buttonStyle(.borderless)
                        .accessibilityIdentifier("company-kept-undo")
                }
                .accessibilityIdentifier("company-kept")
            }
        } else if let other = model.suggestion {
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    Text(String(format: String(localized: "contacts.companies.duplicateTitle"), other.name)).font(.headline)
                    Text(Self.reasonKey(other.reason)).font(.subheadline).foregroundStyle(.secondary)
                    NavigationLink(value: AppDestination.company(id: other.id)) {
                        Text(Self.otherLine(other, model.duplicateOther))
                    }
                    .accessibilityIdentifier("company-duplicate-open")
                    HStack(spacing: 16) {
                        Button(String(format: String(localized: "contacts.companies.mergeInto"), model.mergePlan?.keep.name ?? company.name)) { model.startMerge() }
                            .buttonStyle(.borderless)
                            .disabled(model.busy)
                            .accessibilityIdentifier("company-duplicate-merge")
                        Button("contacts.companies.keepSeparate") { Task { await model.keepSeparate(other) } }
                            .buttonStyle(.borderless)
                            .disabled(model.busy)
                            .accessibilityIdentifier("company-keep-separate")
                    }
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
            // The Client portal controls (web CompanyPortalSection).
            Section {
                if company.portalEnded {
                    Text("portal.staff.endedState").foregroundStyle(.secondary)
                    Button("portal.staff.restore") { Task { await model.portal(.restore) } }
                        .accessibilityIdentifier("portal-restore")
                } else {
                    if people.isEmpty { Text("portal.staff.empty").foregroundStyle(.secondary) }
                    ForEach(people) { person in
                        LabeledContent(person.name) { Text(Self.portalStatusKey(person.status)) }
                            .accessibilityIdentifier("portal-person-\(person.id)")
                            .swipeActions {
                                Button(person.status == "active" ? "portal.staff.remove" : "portal.staff.cancelInvite", role: .destructive) {
                                    Task { await model.portal(.remove(userId: person.id, name: person.name)) }
                                }
                                if person.status == "active" {
                                    Button("portal.staff.resetTotp") { Task { await model.portal(.resetTotp(userId: person.id, name: person.name)) } }
                                }
                            }
                            .contextMenu {
                                if person.status == "active" {
                                    Button("portal.staff.resetTotp") { Task { await model.portal(.resetTotp(userId: person.id, name: person.name)) } }
                                        .accessibilityIdentifier("portal-reset-\(person.id)")
                                }
                                Button(person.status == "active" ? "portal.staff.remove" : "portal.staff.cancelInvite", role: .destructive) {
                                    Task { await model.portal(.remove(userId: person.id, name: person.name)) }
                                }
                                .accessibilityIdentifier("portal-remove-\(person.id)")
                            }
                    }
                    NavigationLink {
                        PortalInviteScreen { name, email in await model.portal(.invite(name: name, email: email)) }
                    } label: {
                        Label("portal.staff.invite", systemImage: "person.badge.plus")
                    }
                    .accessibilityIdentifier("portal-invite")
                    if let required = model.portalSignIn {
                        LabeledContent("portal.staff.signInOptions") {
                            Button(required ? "portal.staff.optionalTotp" : "portal.staff.requireTotp") {
                                Task { await model.portal(.requireTotp(!required)) }
                            }
                            .accessibilityIdentifier("portal-sign-in")
                        }
                    }
                    Button("portal.staff.end", role: .destructive) { confirmEndPortal = true }
                        .accessibilityIdentifier("portal-end")
                }
            } header: {
                Text("portal.staff.title")
            } footer: {
                if !company.portalEnded { Text("portal.staff.sameForAll") }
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
        LocalizedStringKey(DuplicateSignal.companion.of(wire: reason).reasonKey)
    }

    /// "{name}: 3 people · Spring order" once the other company is read, else its name.
    static func otherLine(_ other: SimilarCompany, _ detail: CompanyDetail?) -> String {
        guard let detail else { return other.name }
        let people = detail.peopleCount == 1
            ? String(localized: "contacts.companies.personOne")
            : String(format: String(localized: "contacts.companies.personMany"), "\(detail.peopleCount)")
        return "\(other.name): \(people) · \(detail.dealTitle ?? String(localized: "contacts.companies.noOpenDeal"))"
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
                    Button("contacts.sharing.share", systemImage: "person.2") {
                        if let client = app.client {
                            shareModel = ShareSheetModel(service: client.contacts.sharing, resource: .company, id: model.id)
                            sharing = true
                        }
                    }
                    .accessibilityIdentifier("company-share")
                    if let company = model.company {
                        NavigationLink(value: AppDestination.mergeCompany(id: company.id)) {
                            Label("contacts.companies.mergeWith", systemImage: "arrow.triangle.merge")
                        }
                        .accessibilityIdentifier("company-merge")
                    }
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

/// "Invite someone" to the company's client portal, as a screen of its own: name and email, then
/// "Send the invitation"; the server says who was invited and the screen goes back.
struct PortalInviteScreen: View {
    let send: (String, String) async -> Void
    @State private var name = ""
    @State private var email = ""
    @State private var sending = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Form {
            TextField("portal.staff.name", text: $name)
                .textContentType(.name)
                .accessibilityIdentifier("portal-invite-name")
            TextField("portal.staff.email", text: $email)
                .textContentType(.emailAddress)
                .keyboardType(.emailAddress)
                .textInputAutocapitalization(.never)
                .accessibilityIdentifier("portal-invite-email")
            Section {
                Button("portal.staff.inviteSend") {
                    sending = true
                    Task {
                        await send(name, email)
                        sending = false
                        dismiss()
                    }
                }
                .disabled(sending || name.trimmingCharacters(in: .whitespaces).isEmpty || !email.contains("@"))
                .accessibilityIdentifier("portal-invite-send")
            } footer: {
                Text("portal.staff.sameForAll")
            }
        }
        .navigationTitle(Text("portal.staff.invite"))
        .accessibilityIdentifier("portal-invite-screen")
    }
}
