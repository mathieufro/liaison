// SPDX-License-Identifier: FSL-1.1-ALv2
import UserNotifications
import XCTest

@testable import Liaison

/// A notification tap opens its item with the item's list underneath (S18), through the
/// real core Router: every deep-link kind, cold and warm start, several servers.
@MainActor
final class PushTapRoutingTests: XCTestCase {
    private var store: FakeServerStore!
    private var model: AppModel!
    private let acme = "https://acme.example.com"

    override func setUp() async throws {
        store = FakeServerStore()
        model = AppModel(servers: store, cloud: FakeCloudSignIn())
        store.signedIn("acme.example.com")
        model.start()
    }

    private struct Case {
        let payload: [String: String]
        let tab: AppTab
        let path: [AppDestination]
    }

    func testEveryDeepLinkKindOpensWithTheRightBackStack() {
        let table: [Case] = [
            Case(payload: ["deepLink": "liaison://thread/t1", "server": acme], tab: .threads,
                 path: [.thread(id: "t1", replyRootId: nil, focusMessageId: nil)]),
            Case(payload: ["deepLink": "liaison://thread/t1", "replyRootId": "r1", "messageId": "m1", "server": acme], tab: .threads,
                 path: [.thread(id: "t1", replyRootId: "r1", focusMessageId: "m1")]),
            Case(payload: ["deepLink": "liaison://session/s1", "server": acme], tab: .work,
                 path: [.sessionsList, .session(id: "s1")]),
            Case(payload: ["deepLink": "liaison://attention/kernel/approval_request/ap1", "server": acme], tab: .home,
                 path: [.approval(id: "ap1")]),
            Case(payload: ["deepLink": "liaison://attention/projects/task/t9?thread=th1&message=m1", "server": acme], tab: .home,
                 path: [.attentionEntity(app: "projects", entityType: "task", entityId: "t9", threadId: "th1", messageId: "m1")]),
            // A ticket opens over its inbox, under Work.
            Case(payload: ["deepLink": "liaison://attention/tickets/ticket/k2"], tab: .work,
                 path: [.ticketsInbox, .ticket(id: "k2")]),
            // A mail conversation opens over the mail list, under Work.
            Case(payload: ["deepLink": "liaison://attention/mail/conversation/c9", "server": acme], tab: .work,
                 path: [.mail, .mailConversation(id: "c9")]),
            // An event opens over the calendar, under Work.
            Case(payload: ["deepLink": "liaison://attention/calendar/event/ev1", "server": acme], tab: .work,
                 path: [.calendar, .calendarEvent(id: "ev1")]),
            // A task opens over the projects home, under Work.
            Case(payload: ["deepLink": "liaison://attention/projects/task/t7", "server": acme], tab: .work,
                 path: [.projects, .task(projectId: nil, taskId: "t7")]),
        ]
        for c in table {
            model.selectedTab = .you
            model.paths = [:]
            model.openPush(c.payload)
            XCTAssertEqual(model.selectedTab, c.tab, "\(c.payload)")
            XCTAssertEqual(model.path(for: c.tab), c.path, "\(c.payload)")
        }
    }

    func testAPushForAnotherSignedInServerSwitchesFirst() {
        store.signedIn("other.example.org")
        store.setCurrent(store.parse("acme.example.com")!)
        model.openPush(["deepLink": "liaison://thread/t5", "server": "https://other.example.org"])
        XCTAssertEqual(model.current?.host, "other.example.org")
        XCTAssertEqual(model.selectedTab, .threads)
        XCTAssertEqual(model.path(for: .threads), [.thread(id: "t5", replyRootId: nil, focusMessageId: nil)])
        XCTAssertNil(model.pendingServerSwitch, "the person tapped that server's notification: no confirm")
    }

    func testAPushForAnUnknownServerIsIgnored() {
        model.openPush(["deepLink": "liaison://thread/t5", "server": "https://stranger.example.net"])
        XCTAssertEqual(model.current?.host, "acme.example.com")
        XCTAssertEqual(model.selectedTab, .home)
        XCTAssertTrue(model.paths.values.allSatisfy(\.isEmpty))
    }

    func testMalformedPushesAreIgnored() {
        for payload in [
            ["deepLink": "liaison://thread/../x", "server": acme],
            ["deepLink": "https://acme.liaison.sh/threads/1", "server": acme],
            ["deepLink": "liaison://connect?server=https%3A%2F%2Fevil.example.com"],
            ["server": acme],
        ] {
            model.openPush(payload)
        }
        XCTAssertEqual(model.selectedTab, .home)
        XCTAssertTrue(model.paths.values.allSatisfy(\.isEmpty))
        XCTAssertNil(model.pendingServerSwitch)
    }

    func testColdStartTapBeforeTheModelOpensOnceAttached() {
        let fresh = FakeServerStore()
        fresh.signedIn("acme.example.com")
        let m = AppModel(servers: fresh, cloud: FakeCloudSignIn())
        let hub = PushHub(receipts: ReceiptStore(service: "sh.liaison.mobile.receipts.tests", accessGroup: nil, queueDirectory: nil))
        hub.tap(PushPayload(strings: ["deepLink": "liaison://thread/t3", "server": acme]))
        m.start()
        hub.attach(m)
        XCTAssertEqual(m.selectedTab, .threads)
        XCTAssertEqual(m.path(for: .threads), [.thread(id: "t3", replyRootId: nil, focusMessageId: nil)])
    }

    func testATapWhileSignedOutOpensAfterTheSignIn() async {
        let fresh = FakeServerStore()
        let m = AppModel(servers: fresh, cloud: FakeCloudSignIn())
        m.start()
        m.openPush(["deepLink": "liaison://thread/t7", "server": "https://liaison.example.com"])
        XCTAssertEqual(m.phase, .onboarding)
        m.onboarding.useSelfHosted()
        m.onboarding.addressInput = "liaison.example.com"
        await m.onboarding.submitAddress()
        m.onboarding.email = "a@example.com"
        m.onboarding.password = "pw"
        m.onboarding.showPassword()
        await m.onboarding.submitPassword()
        XCTAssertEqual(m.selectedTab, .threads)
        XCTAssertEqual(m.path(for: .threads), [.thread(id: "t7", replyRootId: nil, focusMessageId: nil)])
    }

    func testWarmTapReplacesTheTabsStack() {
        model.setPath([.thread(id: "old", replyRootId: nil, focusMessageId: nil)], for: .threads)
        model.openPush(["deepLink": "liaison://thread/new", "server": acme])
        XCTAssertEqual(model.path(for: .threads), [.thread(id: "new", replyRootId: nil, focusMessageId: nil)])
    }

    func testTheUserInfoBecomesStringsAndBadge() {
        let payload = PushPayload(userInfo: [
            "aps": ["badge": 4, "alert": ["title": "x"]], "deepLink": "liaison://thread/t1", "server": acme, "n": 3,
        ])
        XCTAssertEqual(payload.strings, ["deepLink": "liaison://thread/t1", "server": acme])
        XCTAssertEqual(payload.badge, 4)
    }
}

/// While the app is open: a banner, except for the conversation being read (ported from
/// the 1.0 app's ForegroundPushPresenter).
@MainActor
final class ForegroundPresentationTests: XCTestCase {
    private let acme = "https://acme.example.com"

    func testTheConversationOnScreenIsSuppressed() {
        let onScreen = PushPresentation.OnScreen(origin: acme, id: "t1")
        let d = PushPresentation.decide(PushPayload(strings: ["threadId": "t1", "server": acme]), onScreen: onScreen)
        XCTAssertEqual(d.options, [])
        XCTAssertEqual(d.outcome, "suppressed")
        XCTAssertEqual(d.reason, "on_screen")
        let session = PushPresentation.decide(
            PushPayload(strings: ["sessionId": "s1"]), onScreen: .init(origin: acme, id: "s1"))
        XCTAssertEqual(session.outcome, "suppressed", "a payload without server is the current server's")
    }

    func testAnythingElseShowsABanner() {
        let onScreen = PushPresentation.OnScreen(origin: acme, id: "t1")
        for payload in [
            PushPayload(strings: ["threadId": "t2", "server": acme]),
            PushPayload(strings: ["threadId": "t1", "server": "https://other.example.org"]),
            PushPayload(strings: [:]),
        ] {
            let d = PushPresentation.decide(payload, onScreen: onScreen)
            XCTAssertEqual(d.options, [.banner, .list, .sound])
            XCTAssertEqual(d.outcome, "shown")
        }
        XCTAssertEqual(PushPresentation.decide(PushPayload(strings: ["threadId": "t1"]), onScreen: nil).outcome, "shown")
    }

    func testTheModelSaysWhatIsOnScreen() {
        let store = FakeServerStore()
        store.signedIn("acme.example.com")
        let model = AppModel(servers: store, cloud: FakeCloudSignIn())
        model.start()
        XCTAssertNil(model.conversationOnScreen)
        model.openPush(["deepLink": "liaison://thread/t1", "server": acme])
        XCTAssertEqual(model.conversationOnScreen, .init(origin: acme, id: "t1"))
        model.selectedTab = .home
        XCTAssertNil(model.conversationOnScreen, "another tab is on screen")
        model.openPush(["deepLink": "liaison://session/s1", "server": acme])
        XCTAssertEqual(model.conversationOnScreen, .init(origin: acme, id: "s1"))
    }

    func testAForegroundPushAppliesItsBadgeAndPresents() async {
        let store = FakeServerStore()
        store.signedIn("acme.example.com")
        let system = FakePushSystem()
        let push = PushCoordinator(system: system, receipts: FakeReceiptCredentials(), defaults: freshDefaults())
        let model = AppModel(servers: store, cloud: FakeCloudSignIn(), push: push)
        model.start()
        let hub = PushHub(receipts: ReceiptStore(service: "sh.liaison.mobile.receipts.tests", accessGroup: nil, queueDirectory: nil))
        hub.attach(model)
        model.openPush(["deepLink": "liaison://thread/t1", "server": acme])
        let options = hub.present(PushPayload(strings: ["threadId": "t1", "server": acme], badge: 3))
        XCTAssertEqual(options, [])
        XCTAssertEqual(system.badges, [3])
        XCTAssertEqual(hub.present(PushPayload(strings: ["threadId": "t9", "server": acme], badge: 4)), [.banner, .list, .sound])
    }
}
