// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// P4 T4.5: the contacts list and detail, companies, Read and sign and the detail dispatcher.
@MainActor
final class ContactsListModelTests: XCTestCase {
    func testPagingFollowsTheTotalToTheEnd() async {
        let client = StubContactsClient()
        let model = ContactsListModel(client: client)
        await model.start()
        XCTAssertEqual(model.rows.count, 20)
        XCTAssertEqual(model.total, 44, "people mode hides the automated sender")
        while model.hasMore { await model.loadMore() }
        XCTAssertEqual(model.rows.count, 44)
        XCTAssertEqual(Set(model.rows.map(\.id)).count, 44, "no row twice")
        model.stop()
    }

    func testAllSendersIncludesAutomatedOnes() async {
        let model = ContactsListModel(client: StubContactsClient())
        await model.start()
        await model.setMode(.all)
        XCTAssertEqual(model.total, 45)
        model.stop()
    }

    func testOfflineShowsTheCachedFirstPage() async {
        let client = StubContactsClient()
        let first = ContactsListModel(client: client)
        await first.start()
        first.stop()
        client.offline = true
        let model = ContactsListModel(client: client)
        await model.start()
        XCTAssertEqual(model.rows.count, 20, "cached rows show offline")
        XCTAssertTrue(model.fromCache)
        XCTAssertEqual(model.failure, .offline)
        model.stop()
    }

    func testALoadFailureIsNeverTheEmptyState() async {
        let client = StubContactsClient()
        client.failures["fetchContacts"] = .server
        let model = ContactsListModel(client: client)
        await model.start()
        XCTAssertTrue(model.rows.isEmpty)
        XCTAssertEqual(model.failure, .server, "the screen shows the error with Retry, not \"No contacts yet\"")
        model.stop()
    }

    func testARealtimeDeleteRemovesTheRowInPlace() async {
        let model = ContactsListModel(client: StubContactsClient())
        await model.start()
        let before = model.rows.map(\.id)
        model.handle(.contactChanged(id: "c-2", deleted: true))
        XCTAssertEqual(model.rows.map(\.id), before.filter { $0 != "c-2" })
        XCTAssertEqual(model.total, 43)
        model.stop()
    }

    func testAnUpdateReloadsEveryShownPageKeepingIds() async {
        let client = StubContactsClient()
        let model = ContactsListModel(client: client)
        model.reloadDebounce = .milliseconds(1)
        await model.start()
        await model.loadMore()
        client.contacts[0].name = "Amina Cherif-Roux"
        await model.refreshLoaded()
        XCTAssertEqual(model.rows.count, 40, "both pages stay")
        XCTAssertEqual(model.rows.first?.name, "Amina Cherif-Roux")
        model.stop()
    }

    func testAddingTheSelectionToAGroupOfflineIsRefused() async {
        let client = StubContactsClient()
        let model = ContactsListModel(client: client)
        await model.start()
        model.selecting = true
        model.toggle("c-5")
        client.offline = true
        await model.addSelection(to: ContactGroup(id: "g-1", name: "Dealers", memberCount: 3))
        XCTAssertEqual(model.selection, ["c-5"], "nothing cleared: nothing was sent")
        XCTAssertNotNil(model.toast)
        XCTAssertFalse(client.groupMembers["g-1"]!.contains("c-5"))
        model.stop()
    }

    func testEmailAndCallComeOnlyFromTheContactsOwnFields() {
        let rows = StubContactsClient.sampleContacts()
        XCTAssertEqual(rows[0].mailURL?.absoluteString, "mailto:amina@northwind.example")
        XCTAssertEqual(rows[0].phoneURL?.absoluteString, "tel:+33472000001")
        XCTAssertNil(rows[2].mailURL, "no email: no Email action")
        XCTAssertNil(rows[1].phoneURL, "no phone: no Call action")
        XCTAssertNil(ContactRow(id: "x", email: "a b@c").mailURL)
    }

    func testRowsFallIntoAToZSectionsWithHashLast() {
        let rows = [
            ContactRow(id: "1", name: "tobias Braun"),
            ContactRow(id: "2", name: "Émile Roux"),
            ContactRow(id: "3", name: "Amina Cherif"),
            ContactRow(id: "4", name: "42 Studio"),
            ContactRow(id: "5", name: "Eva Lind"),
            ContactRow(id: "6", name: "Adam Weiss"),
        ]
        let sections = ContactsIndex.sections(rows) { $0.displayName }
        XCTAssertEqual(sections.map(\.key), ["A", "E", "T", "#"], "accents fold onto their letter, no letter is #, last")
        XCTAssertEqual(sections[0].rows.map(\.id), ["6", "3"], "sorted by name inside a letter")
        XCTAssertEqual(Set(sections[1].rows.map(\.id)), ["2", "5"])
        XCTAssertEqual(sections.flatMap(\.rows).count, rows.count, "every row once")
    }

    func testTheCompanyIsTheOnlySecondaryLineAndNeverRepeatsTheName() {
        XCTAssertEqual(ContactRow(id: "1", name: "Amina Cherif", email: "a@n.example", company: "Northwind Audio").companyLine, "Northwind Audio")
        XCTAssertNil(ContactRow(id: "2", name: "Northwind Audio", company: "northwind audio").companyLine, "a company row says its name once")
        XCTAssertNil(ContactRow(id: "3", name: "Margot Dufour", email: "m@d.example").companyLine, "no company: no line, never the email")
        XCTAssertNil(ContactRow(id: "4", name: "Eva", company: "  ").companyLine)
    }

    func testTheCountLineShowsOnlyForASearchOrAFilter() async {
        let model = ContactsListModel(client: StubContactsClient())
        await model.start()
        XCTAssertFalse(model.narrowed, "the plain people list has no N of N line")
        model.query = "amina"
        XCTAssertTrue(model.narrowed)
        model.query = ""
        await model.setMode(.all)
        XCTAssertTrue(model.narrowed, "All senders is a filter")
        await model.setMode(.people)
        await model.setGroup(ContactGroup(id: "g-1", name: "Dealers", memberCount: 3))
        XCTAssertTrue(model.narrowed)
        model.stop()
    }
}

@MainActor
final class ContactDetailModelTests: XCTestCase {
    func testLoadsTheContactAndItsParts() async {
        let model = ContactDetailModel(client: StubContactsClient(), id: "c-1")
        await model.start()
        XCTAssertEqual(model.contact?.name, "Amina Cherif")
        XCTAssertEqual(model.addresses?.rows.count, 2)
        XCTAssertEqual(model.groups.map(\.name), ["Dealers"])
        XCTAssertEqual(model.activity.count, 2)
        await model.loadOlderActivity()
        XCTAssertEqual(model.activity.count, 3)
        XCTAssertNil(model.activityNext, "Show older stops at the end")
        model.stop()
    }

    func testAGoneContactReadsNotFound() async {
        let model = ContactDetailModel(client: StubContactsClient(), id: "nope")
        await model.start()
        XCTAssertTrue(model.notFound)
        model.stop()
    }

    func testOfflineReadsTheCacheAndRefusesWrites() async {
        let client = StubContactsClient()
        let online = ContactDetailModel(client: client, id: "c-1")
        await online.start()
        online.stop()
        client.offline = true
        let model = ContactDetailModel(client: client, id: "c-1")
        await model.start()
        XCTAssertEqual(model.contact?.name, "Amina Cherif", "cached contact shows offline")
        let saved = await model.save(name: "Changed", phone: nil, company: nil)
        XCTAssertFalse(saved)
        XCTAssertEqual(model.toast?.text, String(localized: "native.contacts.offlineWrite"))
        XCTAssertEqual(client.details["c-1"]?.name, "Amina Cherif")
        model.stop()
    }

    func testVerifyStaleAndArchiveAnAddress() async {
        let client = StubContactsClient()
        let model = ContactDetailModel(client: client, id: "c-1")
        await model.start()
        let address = model.addresses!.rows[1]
        _ = await model.verify(address, source: "phone_call", note: nil)
        if case .verified(_, let by, let source) = model.addresses!.rows[1].status {
            XCTAssertEqual(by, "Elodie Vasseur")
            XCTAssertEqual(source, "phone_call")
        } else {
            XCTFail("not verified")
        }
        await model.setStale(model.addresses!.rows[1], stale: true)
        XCTAssertEqual(model.addresses!.rows[1].status, .stale)
        await model.archive(model.addresses!.rows[1])
        XCTAssertEqual(model.addresses!.rows.count, 1)
        model.stop()
    }

    func testTrustTheSenderAndItsDomain() async {
        let client = StubContactsClient()
        let model = ContactDetailModel(client: client, id: "c-1")
        await model.start()
        XCTAssertEqual(model.emailDomain, "northwind.example")
        XCTAssertNil(model.trust)
        await model.trust(kind: "domain")
        XCTAssertEqual(model.trust?.kind, "domain")
        await model.removeTrust()
        XCTAssertNil(model.trust)
        model.stop()
    }

    func testDeleteEndsOnGoneAndARealtimeDeleteReadsNotFound() async {
        let client = StubContactsClient()
        let model = ContactDetailModel(client: client, id: "c-2")
        await model.start()
        await model.delete()
        XCTAssertTrue(model.gone)
        let other = ContactDetailModel(client: client, id: "c-3")
        await other.start()
        client.hub.send(.contactChanged(id: "c-3", deleted: true))
        for _ in 0..<50 where !other.notFound { await Task.yield() }
        XCTAssertTrue(other.notFound)
        model.stop()
        other.stop()
    }

    func testTheDiscussionOpensItsThread() async {
        let model = ContactDetailModel(client: StubContactsClient(), id: "c-1")
        let thread = await model.openDiscussion()
        XCTAssertEqual(thread, "t-contact-c-1")
    }
}

@MainActor
final class CompanyDetailModelTests: XCTestCase {
    func testLoadsTheDuplicateSuggestionAndPortalPanel() async {
        let model = CompanyDetailModel(client: StubContactsClient(), id: "co-1")
        await model.start()
        XCTAssertEqual(model.company?.name, "Northwind Audio")
        XCTAssertEqual(model.suggestion?.id, "co-2")
        let other = model.suggestion!
        await model.keepSeparate(other)
        XCTAssertNil(model.suggestion)
        XCTAssertEqual(model.keptApart, other)
        // Undo: the pair is suggested again.
        await model.keepSeparate(other, undo: true)
        XCTAssertEqual(model.suggestion?.id, "co-2")
        XCTAssertEqual(model.portalPeople?.count, 1)
        model.stop()
    }

    func testAMergeKeepsTheEstablishedCompanyAndUndoMergesNothing() async {
        let client = StubContactsClient()
        let page = CompanyDetailModel(client: client, id: "co-1")
        await page.start()
        // Northwind Audio has the open deal and more people: it is kept, whichever page merges.
        XCTAssertEqual(page.mergePlan?.keep.id, "co-1")
        XCTAssertEqual(page.mergePlan?.away.id, "co-2")
        page.startMerge()
        XCTAssertNotNil(page.holding)
        page.undoMerge()
        XCTAssertNil(page.holding)
        XCTAssertTrue(client.merges.isEmpty)
        let candidates = try? await client.mergeCandidates(for: "co-1", query: "north")
        XCTAssertEqual(candidates?.map(\.id), ["co-2"])
        _ = try? await client.mergeCompany("co-2", into: "co-1")
        await page.load()
        XCTAssertNil(page.suggestion)
        page.stop()
    }

    func testThePortalPanelIsHiddenWithoutItsScope() async {
        let client = StubContactsClient()
        client.portalAdmin = false
        let model = CompanyDetailModel(client: client, id: "co-1")
        await model.start()
        XCTAssertNil(model.portalPeople)
        XCTAssertNil(model.portalLog)
        model.stop()
    }

    func testANotSharedCompanyReadsNoAccess() async {
        let model = CompanyDetailModel(client: StubContactsClient(), id: "co-x")
        await model.start()
        XCTAssertTrue(model.notFound)
        model.stop()
    }

    func testAddAPerson() async {
        let client = StubContactsClient()
        let model = CompanyDetailModel(client: client, id: "co-3")
        await model.start()
        await model.addPerson(client.contacts[10])
        XCTAssertEqual(client.contacts[10].companyId, "co-3")
        XCTAssertEqual(model.company?.peopleCount, 3)
        model.stop()
    }

    func testCompaniesListPagesAndCachesOffline() async {
        let client = StubContactsClient()
        client.pageSize = 2
        let model = CompaniesListModel(client: client)
        await model.start()
        XCTAssertEqual(model.rows.count, 2)
        await model.loadMore()
        XCTAssertEqual(model.rows.count, 3)
        XCTAssertFalse(model.hasMore)
        model.stop()
        client.offline = true
        let offline = CompaniesListModel(client: client)
        await offline.start()
        XCTAssertEqual(offline.rows.count, 2)
        XCTAssertEqual(offline.failure, .offline)
        offline.stop()
    }
}

@MainActor
final class ClientActionModelTests: XCTestCase {
    private func model(_ client: StubSigningClient, offline: Bool = false) -> ClientActionModel {
        ClientActionModel(client: client, actionId: "ca-1") { offline }
    }

    func testContinueStaysOffUntilTheEndWasShown() async {
        let m = model(StubSigningClient())
        await m.start()
        XCTAssertEqual(m.step, .read)
        m.continueToIdentify()
        XCTAssertEqual(m.step, .read, "Continue is off before the end")
        m.didReachEnd()
        m.continueToIdentify()
        XCTAssertEqual(m.step, .identify)
    }

    func testAWrongCodeIsSaidInWords() async {
        let m = model(StubSigningClient())
        await m.start()
        m.didReachEnd()
        m.continueToIdentify()
        m.code = "111111"
        m.name = "Elodie Vasseur"
        await m.verify()
        XCTAssertEqual(m.problem, "native.sign.wrongCode")
        XCTAssertEqual(m.step, .identify)
    }

    func testSignNeedsTheTypedNameAndWordsThenSignsOnce() async {
        let client = StubSigningClient()
        let m = model(client)
        await m.start()
        m.didReachEnd()
        m.continueToIdentify()
        m.code = "123456"
        m.name = "Elodie Vasseur"
        await m.verify()
        XCTAssertEqual(m.step, .decide)
        XCTAssertFalse(m.canSign)
        m.typedName = "Elodie Vasseur"
        XCTAssertFalse(m.canSign, "the requested words are still missing")
        m.typedPhrase = "I agree"
        XCTAssertTrue(m.canSign)
        await m.decide("sign")
        XCTAssertEqual(m.step, .done(SignOutcome(state: "signed", copyTo: "e•••@resonantaudiolabs.example")))
        XCTAssertEqual(client.decided, 1)
    }

    func testADecisionIsNeverSentOffline() async {
        let client = StubSigningClient()
        let m = model(client, offline: true)
        await m.start()
        await m.decide("decline")
        XCTAssertEqual(m.problem, "native.sign.offline")
        XCTAssertEqual(client.decided, 0)
    }

    func testARetryAfterAnUnansweredDecisionNeverSignsTwice() async {
        let client = StubSigningClient()
        let m = model(client)
        await m.start()
        // The decision lands, but its answer is lost.
        client.failures["decide"] = .offline
        await m.decide("sign")
        XCTAssertEqual(m.problem, "native.sign.unanswered")
        client.frame = .signed(org: "Resonant Audio Labs", copyTo: "e•••@resonantaudiolabs.example")
        await m.decide("sign")
        XCTAssertEqual(client.decided, 0, "the retry read the state instead of deciding again")
        XCTAssertEqual(m.step, .done(SignOutcome(state: "signed", copyTo: "e•••@resonantaudiolabs.example")))
    }

    func testAClosedLinkShowsItsFrame() async {
        let client = StubSigningClient()
        client.frame = .closed(state: "expired", org: "Resonant Audio Labs")
        let m = model(client)
        await m.start()
        XCTAssertEqual(m.step, .closed(.closed(state: "expired", org: "Resonant Audio Labs")))
    }

    func testRefusalsReadInWords() {
        XCTAssertEqual(ClientActionModel.problemKey("not_decidable"), "native.sign.notDecidable")
        XCTAssertEqual(ClientActionModel.problemKey("VERSION_CHANGED"), "native.sign.versionChanged")
        XCTAssertEqual(ClientActionModel.problemKey("session_required"), "native.sign.sessionRequired")
        // The member's own link: an earlier signer first, or already answered (the P8 walk read
        // "Something went wrong. Nothing was signed." for both).
        XCTAssertEqual(ClientActionModel.problemKey("not_your_turn"), "kernel.staffSign.not_your_turn")
        XCTAssertEqual(ClientActionModel.problemKey("answered"), "kernel.staffSign.answered")
        XCTAssertEqual(ClientActionModel.problemKey("session_restricted"), "kernel.staffSign.session_restricted")
        XCTAssertEqual(ClientActionModel.problemKey("something_new"), "native.sign.failed")
    }
}

@MainActor
final class ContactsRoutingTests: XCTestCase {
    private var store: FakeServerStore!
    private var model: AppModel!

    override func setUp() async throws {
        store = FakeServerStore()
        model = AppModel(servers: store, cloud: FakeCloudSignIn())
        store.signedIn("acme.example.com")
        model.start()
    }

    func testAContactLinkOpensOnWorkWithTheListUnderneath() {
        model.open(link: "liaison://attention/kernel/contact/c-1")
        XCTAssertEqual(model.selectedTab, .work)
        XCTAssertEqual(model.path(for: .work), [.contactsList, .contact(id: "c-1")])
    }

    func testACompanyLinkKeepsContactsAndCompaniesBehind() {
        model.open(link: "liaison://attention/kernel/company/co-1")
        XCTAssertEqual(model.path(for: .work), [.contactsList, .companiesList, .company(id: "co-1")])
    }

    func testReadAndSignOpensOverHome() {
        model.selectedTab = .threads
        model.open(link: "liaison://attention/kernel/client_action/ca-1")
        XCTAssertEqual(model.selectedTab, .home)
        XCTAssertEqual(model.path(for: .home), [.clientAction(id: "ca-1")])
    }

    func testAColdPushForAContactLandsOnceTheTabsShow() {
        let cold = AppModel(servers: store, cloud: FakeCloudSignIn())
        cold.openPush(["deepLink": "liaison://attention/kernel/contact/c-9"])
        cold.start()
        XCTAssertEqual(cold.selectedTab, .work)
        XCTAssertEqual(cold.path(for: .work), [.contactsList, .contact(id: "c-9")])
    }

    func testDetailDispatchOpensInTreeEntitiesAndHoldsTheRest() {
        XCTAssertEqual(DetailRoute.of(DetailTarget(app: "kernel", entity: "contact", entityId: "c-1")), .screen(.contact(id: "c-1")))
        XCTAssertEqual(DetailRoute.of(DetailTarget(app: "kernel", entity: "company", entityId: "co-1")), .screen(.company(id: "co-1")))
        XCTAssertEqual(DetailRoute.of(DetailTarget(app: "tickets", entity: "ticket", entityId: "t-1")), .screen(.ticket(id: "t-1")))
        XCTAssertEqual(DetailRoute.of(DetailTarget(app: "projects", entity: "task", entityId: "k-1")), .screen(.task(projectId: nil, taskId: "k-1")))
        XCTAssertEqual(DetailRoute.of(DetailTarget(app: "tickets", entity: "macro", entityId: "x-1")), .later)
        XCTAssertEqual(DetailRoute.of(DetailTarget(app: "shopify", entity: "order", entityId: "gid://shopify/Order/1")), .later)
        XCTAssertEqual(DetailRoute.of(DetailTarget(app: "invoicing", entity: "document", entityId: "d-1")), .later)
        // What this version cannot show opens on the web (P8 walk: a Shopify order link had no way on).
        XCTAssertEqual(DetailTarget(app: "shopify", entity: "order", entityId: "gid://shopify/Order/1").webPath,
                       "/detail/shopify/order/gid:%2F%2Fshopify%2FOrder%2F1")
        XCTAssertEqual(DetailTarget(app: "invoicing", entity: "document", entityId: "d-1").webPath, "/detail/invoicing/document/d-1")
    }

    func testATimelineLineOpensThroughTheDispatcher() {
        model.selectedTab = .work
        model.openDetail(ActivityHref(app: "invoicing", entityType: "document", entityId: "d-1"))
        XCTAssertEqual(model.path(for: .work), [.detail(app: "invoicing", entity: "document", entityId: "d-1", orderId: nil)])
    }
}
