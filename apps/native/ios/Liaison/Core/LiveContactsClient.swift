// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// Fans one stream of events out to every screen that listens.
@MainActor
final class EventHub<Event: Sendable> {
    private var subscribers: [UUID: AsyncStream<Event>.Continuation] = [:]

    func stream() -> AsyncStream<Event> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<Event>.makeStream(bufferingPolicy: .bufferingNewest(64))
        subscribers[id] = continuation
        continuation.onTermination = { [weak self] _ in
            Task { @MainActor in self?.subscribers[id] = nil }
        }
        return stream
    }

    func send(_ event: Event) {
        for continuation in subscribers.values { continuation.yield(event) }
    }
}

/// Contacts and companies on the Kotlin core: typed calls, each screen's last answer kept
/// in the core's offline cache (`putSnapshot`, wiped with the session), and the realtime
/// `kernel/contact` and `kernel/company` events.
@MainActor
final class LiveContactsClient: ContactsClient {
    private let connection: ServerConnection
    private let hub = EventHub<ContactsEvent>()
    private var eventsTask: Task<Void, Never>?
    static let pageSize: Int32 = 50

    init(connection: ServerConnection) { self.connection = connection }

    deinit { eventsTask?.cancel() }

    private var api: LiaisonApi { connection.api }
    private var scope: SessionScope? { connection.sessionScope.value }
    private func trace() -> String { TraceId.shared.next() }

    // ---- realtime ------------------------------------------------------------------

    func attach(_ opened: RealtimeSession?) {
        eventsTask?.cancel()
        guard let opened else { return }
        eventsTask = Task { [weak self] in
            for await event in opened.events { self?.handle(event) }
        }
    }

    func detach() {
        eventsTask?.cancel()
        eventsTask = nil
    }

    func events() -> AsyncStream<ContactsEvent> { hub.stream() }

    private func handle(_ event: RealtimeEvent) {
        switch onEnum(of: event) {
        case .event(let e):
            let p = e.payload
            guard p.app == "kernel", let id = p.entityId else { return }
            let deleted = p.action == "delete"
            switch p.entity {
            case "contact":
                if deleted { forget(ContactsCacheKey.contact(id)) }
                hub.send(.contactChanged(id: id, deleted: deleted))
            case "company":
                if deleted { forget(ContactsCacheKey.company(id)) }
                hub.send(.companyChanged(id: id, deleted: deleted))
            default: return
            }
        case .resyncRequired:
            hub.send(.resync)
        default:
            return
        }
    }

    // ---- cache ---------------------------------------------------------------------

    private func keep<T: Encodable>(_ value: T, _ key: String) {
        guard let scope, let cache = connection.cache, let data = try? JSONEncoder().encode(value) else { return }
        let json = String(decoding: data, as: UTF8.self)
        cache.putSnapshot(scope: scope, key: key, json: json)
    }

    private func read<T: Decodable>(_ key: String, as: T.Type) -> T? {
        guard let scope, let cache = connection.cache, let row = cache.snapshot(scope: scope, key: key),
              let json = row.value as? String else { return nil }
        return try? JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    private func forget(_ key: String) {
        guard let scope, let cache = connection.cache else { return }
        cache.removeSnapshot(scope: scope, key: key)
    }

    /// Runs one core call, mapping its error.
    private func call<T>(_ body: () async throws -> T) async throws(CoreFailure) -> T {
        do { return try await body() } catch { throw CoreFailure.from(error) }
    }

    // ---- contacts ------------------------------------------------------------------

    func fetchContacts(page: Int, query: String?, mode: ContactsMode, groupId: String?) async throws(CoreFailure) -> ContactsPage {
        let api = api
        let answer = try await call {
            try await api.listContacts(
                page: Int32(page), limit: Self.pageSize, query: query, mode: mode.rawValue, groupId: groupId, traceId: trace())
        }
        let rows = ((answer.data as? [ListContactsDataItem]) ?? []).map(Self.row)
        let meta = answer.meta as? ListAdminUsersMeta
        let result = ContactsPage(rows: rows, page: page, total: Int(meta?.total ?? Int64(rows.count)))
        if page == 1, query == nil { keep(result, ContactsCacheKey.contacts(mode: mode, groupId: groupId)) }
        return result
    }

    func cachedContacts(mode: ContactsMode, groupId: String?) -> ContactsPage? {
        read(ContactsCacheKey.contacts(mode: mode, groupId: groupId), as: ContactsPage.self)
    }

    func fetchContact(id: String) async throws(CoreFailure) -> ContactDetail {
        let api = api
        let item = try await call { try await api.getContact(id: id, traceId: trace()) }
        let detail = Self.detail(item)
        keep(detail, ContactsCacheKey.contact(id))
        return detail
    }

    func cachedContact(id: String) -> ContactDetail? { read(ContactsCacheKey.contact(id), as: ContactDetail.self) }

    func updateContact(id: String, name: String?, phone: String?, company: String?) async throws(CoreFailure) -> ContactDetail {
        let api = api
        let body = UpdateContactRequest(company: company, externalIds: nil, lawfulBasis: nil, metadata: nil, name: name, phone: phone)
        let item = try await call { try await api.updateContact(id: id, body: body, traceId: trace()) }
        let detail = Self.detail(item)
        keep(detail, ContactsCacheKey.contact(id))
        return detail
    }

    func deleteContact(id: String) async throws(CoreFailure) {
        let api = api
        try await call { try await api.deleteContact(id: id, traceId: trace()) }
        forget(ContactsCacheKey.contact(id))
    }

    func fetchAddresses(contactId: String) async throws(CoreFailure) -> ContactAddresses {
        let api = api
        let answer = try await call { try await api.listContactAddresses(id: contactId, traceId: trace()) }
        let rows = ((answer.data as? [ListContactAddressesDataItem]) ?? []).filter { $0.archivedAt == nil }.map(Self.address)
        return ContactAddresses(rows: rows, canEdit: (answer.meta as? ListContactAddressesMeta)?.canEdit ?? false)
    }

    func verifyAddress(contactId: String, addressId: String, source: String, note: String?) async throws(CoreFailure) {
        let api = api
        let kind: ListContactAddressesDataItemSource =
            switch source {
            case "purchase_order": .purchaseOrder
            case "email": .email
            case "phone_call": .phoneCall
            default: .other
            }
        let body = VerifyContactAddressRequest(fileId: nil, note: note, source: kind)
        _ = try await call { try await api.verifyContactAddress(id: contactId, addressId: addressId, body: body, traceId: trace()) }
    }

    func markAddressStale(contactId: String, addressId: String, stale: Bool) async throws(CoreFailure) {
        let api = api
        _ = try await call {
            try await api.markContactAddressStale(
                id: contactId, addressId: addressId, body: MarkContactAddressStaleRequest(stale: stale), traceId: trace())
        }
    }

    func archiveAddress(contactId: String, addressId: String) async throws(CoreFailure) {
        let api = api
        _ = try await call { try await api.archiveContactAddress(id: contactId, addressId: addressId, traceId: trace()) }
    }

    func fetchContactActivity(id: String, before: String?) async throws(CoreFailure) -> ActivityPage {
        let api = api
        return Self.activity(try await call { try await api.getContactActivity(id: id, before: before, traceId: trace()) })
    }

    func openContactDiscussion(id: String) async throws(CoreFailure) -> String {
        let api = api
        return try await call { try await api.openContactDiscussion(id: id, traceId: trace()) }.threadId
    }

    func fetchGroups() async throws(CoreFailure) -> [ContactGroup] {
        let api = api
        return try await call { try await api.listContactGroups(traceId: trace()) }
            .map { ContactGroup(id: $0.id, name: $0.name, memberCount: Int($0.memberCount)) }
    }

    func fetchGroups(ofContact id: String) async throws(CoreFailure) -> [ContactGroup] {
        let api = api
        return try await call { try await api.listGroupsOfContact(id: id, traceId: trace()) }
            .map { ContactGroup(id: $0.id, name: $0.name, memberCount: 0) }
    }

    func createGroup(name: String) async throws(CoreFailure) -> ContactGroup {
        let api = api
        let made = try await call { try await api.createContactGroup(body: CreateContactGroupRequest(name: name), traceId: trace()) }
        return ContactGroup(id: made.id, name: made.name, memberCount: Int(made.memberCount))
    }

    func addToGroup(groupId: String, contactIds: [String]) async throws(CoreFailure) {
        let api = api
        _ = try await call {
            try await api.addContactGroupMembers(
                groupId: groupId, body: AddContactGroupMembersRequest(contactIds: contactIds), traceId: trace())
        }
    }

    func toggleGroup(groupId: String, contactIds: [String], isMember: Bool) async throws(CoreFailure) {
        let groups = ContactGroupsClient(api: api)
        _ = try await call { try await groups.toggle(contactIds: contactIds, groupId: groupId, isMember: isMember) }
    }

    func mergeContacts(sourceId: String, targetId: String) async throws(CoreFailure) -> ContactDetail {
        let api = api
        let merged = try await call {
            try await api.mergeContacts(
                body: MergeContactsRequest(resolvedFields: nil, sourceId: sourceId, targetId: targetId), traceId: trace())
        }
        forget(ContactsCacheKey.contact(sourceId))
        let detail = Self.detail(merged.contact)
        keep(detail, ContactsCacheKey.contact(detail.id))
        return detail
    }

    func fetchTrustedSenders() async throws(CoreFailure) -> [TrustedSender] {
        let api = api
        return try await call { try await api.listTrustedSenders(traceId: trace()) }
            .map { TrustedSender(id: $0.id, kind: $0.kind.wire, value: $0.value) }
    }

    func trust(kind: String, value: String) async throws(CoreFailure) {
        let api = api
        let k: ListTrustedSendersDataItemKind = kind == "domain" ? .domain : .address
        _ = try await call { try await api.addTrustedSender(body: AddTrustedSenderRequest(kind: k, value: value), traceId: trace()) }
    }

    func removeTrust(id: String) async throws(CoreFailure) {
        let api = api
        try await call { try await api.removeTrustedSender(id: id, traceId: trace()) }
    }

    // ---- companies -----------------------------------------------------------------

    func fetchCompanies(page: Int, query: String?) async throws(CoreFailure) -> CompaniesPage {
        let api = api
        let answer = try await call {
            try await api.listCompanies(page: Int32(page), limit: Self.pageSize, query: query, traceId: trace())
        }
        let rows = ((answer.data as? [ListCompaniesDataItem]) ?? []).map(Self.companyRow)
        let meta = answer.meta as? ListAdminUsersMeta
        let result = CompaniesPage(rows: rows, page: page, total: Int(meta?.total ?? Int64(rows.count)))
        if page == 1, query == nil { keep(result, ContactsCacheKey.companies) }
        return result
    }

    func cachedCompanies() -> CompaniesPage? { read(ContactsCacheKey.companies, as: CompaniesPage.self) }

    func fetchCompany(id: String) async throws(CoreFailure) -> CompanyDetail {
        let api = api
        let item = try await call { try await api.getCompany(id: id, traceId: trace()) }
        let detail = Self.company(item)
        keep(detail, ContactsCacheKey.company(id))
        return detail
    }

    func cachedCompany(id: String) -> CompanyDetail? { read(ContactsCacheKey.company(id), as: CompanyDetail.self) }

    func fetchCompanyActivity(id: String, before: String?) async throws(CoreFailure) -> ActivityPage {
        let api = api
        return Self.activity(try await call { try await api.getCompanyActivity(id: id, before: before, traceId: trace()) })
    }

    func openCompanyDiscussion(id: String) async throws(CoreFailure) -> String {
        let api = api
        return try await call { try await api.openCompanyDiscussion(id: id, traceId: trace()) }.threadId
    }

    func linkPeople(companyId: String, contactIds: [String]) async throws(CoreFailure) {
        let api = api
        _ = try await call {
            try await api.linkCompanyContacts(id: companyId, body: LinkCompanyContactsRequest(contactIds: contactIds), traceId: trace())
        }
    }

    func unlinkPeople(companyId: String, contactIds: [String]) async throws(CoreFailure) {
        let api = api
        _ = try await call {
            try await api.unlinkCompanyContacts(id: companyId, body: LinkCompanyContactsRequest(contactIds: contactIds), traceId: trace())
        }
    }

    func companyDuplicates(of id: String) async throws(CoreFailure) -> [SimilarCompany] {
        let client = CompanyDuplicatesClient(api: api)
        let pairs = try await call { try await client.find() }
        return (pairs[id] ?? []).map { SimilarCompany(id: $0.id, name: $0.name, reason: $0.signal.wire) }
    }

    func keepCompaniesApart(_ id: String, _ otherId: String, undo: Bool) async throws(CoreFailure) -> Bool {
        let client = CompanyDuplicatesClient(api: api)
        let answer = try await call { try await client.markNotSame(selfId: id, otherId: otherId, undo: undo) }
        return !(answer is CompanyWritePending)
    }

    func mergeCompany(_ sourceId: String, into targetId: String) async throws(CoreFailure) -> Bool {
        let client = CompanyDuplicatesClient(api: api)
        let answer = try await call { try await client.merge(sourceId: sourceId, targetId: targetId) }
        return !(answer is CompanyWritePending)
    }

    func mergeCandidates(for id: String, query: String) async throws(CoreFailure) -> [CompanyRow] {
        let client = CompanyDuplicatesClient(api: api)
        let found = try await call { try await client.search(query: query, selfId: id) }
        return found.map { CompanyRow(id: $0.id, name: $0.name, domain: $0.domain, peopleCount: Int($0.peopleCount), dealTitle: nil, dealStage: nil) }
    }

    private(set) lazy var sharing: SharingService = CoreSharingService(api: connection.api)

    func deleteCompany(id: String) async throws(CoreFailure) {
        let api = api
        _ = try await call { try await api.deleteCompany(id: id, traceId: trace()) }
        forget(ContactsCacheKey.company(id))
    }

    func fetchPortalPeople(companyId: String) async throws(CoreFailure) -> [PortalPerson]? {
        let api = api
        do {
            return try await call { try await api.listPortalPeople(id: companyId, traceId: trace()) }
                .map { PortalPerson(id: $0.userId, name: $0.name, email: $0.email, status: $0.status) }
        } catch .rejected(let status, _) where status == 403 || status == 404 {
            return nil
        }
    }

    func fetchPortalLog(companyId: String) async throws(CoreFailure) -> [PortalLogEntry]? {
        let api = api
        do {
            return try await call { try await api.listPortalAccessLog(id: companyId, traceId: trace()) }
                .map { PortalLogEntry(id: $0.id, action: $0.action, at: ISO8601.parse($0.at)) }
        } catch .rejected(let status, _) where status == 403 || status == 404 {
            return nil
        }
    }

    func fetchPortalSignIn(companyId: String) async -> Bool? {
        try? await PortalAdminClient(api: api).signInRequired(companyId: companyId)?.boolValue
    }

    func portal(_ act: PortalAct, companyId: String) async throws(CoreFailure) -> PortalMessage {
        let portal = PortalAdminClient(api: api)
        let line = try await call { () async throws -> PortalLine in
            switch act {
            case .invite(let name, let email): try await portal.invite(companyId: companyId, name: name, email: email)
            case .remove(let userId, let name): try await portal.remove(companyId: companyId, userId: userId, name: name)
            case .resetTotp(let userId, let name): try await portal.resetTotp(companyId: companyId, userId: userId, name: name)
            case .requireTotp(let on): try await portal.setRequireTotp(companyId: companyId, require: on)
            case .end(let reason): try await portal.end(companyId: companyId, reason: reason)
            case .restore: try await portal.restore(companyId: companyId)
            }
        }
        return PortalMessage(key: line.key, values: line.args)
    }

    // ---- mapping -------------------------------------------------------------------

    static func row(_ c: ListContactsDataItem) -> ContactRow {
        ContactRow(id: c.id, name: c.name, email: c.email, phone: c.phone, company: c.company, companyId: c.companyId, isAutomated: c.isAutomated)
    }

    static func visibility(_ access: ListCompaniesDataItemOrgAccess, orgWide: Bool?) -> ContactVisibility {
        switch access {
        case .viewer, .editor: .organisation
        default: orgWide == true ? .organisation : .private
        }
    }

    static func detail(_ c: ListContactGroupMembersDataItem) -> ContactDetail {
        let followUps: FollowUpBasis = c.lawfulBasis.map { .allowed(basis: $0.wire) } ?? .none
        return ContactDetail(
            id: c.id, name: c.name, email: c.email, phone: c.phone, company: c.company, companyId: c.companyId,
            createdAt: ISO8601.parse(c.createdAt), updatedAt: ISO8601.parse(c.updatedAt),
            isAutomated: false, visibility: c.aclUserIds.isEmpty && c.aclRoleIds.isEmpty ? visibility(c.orgAccess, orgWide: c.orgWide?.boolValue) : .shared,
            followUps: followUps)
    }

    static func address(_ a: ListContactAddressesDataItem) -> ContactAddress {
        let cityLine = [a.postalCode, a.city].compactMap { $0?.isEmpty == false ? $0 : nil }.joined(separator: " ")
        let lines = [a.name, a.company, a.street1, a.street2, cityLine, a.region, a.countryIso2]
            .compactMap { $0 }.filter { !$0.isEmpty }
        let status: AddressStatus =
            a.staleAt != nil ? .stale
            : a.verified ? .verified(at: a.verifiedAt.flatMap(ISO8601.parse), by: a.verifiedByName, source: a.source?.wire)
            : .notVerified
        return ContactAddress(id: a.id, role: a.role.wire, label: a.label, lines: lines, status: status)
    }

    static func activity(_ data: GetCompanyActivityData) -> ActivityPage {
        ActivityPage(
            items: data.items.map {
                ActivityItem(
                    id: $0.id, at: ISO8601.parse($0.at), source: $0.source, title: $0.title, who: $0.who,
                    href: $0.href.map { ActivityHref(app: $0.app, entityType: $0.entityType, entityId: $0.entityId) })
            },
            nextBefore: data.nextBefore,
            unavailable: data.unavailable.map(\.label))
    }

    static func companyRow(_ c: ListCompaniesDataItem) -> CompanyRow {
        CompanyRow(
            id: c.id, name: c.name, domain: c.domain, peopleCount: Int(c.peopleCount), dealTitle: c.openDeal?.title,
            dealStage: c.openDeal?.stage, possibleDuplicate: false, closed: c.closedAt != nil)
    }

    static func company(_ c: ListCompaniesDataItem) -> CompanyDetail {
        CompanyDetail(
            id: c.id, name: c.name, domain: c.domain, description: c.description_, peopleCount: Int(c.peopleCount),
            mainContactId: c.mainContactId,
            visibility: c.aclUserIds.isEmpty && c.aclRoleIds.isEmpty ? visibility(c.orgAccess, orgWide: c.orgWide?.boolValue) : .shared,
            dealTitle: c.openDeal?.title, dealStage: c.openDeal?.stage, closed: c.closedAt != nil, createdAt: c.createdAt,
            portalEnded: c.portalEndedAt != nil)
    }
}
