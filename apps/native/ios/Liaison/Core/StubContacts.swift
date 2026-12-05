// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import Foundation

/// In-memory contacts and companies for UI tests, screenshots and unit tests (Debug only).
/// Shapes follow the contract-validated API answers; `offline` answers "no network" while
/// the last fetched pages still read from `cache` (S17); `failures` scripts one refusal per
/// call name.
@MainActor
final class StubContactsClient: ContactsClient {
    var offline = false
    var failures: [String: CoreFailure] = [:]
    private(set) var calls: [String] = []
    let hub = EventHub<ContactsEvent>()
    /// Page size of the stub (small, so paging to the end is exercised).
    var pageSize = 20
    var portalAdmin = true

    var contacts: [ContactRow] = StubContactsClient.sampleContacts()
    var details: [String: ContactDetail] = [:]
    var addresses: [String: ContactAddresses] = [
        "c-1": ContactAddresses(
            rows: [
                ContactAddress(
                    id: "a-1", role: "delivery", label: nil, lines: ["Amina Cherif", "12 rue des Lilas", "69003 Lyon", "FR"],
                    status: .verified(at: Date(timeIntervalSince1970: 1_793_000_000), by: "Lucas Pereira", source: "email")),
                ContactAddress(id: "a-2", role: "billing", label: "Head office", lines: ["4 quai Perrache", "69002 Lyon"], status: .notVerified),
            ],
            canEdit: true)
    ]
    var groups: [ContactGroup] = [ContactGroup(id: "g-1", name: "Dealers", memberCount: 3)]
    var groupMembers: [String: Set<String>] = ["g-1": ["c-1", "c-2", "c-3"]]
    var trusted: [TrustedSender] = []
    var companies: [CompanyRow] = [
        CompanyRow(id: "co-1", name: "Northwind Audio", domain: "northwind.example", peopleCount: 4, dealTitle: "Spring order", dealStage: "Proposal"),
        CompanyRow(id: "co-2", name: "Northwind", domain: "northwind.example", peopleCount: 1, possibleDuplicate: true),
        CompanyRow(id: "co-3", name: "Bluefield Studios", domain: "bluefield.example", peopleCount: 2),
    ]
    private var cachedPages: [String: ContactsPage] = [:]
    private var cachedCompanyPage: CompaniesPage?
    private var groupCount = 1

    func events() -> AsyncStream<ContactsEvent> { hub.stream() }

    private func gate(_ name: String) throws(CoreFailure) {
        calls.append(name)
        if let failure = failures.removeValue(forKey: name) { throw failure }
        if offline { throw .offline }
    }

    static func sampleContacts() -> [ContactRow] {
        var rows = [
            ContactRow(id: "c-1", name: "Amina Cherif", email: "amina@northwind.example", phone: "+33 4 72 00 00 01", company: "Northwind Audio", companyId: "co-1"),
            ContactRow(id: "c-2", name: "Tobias Braun", email: "tobias@bluefield.example", company: "Bluefield Studios", companyId: "co-3"),
            ContactRow(id: "c-3", name: "Margot Dufour", email: nil, phone: "+33 6 00 00 00 03"),
            ContactRow(id: "c-4", name: nil, email: "noreply@shop.example", isAutomated: true),
        ]
        for i in 5...45 {
            rows.append(ContactRow(id: "c-\(i)", name: "Person \(i)", email: "person\(i)@example.com"))
        }
        return rows
    }

    // ---- contacts ------------------------------------------------------------------

    func fetchContacts(page: Int, query: String?, mode: ContactsMode, groupId: String?) async throws(CoreFailure) -> ContactsPage {
        try gate("fetchContacts")
        var rows = contacts
        if mode == .people { rows = rows.filter { !$0.isAutomated } }
        if let groupId { rows = rows.filter { groupMembers[groupId]?.contains($0.id) == true } }
        if let q = query?.lowercased(), !q.isEmpty {
            rows = rows.filter { ($0.name ?? "").lowercased().contains(q) || ($0.email ?? "").lowercased().contains(q) }
        }
        let start = (page - 1) * pageSize
        let slice = start < rows.count ? Array(rows[start..<min(rows.count, start + pageSize)]) : []
        let result = ContactsPage(rows: slice, page: page, total: rows.count)
        if page == 1, query == nil { cachedPages[ContactsCacheKey.contacts(mode: mode, groupId: groupId)] = result }
        return result
    }

    func cachedContacts(mode: ContactsMode, groupId: String?) -> ContactsPage? {
        cachedPages[ContactsCacheKey.contacts(mode: mode, groupId: groupId)]
    }

    private func makeDetail(_ id: String) -> ContactDetail? {
        if let d = details[id] { return d }
        guard let r = contacts.first(where: { $0.id == id }) else { return nil }
        return ContactDetail(
            id: r.id, name: r.name, email: r.email, phone: r.phone, company: r.company, companyId: r.companyId,
            createdAt: Date(timeIntervalSince1970: 1_790_000_000), updatedAt: Date(timeIntervalSince1970: 1_793_500_000),
            isAutomated: r.isAutomated, visibility: .organisation,
            followUps: r.id == "c-1" ? .allowed(basis: "customer") : .none)
    }

    func fetchContact(id: String) async throws(CoreFailure) -> ContactDetail {
        try gate("fetchContact")
        guard let d = makeDetail(id) else { throw .rejected(status: 404, code: nil) }
        details[id] = d
        return d
    }

    func cachedContact(id: String) -> ContactDetail? { details[id] }

    func updateContact(id: String, name: String?, phone: String?, company: String?) async throws(CoreFailure) -> ContactDetail {
        try gate("updateContact")
        guard var d = makeDetail(id) else { throw .rejected(status: 404, code: nil) }
        if let name { d.name = name }
        if let phone { d.phone = phone }
        if let company { d.company = company }
        details[id] = d
        if let i = contacts.firstIndex(where: { $0.id == id }) { contacts[i] = d.row }
        return d
    }

    func deleteContact(id: String) async throws(CoreFailure) {
        try gate("deleteContact")
        contacts.removeAll { $0.id == id }
        details[id] = nil
    }

    func fetchAddresses(contactId: String) async throws(CoreFailure) -> ContactAddresses {
        try gate("fetchAddresses")
        return addresses[contactId] ?? ContactAddresses(rows: [], canEdit: true)
    }

    private func editAddress(_ contactId: String, _ addressId: String, _ change: (inout ContactAddress) -> Void) {
        guard var list = addresses[contactId], let i = list.rows.firstIndex(where: { $0.id == addressId }) else { return }
        change(&list.rows[i])
        addresses[contactId] = list
    }

    func verifyAddress(contactId: String, addressId: String, source: String, note: String?) async throws(CoreFailure) {
        try gate("verifyAddress")
        editAddress(contactId, addressId) { $0.status = .verified(at: Date(timeIntervalSince1970: 1_793_600_000), by: "Elodie Vasseur", source: source) }
    }

    func markAddressStale(contactId: String, addressId: String, stale: Bool) async throws(CoreFailure) {
        try gate("markAddressStale")
        editAddress(contactId, addressId) { $0.status = stale ? .stale : .notVerified }
    }

    func archiveAddress(contactId: String, addressId: String) async throws(CoreFailure) {
        try gate("archiveAddress")
        addresses[contactId]?.rows.removeAll { $0.id == addressId }
    }

    func fetchContactActivity(id: String, before: String?) async throws(CoreFailure) -> ActivityPage {
        try gate("fetchContactActivity")
        return Self.sampleActivity(before: before)
    }

    static func sampleActivity(before: String?) -> ActivityPage {
        if before != nil {
            return ActivityPage(
                items: [ActivityItem(id: "x-9", at: Date(timeIntervalSince1970: 1_790_000_000), source: "tickets", title: "Ticket closed: cable swap", who: nil)],
                nextBefore: nil, unavailable: [])
        }
        return ActivityPage(
            items: [
                ActivityItem(id: "x-1", at: Date(timeIntervalSince1970: 1_793_700_000), source: "mail", title: "Re: Spring order", who: "Amina Cherif"),
                ActivityItem(
                    id: "x-2", at: Date(timeIntervalSince1970: 1_793_400_000), source: "invoicing", title: "Invoice INV-1042 sent", who: nil,
                    href: ActivityHref(app: "invoicing", entityType: "document", entityId: "d-1")),
            ],
            nextBefore: "x-2", unavailable: [])
    }

    func openContactDiscussion(id: String) async throws(CoreFailure) -> String {
        try gate("openContactDiscussion")
        return "t-contact-\(id)"
    }

    func fetchGroups() async throws(CoreFailure) -> [ContactGroup] {
        try gate("fetchGroups")
        return groups.map { g in ContactGroup(id: g.id, name: g.name, memberCount: groupMembers[g.id]?.count ?? 0) }
    }

    func fetchGroups(ofContact id: String) async throws(CoreFailure) -> [ContactGroup] {
        try gate("fetchGroupsOfContact")
        return groups.filter { groupMembers[$0.id]?.contains(id) == true }
    }

    func createGroup(name: String) async throws(CoreFailure) -> ContactGroup {
        try gate("createGroup")
        groupCount += 1
        let g = ContactGroup(id: "g-\(groupCount)", name: name, memberCount: 0)
        groups.append(g)
        return g
    }

    func addToGroup(groupId: String, contactIds: [String]) async throws(CoreFailure) {
        try gate("addToGroup")
        groupMembers[groupId, default: []].formUnion(contactIds)
    }

    func toggleGroup(groupId: String, contactIds: [String], isMember: Bool) async throws(CoreFailure) {
        try gate("toggleGroup")
        if isMember { groupMembers[groupId, default: []].subtract(contactIds) } else { groupMembers[groupId, default: []].formUnion(contactIds) }
    }

    func mergeContacts(sourceId: String, targetId: String) async throws(CoreFailure) -> ContactDetail {
        try gate("mergeContacts")
        contacts.removeAll { $0.id == sourceId }
        details[sourceId] = nil
        guard let d = makeDetail(targetId) else { throw .rejected(status: 404, code: nil) }
        return d
    }

    func fetchTrustedSenders() async throws(CoreFailure) -> [TrustedSender] {
        try gate("fetchTrustedSenders")
        return trusted
    }

    func trust(kind: String, value: String) async throws(CoreFailure) {
        try gate("trust")
        trusted.append(TrustedSender(id: "ts-\(trusted.count + 1)", kind: kind, value: value))
    }

    func removeTrust(id: String) async throws(CoreFailure) {
        try gate("removeTrust")
        trusted.removeAll { $0.id == id }
    }

    // ---- companies -----------------------------------------------------------------

    func fetchCompanies(page: Int, query: String?) async throws(CoreFailure) -> CompaniesPage {
        try gate("fetchCompanies")
        var rows = companies
        if let q = query?.lowercased(), !q.isEmpty { rows = rows.filter { $0.name.lowercased().contains(q) } }
        let start = (page - 1) * pageSize
        let slice = start < rows.count ? Array(rows[start..<min(rows.count, start + pageSize)]) : []
        let result = CompaniesPage(rows: slice, page: page, total: rows.count)
        if page == 1, query == nil { cachedCompanyPage = result }
        return result
    }

    func cachedCompanies() -> CompaniesPage? { cachedCompanyPage }

    private var companyDetails: [String: CompanyDetail] = [:]

    func fetchCompany(id: String) async throws(CoreFailure) -> CompanyDetail {
        try gate("fetchCompany")
        guard let r = companies.first(where: { $0.id == id }) else { throw .rejected(status: 404, code: nil) }
        let d = CompanyDetail(
            id: r.id, name: r.name, domain: r.domain, description: nil, peopleCount: r.peopleCount, mainContactId: "c-1",
            visibility: .organisation, dealTitle: r.dealTitle, dealStage: r.dealStage, closed: r.closed)
        companyDetails[id] = d
        return d
    }

    func cachedCompany(id: String) -> CompanyDetail? { companyDetails[id] }

    func fetchCompanyActivity(id: String, before: String?) async throws(CoreFailure) -> ActivityPage {
        try gate("fetchCompanyActivity")
        return Self.sampleActivity(before: before)
    }

    func openCompanyDiscussion(id: String) async throws(CoreFailure) -> String {
        try gate("openCompanyDiscussion")
        return "t-company-\(id)"
    }

    func linkPeople(companyId: String, contactIds: [String]) async throws(CoreFailure) {
        try gate("linkPeople")
        guard let name = companies.first(where: { $0.id == companyId })?.name else { return }
        for id in contactIds {
            if let i = contacts.firstIndex(where: { $0.id == id }) {
                contacts[i].company = name
                contacts[i].companyId = companyId
            }
        }
        if let i = companies.firstIndex(where: { $0.id == companyId }) { companies[i].peopleCount += contactIds.count }
    }

    func unlinkPeople(companyId: String, contactIds: [String]) async throws(CoreFailure) {
        try gate("unlinkPeople")
    }

    /// Pairs kept apart and merges, for the tests.
    private(set) var keptApart: [String] = []
    private(set) var merges: [(String, String)] = []

    func companyDuplicates(of id: String) async throws(CoreFailure) -> [SimilarCompany] {
        try gate("companyDuplicates")
        guard id == "co-1", !keptApart.contains("co-2"), companies.contains(where: { $0.id == "co-2" }) else { return [] }
        return [SimilarCompany(id: "co-2", name: "Northwind", reason: "same_name_and_domain")]
    }

    func keepCompaniesApart(_ id: String, _ otherId: String, undo: Bool) async throws(CoreFailure) -> Bool {
        try gate("keepCompaniesApart")
        if undo { keptApart.removeAll { $0 == otherId } } else { keptApart.append(otherId) }
        return true
    }

    func mergeCompany(_ sourceId: String, into targetId: String) async throws(CoreFailure) -> Bool {
        try gate("mergeCompany")
        merges.append((sourceId, targetId))
        companies.removeAll { $0.id == sourceId }
        return true
    }

    func mergeCandidates(for id: String, query: String) async throws(CoreFailure) -> [CompanyRow] {
        try gate("mergeCandidates")
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !q.isEmpty else { return [] }
        return companies.filter { $0.id != id && $0.name.lowercased().contains(q) }
    }

    let sharing: SharingService = StubSharingService(canManage: true)

    func deleteCompany(id: String) async throws(CoreFailure) {
        try gate("deleteCompany")
        companies.removeAll { $0.id == id }
    }

    func fetchPortalPeople(companyId: String) async throws(CoreFailure) -> [PortalPerson]? {
        try gate("fetchPortalPeople")
        guard portalAdmin else { return nil }
        return [PortalPerson(id: "pu-1", name: "Amina Cherif", email: "amina@northwind.example", status: "active")]
    }

    func fetchPortalLog(companyId: String) async throws(CoreFailure) -> [PortalLogEntry]? {
        try gate("fetchPortalLog")
        guard portalAdmin else { return nil }
        return [PortalLogEntry(id: "l-1", action: "sign_in", at: Date(timeIntervalSince1970: 1_793_650_000))]
    }

    var portalSignIn = false

    func fetchPortalSignIn(companyId: String) async -> Bool? { portalSignIn }

    func portal(_ act: PortalAct, companyId: String) async throws(CoreFailure) -> PortalMessage {
        try gate("portal")
        switch act {
        case .invite(let name, let email): return PortalMessage(key: "portal.staff.invited", values: [name, email])
        case .remove(_, let name): return PortalMessage(key: "portal.staff.removed", values: [name])
        case .resetTotp(_, let name): return PortalMessage(key: "portal.staff.totpReset", values: [name])
        case .requireTotp(let on):
            portalSignIn = on
            return PortalMessage(key: on ? "portal.staff.totpRequired" : "portal.staff.totpOptional", values: [])
        case .end: return PortalMessage(key: "portal.staff.ended", values: ["1", "0", "0"])
        case .restore: return PortalMessage(key: "portal.staff.restored", values: ["1"])
        }
    }
}
#endif

#if DEBUG
/// A Read and sign request for UI tests and unit tests: code `123456`, any name.
@MainActor
final class StubSigningClient: SigningClient {
    var offline = false
    var failures: [String: CoreFailure] = [:]
    private(set) var calls: [String] = []
    /// What `open` answers (a closed frame to test the refusals).
    var frame: SignFrame = .open(
        SignRequest(
            title: "Service agreement 2027", ref: "SA-2027-014", org: "Resonant Audio Labs", senderName: "Elodie Vasseur",
            kind: "sign", phrase: "I agree", validUntil: Date(timeIntervalSince1970: 1_796_000_000),
            maskedEmail: "e•••@resonantaudiolabs.example",
            summary: [SignRequest.SummaryLine(label: "Term", value: "12 months")]))
    var text = (1...12).map { "Clause \($0). The parties agree to the terms set out in this clause." }.joined(separator: "\n\n")
    private(set) var decided = 0

    private func gate(_ name: String) throws(CoreFailure) {
        calls.append(name)
        if let failure = failures.removeValue(forKey: name) { throw failure }
        if offline { throw .offline }
    }

    func myLink(actionId: String) async throws(CoreFailure) -> String {
        try gate("myLink")
        return "stub-token-\(actionId)"
    }

    func open(token: String) async throws(CoreFailure) -> SignFrame {
        try gate("open")
        return frame
    }

    func documentText(token: String) async throws(CoreFailure) -> String {
        try gate("documentText")
        return text
    }

    func markReachedEnd(token: String) async throws(CoreFailure) { try gate("markReachedEnd") }

    func sendCode(token: String) async throws(CoreFailure) -> String {
        try gate("sendCode")
        return "e•••@resonantaudiolabs.example"
    }

    func verify(token: String, code: String, name: String, capacity: String?) async throws(CoreFailure) -> String? {
        try gate("verify")
        guard code == "123456" else { throw .rejected(status: 401, code: "wrong_code") }
        return "proof-1"
    }

    func decide(token: String, proof: String?, decision: String, typedName: String?, typedPhrase: String?) async throws(CoreFailure) -> SignOutcome {
        try gate("decide")
        decided += 1
        let state = decision == "decline" ? "declined" : "signed"
        if state == "signed" { frame = .signed(org: "Resonant Audio Labs", copyTo: "e•••@resonantaudiolabs.example") }
        return SignOutcome(state: state, copyTo: "e•••@resonantaudiolabs.example")
    }
}
#endif
