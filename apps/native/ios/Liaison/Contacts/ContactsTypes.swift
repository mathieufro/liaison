// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// Contacts, companies and Read and sign as the app's screens see them (P4 T4.5). Swift
/// values only: the live client maps the core's contract types into these, the stub and
/// the tests build them directly. Codable so a screen's last answer is kept in the core's
/// offline cache (S17) and shown again offline.

/// The people list's filter (web `mode`).
enum ContactsMode: String, Codable, Sendable, CaseIterable {
    /// People only (notification senders hidden).
    case people
    /// Every sender, automated ones included.
    case all
}

/// One row of the people list.
struct ContactRow: Identifiable, Equatable, Sendable, Codable {
    let id: String
    var name: String?
    var email: String?
    var phone: String?
    var company: String?
    var companyId: String?
    /// Detected as a notification or no-reply sender.
    var isAutomated = false
}

/// One page of the people list.
struct ContactsPage: Equatable, Sendable, Codable {
    var rows: [ContactRow]
    var page: Int
    var total: Int
}

struct ContactGroup: Identifiable, Equatable, Sendable, Codable {
    let id: String
    var name: String
    var memberCount: Int
}

/// The contact's visibility (`orgAccess` + ownership).
enum ContactVisibility: String, Codable, Sendable {
    case organisation, `private`, shared
}

/// Who may send this person commercial follow-ups.
enum FollowUpBasis: Equatable, Sendable, Codable {
    case allowed(basis: String)
    case none
    case optedOut
    case unknown
}

struct ContactDetail: Identifiable, Equatable, Sendable, Codable {
    let id: String
    var name: String?
    var email: String?
    var phone: String?
    var company: String?
    var companyId: String?
    var createdAt: Date?
    var updatedAt: Date?
    var isAutomated = false
    var visibility: ContactVisibility = .organisation
    var followUps: FollowUpBasis = .unknown
}

enum AddressStatus: Equatable, Sendable, Codable {
    case verified(at: Date?, by: String?, source: String?)
    case notVerified
    case stale
}

struct ContactAddress: Identifiable, Equatable, Sendable, Codable {
    let id: String
    /// `billing` / `delivery` / `other`.
    var role: String
    var label: String?
    /// The address as lines, most specific first (name, company, street, city line, country).
    var lines: [String]
    var status: AddressStatus
}

/// The contact's addresses and whether this user may change them.
struct ContactAddresses: Equatable, Sendable, Codable {
    var rows: [ContactAddress]
    var canEdit: Bool
}

/// One line of an activity timeline (contact or company).
struct ActivityItem: Identifiable, Equatable, Sendable, Codable {
    let id: String
    let at: Date?
    let source: String
    let title: String
    let who: String?
    /// The entity the line opens, routed as a detail link.
    var href: ActivityHref?
}

struct ActivityHref: Equatable, Sendable, Codable {
    let app: String
    let entityType: String
    let entityId: String
}

struct ActivityPage: Equatable, Sendable, Codable {
    var items: [ActivityItem]
    var nextBefore: String?
    /// Sources that did not answer (their activity is missing).
    var unavailable: [String]
}

/// A trusted-sender mark that covers this contact's address.
struct TrustedSender: Identifiable, Equatable, Sendable, Codable {
    let id: String
    /// `address` / `domain`.
    let kind: String
    let value: String
}

/// One row of the companies list.
struct CompanyRow: Identifiable, Equatable, Sendable, Codable {
    let id: String
    var name: String
    var domain: String?
    var peopleCount: Int
    var dealTitle: String?
    var dealStage: String?
    var possibleDuplicate = false
    var closed = false
}

struct CompaniesPage: Equatable, Sendable, Codable {
    var rows: [CompanyRow]
    var page: Int
    var total: Int
}

struct CompanyDetail: Identifiable, Equatable, Sendable, Codable {
    let id: String
    var name: String
    var domain: String?
    var description: String?
    var peopleCount: Int
    var mainContactId: String?
    var visibility: ContactVisibility
    var dealTitle: String?
    var dealStage: String?
    var closed = false
    /// ISO-8601; a duplicate merge keeps the older company when nothing else decides.
    var createdAt: String?
    /// The company's portal access was ended (Give access again brings it back).
    var portalEnded = false
}

/// One Client portal act (web CompanyPortalSection), done through the core's PortalAdminClient.
enum PortalAct: Equatable, Sendable {
    case invite(name: String, email: String)
    case remove(userId: String, name: String)
    case resetTotp(userId: String, name: String)
    case requireTotp(Bool)
    case end(reason: String)
    case restore
}

/// What a portal act did, as the web says it: a `portal.staff.*` key and its values in order.
struct PortalMessage: Equatable, Sendable {
    let key: String
    let values: [String]

    var text: String {
        String(format: String(localized: String.LocalizationValue(stringLiteral: key)), arguments: values)
    }
}

/// A company the duplicate finder pairs with this one (`companies_find_duplicates`).
struct SimilarCompany: Identifiable, Equatable, Sendable, Codable {
    let id: String
    let name: String
    /// The finder's signal: `same_domain` / `same_name` / `same_name_and_domain`.
    let reason: String
}

/// A person with access to the company's client portal.
struct PortalPerson: Identifiable, Equatable, Sendable, Codable {
    let id: String
    let name: String
    let email: String
    /// `active` / `invited` / `ended` ...
    let status: String
}

struct PortalLogEntry: Identifiable, Equatable, Sendable, Codable {
    let id: String
    let action: String
    let at: Date?
}

/// A Read and sign request as the link opens it (Read and sign, `tab:kernel:client_action`).
struct SignRequest: Equatable, Sendable {
    let title: String
    let ref: String
    let org: String
    let senderName: String
    /// `sign` / `accept` / `approve` (a call link, `join`, is not offered here).
    let kind: String
    /// The words the signer types, when the request asks for them.
    let phrase: String?
    let validUntil: Date?
    let maskedEmail: String
    let summary: [SummaryLine]

    struct SummaryLine: Equatable, Sendable, Hashable {
        let label: String
        let value: String
    }
}

/// What the link answers: the request, or one of its closed frames.
enum SignFrame: Equatable, Sendable {
    case open(SignRequest)
    case signed(org: String, copyTo: String)
    /// `expired` / `used` / `revoked` / `declined` / `attempts` / `replaced` / `ended`.
    case closed(state: String, org: String)
}

/// What the decision answered.
struct SignOutcome: Equatable, Sendable {
    /// `signed` / `accepted` / `approved` / `declined`.
    let state: String
    let copyTo: String
}

/// The Read and sign calls: the member's own link (kept in memory only), then the steps.
@MainActor
protocol SigningClient: AnyObject {
    func myLink(actionId: String) async throws(CoreFailure) -> String
    func open(token: String) async throws(CoreFailure) -> SignFrame
    /// The document as text (what is signed is the pages; this is the readable copy).
    func documentText(token: String) async throws(CoreFailure) -> String
    func markReachedEnd(token: String) async throws(CoreFailure)
    /// Answers the masked address the code went to.
    func sendCode(token: String) async throws(CoreFailure) -> String
    func verify(token: String, code: String, name: String, capacity: String?) async throws(CoreFailure) -> String?
    func decide(token: String, proof: String?, decision: String, typedName: String?, typedPhrase: String?) async throws(CoreFailure) -> SignOutcome
}

/// What changed on the server (realtime `kernel/contact`, `kernel/company`).
enum ContactsEvent: Equatable, Sendable {
    case contactChanged(id: String, deleted: Bool)
    case companyChanged(id: String, deleted: Bool)
    case resync
}

/// The contacts, companies and Read and sign calls of one server.
@MainActor
protocol ContactsClient: AnyObject {
    func events() -> AsyncStream<ContactsEvent>

    func fetchContacts(page: Int, query: String?, mode: ContactsMode, groupId: String?) async throws(CoreFailure) -> ContactsPage
    /// The first page last fetched without a search (offline).
    func cachedContacts(mode: ContactsMode, groupId: String?) -> ContactsPage?
    func fetchContact(id: String) async throws(CoreFailure) -> ContactDetail
    func cachedContact(id: String) -> ContactDetail?
    func updateContact(id: String, name: String?, phone: String?, company: String?) async throws(CoreFailure) -> ContactDetail
    func deleteContact(id: String) async throws(CoreFailure)
    func fetchAddresses(contactId: String) async throws(CoreFailure) -> ContactAddresses
    /// `source`: purchase_order / email / phone_call / other.
    func verifyAddress(contactId: String, addressId: String, source: String, note: String?) async throws(CoreFailure)
    func markAddressStale(contactId: String, addressId: String, stale: Bool) async throws(CoreFailure)
    func archiveAddress(contactId: String, addressId: String) async throws(CoreFailure)
    func fetchContactActivity(id: String, before: String?) async throws(CoreFailure) -> ActivityPage
    /// The contact's discussion thread id (created on first open).
    func openContactDiscussion(id: String) async throws(CoreFailure) -> String
    func fetchGroups() async throws(CoreFailure) -> [ContactGroup]
    func fetchGroups(ofContact id: String) async throws(CoreFailure) -> [ContactGroup]
    func createGroup(name: String) async throws(CoreFailure) -> ContactGroup
    func addToGroup(groupId: String, contactIds: [String]) async throws(CoreFailure)
    /// Web AddToGroupMenu on a contact's page: leaves [groupId] when [isMember], else joins it.
    func toggleGroup(groupId: String, contactIds: [String], isMember: Bool) async throws(CoreFailure)
    /// `target` absorbs `source`; answers the surviving contact.
    func mergeContacts(sourceId: String, targetId: String) async throws(CoreFailure) -> ContactDetail
    func fetchTrustedSenders() async throws(CoreFailure) -> [TrustedSender]
    func trust(kind: String, value: String) async throws(CoreFailure)
    func removeTrust(id: String) async throws(CoreFailure)

    func fetchCompanies(page: Int, query: String?) async throws(CoreFailure) -> CompaniesPage
    func cachedCompanies() -> CompaniesPage?
    func fetchCompany(id: String) async throws(CoreFailure) -> CompanyDetail
    func cachedCompany(id: String) -> CompanyDetail?
    func fetchCompanyActivity(id: String, before: String?) async throws(CoreFailure) -> ActivityPage
    func openCompanyDiscussion(id: String) async throws(CoreFailure) -> String
    func linkPeople(companyId: String, contactIds: [String]) async throws(CoreFailure)
    func unlinkPeople(companyId: String, contactIds: [String]) async throws(CoreFailure)
    /// The companies the duplicate finder pairs with [id] (web company page's duplicate panel).
    func companyDuplicates(of id: String) async throws(CoreFailure) -> [SimilarCompany]
    /// "Keep them separate" (or its Undo); false: parked for an approval, nothing changed yet.
    func keepCompaniesApart(_ id: String, _ otherId: String, undo: Bool) async throws(CoreFailure) -> Bool
    /// Merges [sourceId] into [targetId] (the source is deleted); false: parked for an approval.
    func mergeCompany(_ sourceId: String, into targetId: String) async throws(CoreFailure) -> Bool
    /// "Merge with…": the companies matching [query], [id] left out.
    func mergeCandidates(for id: String, query: String) async throws(CoreFailure) -> [CompanyRow]
    /// Who a contact or company is shared with (the shared share sheet).
    var sharing: SharingService { get }
    func deleteCompany(id: String) async throws(CoreFailure)
    /// Nil: the user may not administer the portal (no `kernel:portal:admin`).
    func fetchPortalPeople(companyId: String) async throws(CoreFailure) -> [PortalPerson]?
    /// Nil: the user may not read the access log (no `kernel:portal:logs`).
    func fetchPortalLog(companyId: String) async throws(CoreFailure) -> [PortalLogEntry]?
    /// The company's sign-in rule: a second step required, optional, or nil (not read).
    func fetchPortalSignIn(companyId: String) async -> Bool?
    func portal(_ act: PortalAct, companyId: String) async throws(CoreFailure) -> PortalMessage
}

/// The id a screen's cache entry is stored under (one per screen and parameters).
enum ContactsCacheKey {
    static func contacts(mode: ContactsMode, groupId: String?) -> String { "contacts:list:\(mode.rawValue):\(groupId ?? "")" }
    static func contact(_ id: String) -> String { "contacts:contact:\(id)" }
    static let companies = "contacts:companies"
    static func company(_ id: String) -> String { "contacts:company:\(id)" }
}

extension ContactRow {
    /// What the row is called: the name, else the email, else the localized "Unnamed contact".
    var displayName: String {
        if let name, !name.trimmingCharacters(in: .whitespaces).isEmpty { return name }
        if let email, !email.isEmpty { return email }
        return String(localized: "contacts.unnamedContact")
    }

    /// `mailto:` only from the contact's own email.
    var mailURL: URL? {
        guard let email, email.contains("@"), !email.contains(where: { $0.isWhitespace }) else { return nil }
        return URL(string: "mailto:\(email)")
    }

    /// `tel:` only from the contact's own phone, digits and `+` kept.
    var phoneURL: URL? {
        guard let phone else { return nil }
        let digits = phone.filter { $0.isNumber || $0 == "+" }
        guard digits.count >= 3 else { return nil }
        return URL(string: "tel:\(digits)")
    }
}

extension ContactDetail {
    var row: ContactRow {
        ContactRow(id: id, name: name, email: email, phone: phone, company: company, companyId: companyId, isAutomated: isAutomated)
    }
}
