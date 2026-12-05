// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation

/// One contact (charter `app-tab:contacts:contact-detail`): identity, addresses, follow-ups,
/// groups, trusted sender, activity, and the actions. Writes are refused offline with a
/// message (S17); one write at a time; realtime events for this contact reload it.
@Observable
@MainActor
final class ContactDetailModel {
    let client: ContactsClient
    let id: String
    private(set) var contact: ContactDetail?
    private(set) var fromCache = false
    private(set) var notFound = false
    private(set) var failure: CoreFailure?
    private(set) var addresses: ContactAddresses?
    private(set) var addressesFailed = false
    private(set) var groups: [ContactGroup] = []
    private(set) var allGroups: [ContactGroup] = []
    private(set) var trusted: [TrustedSender] = []
    private(set) var activity: [ActivityItem] = []
    private(set) var activityNext: String?
    private(set) var activityUnavailable: [String] = []
    private(set) var activityFailed = false
    private(set) var busy = false
    var toast: ToastMessage?
    /// Set once the contact is deleted or merged away: the screen pops.
    private(set) var gone = false
    private var eventsTask: Task<Void, Never>?

    init(client: ContactsClient, id: String) {
        self.client = client
        self.id = id
    }

    func start() async {
        if eventsTask == nil {
            let stream = client.events()
            eventsTask = Task { [weak self] in
                for await event in stream { await self?.handle(event) }
            }
        }
        if contact == nil, let cached = client.cachedContact(id: id) {
            contact = cached
            fromCache = true
        }
        await load()
    }

    func stop() {
        eventsTask?.cancel()
        eventsTask = nil
    }

    func load() async {
        do {
            contact = try await client.fetchContact(id: id)
            fromCache = false
            failure = nil
            notFound = false
        } catch .rejected(let status, _) where status == 404 || status == 403 {
            contact = nil
            notFound = true
            return
        } catch {
            failure = error
            if contact == nil { return }
        }
        guard !fromCache else { return }
        let a = try? await client.fetchAddresses(contactId: id)
        addresses = a
        addressesFailed = a == nil
        groups = (try? await client.fetchGroups(ofContact: id)) ?? groups
        allGroups = (try? await client.fetchGroups()) ?? allGroups
        trusted = (try? await client.fetchTrustedSenders()) ?? trusted
        await loadActivity()
    }

    func loadActivity() async {
        do {
            let page = try await client.fetchContactActivity(id: id, before: nil)
            activity = page.items
            activityNext = page.nextBefore
            activityUnavailable = page.unavailable
            activityFailed = false
        } catch {
            activityFailed = true
        }
    }

    func loadOlderActivity() async {
        guard let before = activityNext else { return }
        guard let page = try? await client.fetchContactActivity(id: id, before: before) else { return }
        let known = Set(activity.map(\.id))
        activity += page.items.filter { !known.contains($0.id) }
        activityNext = page.nextBefore
    }

    private func handle(_ event: ContactsEvent) async {
        switch event {
        case .contactChanged(let changed, let deleted) where changed == id:
            if deleted {
                contact = nil
                notFound = true
            } else {
                await load()
            }
        case .resync:
            await load()
        default:
            return
        }
    }

    // ---- writes (one at a time, refused offline) --------------------------------------

    /// Runs one write; answers whether it went through. A failure shows `failedKey`, or the
    /// offline refusal when there is no network.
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

    func save(name: String?, phone: String?, company: String?) async -> Bool {
        await write("native.contacts.saveFailed") { () throws(CoreFailure) in
            contact = try await client.updateContact(id: id, name: name, phone: phone, company: company)
        }
    }

    func verify(_ address: ContactAddress, source: String, note: String?) async -> Bool {
        let ok = await write("contacts.addresses.verifyFailed") { () throws(CoreFailure) in
            try await client.verifyAddress(contactId: id, addressId: address.id, source: source, note: note)
        }
        if ok { await reloadAddresses() }
        return ok
    }

    func setStale(_ address: ContactAddress, stale: Bool) async {
        if await write("contacts.addresses.saveFailed", { () throws(CoreFailure) in
            try await client.markAddressStale(contactId: id, addressId: address.id, stale: stale)
        }) { await reloadAddresses() }
    }

    func archive(_ address: ContactAddress) async {
        if await write("contacts.addresses.saveFailed", { () throws(CoreFailure) in
            try await client.archiveAddress(contactId: id, addressId: address.id)
        }) { await reloadAddresses() }
    }

    private func reloadAddresses() async {
        if let fresh = try? await client.fetchAddresses(contactId: id) { addresses = fresh }
    }

    /// Whether the contact is in [group] (its row shows ticked in Add to group).
    func isMember(_ group: ContactGroup) -> Bool { groups.contains { $0.id == group.id } }

    /// Web AddToGroupMenu: a group the contact is in is left, any other joined.
    func toggleGroup(_ group: ContactGroup) async {
        let member = isMember(group)
        if await write("contacts.groups.addFailed", { () throws(CoreFailure) in
            try await client.toggleGroup(groupId: group.id, contactIds: [id], isMember: member)
        }) {
            if !member { toast = ToastMessage(text: String(format: String(localized: "contacts.groups.addedTo"), group.name)) }
            groups = (try? await client.fetchGroups(ofContact: id)) ?? groups
        }
    }

    /// The domain of the contact's email (`acme.example`), when it has one.
    var emailDomain: String? {
        guard let email = contact?.email, let at = email.lastIndex(of: "@") else { return nil }
        let domain = email[email.index(after: at)...]
        return domain.isEmpty ? nil : String(domain).lowercased()
    }

    /// The trusted-sender mark that covers this contact (its address, else its domain).
    var trust: TrustedSender? {
        guard let email = contact?.email?.lowercased() else { return nil }
        return trusted.first { $0.kind == "address" && $0.value.lowercased() == email }
            ?? trusted.first { $0.kind == "domain" && $0.value.lowercased() == emailDomain }
    }

    func trust(kind: String) async {
        let value = kind == "domain" ? emailDomain : contact?.email
        guard let value else { return }
        if await write("contacts.trusted.saveFailed", { () throws(CoreFailure) in
            try await client.trust(kind: kind, value: value)
        }) { trusted = (try? await client.fetchTrustedSenders()) ?? trusted }
    }

    func removeTrust() async {
        guard let mark = trust else { return }
        if await write("contacts.trusted.saveFailed", { () throws(CoreFailure) in
            try await client.removeTrust(id: mark.id)
        }) { trusted.removeAll { $0.id == mark.id } }
    }

    func delete() async {
        if await write("native.contacts.deleteFailed", { () throws(CoreFailure) in
            try await client.deleteContact(id: id)
        }) {
            toast = ToastMessage(text: String(localized: "contacts.contactDeleted"))
            gone = true
        }
    }

    func openDiscussion() async -> String? {
        do {
            return try await client.openContactDiscussion(id: id)
        } catch {
            toast = ToastMessage(
                text: error == .offline ? String(localized: "native.contacts.offlineWrite") : String(localized: "contacts.discussionUnavailable"),
                systemImage: "exclamationmark.triangle")
            return nil
        }
    }
}
