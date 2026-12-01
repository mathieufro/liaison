// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// Links and pushes go through the real core Router (LiaisonCore) into the tabs' stacks.
@MainActor
final class RouterNavigationTests: XCTestCase {
    private var store: FakeServerStore!
    private var model: AppModel!

    override func setUp() async throws {
        store = FakeServerStore()
        model = AppModel(servers: store, cloud: FakeCloudSignIn())
        store.signedIn("acme.example.com")
        model.start()
    }

    func testThreadLinkOpensOnThreadsWithTheListUnderneath() {
        model.open(link: "liaison://thread/abc_123")
        XCTAssertEqual(model.selectedTab, .threads)
        XCTAssertEqual(model.path(for: .threads), [.thread(id: "abc_123", replyRootId: nil, focusMessageId: nil)])
    }

    func testApprovalLinkOpensOverHome() {
        model.selectedTab = .you
        model.open(link: "liaison://attention/kernel/approval_request/ap1")
        XCTAssertEqual(model.selectedTab, .home)
        XCTAssertEqual(model.path(for: .home), [.approval(id: "ap1")])
    }

    func testAttentionEntityLinkKeepsItsDiscussion() {
        model.open(link: "liaison://attention/projects/task/t9?thread=th1&message=m1")
        XCTAssertEqual(model.selectedTab, .home)
        XCTAssertEqual(
            model.path(for: .home),
            [.attentionEntity(app: "projects", entityType: "task", entityId: "t9", threadId: "th1", messageId: "m1")])
    }

    func testAppSettingsLinkOpensAboveYouAndBackToIt() {
        // A workspace link on the current (Cloud) server opens at once, above You.
        store.signedIn("acme.liaison.sh")
        store.setCurrent(store.parse("acme.liaison.sh")!)
        model = AppModel(servers: store, cloud: FakeCloudSignIn())
        model.start()
        XCTAssertEqual(model.current?.host, "acme.liaison.sh")
        model.selectedTab = .home
        model.open(link: "https://acme.liaison.sh/settings/apps/calendar?section=away")
        XCTAssertNil(model.pendingServerSwitch)
        XCTAssertEqual(model.selectedTab, .you)
        XCTAssertEqual(model.path(for: .you), [.appSettings(app: "calendar", section: "away")])
        model.open(link: "https://acme.liaison.sh/settings/apps/tickets")
        XCTAssertEqual(model.path(for: .you), [.appSettings(app: "tickets", section: nil)], "a warm link replaces the stack")
    }

    func testPushForAReplyOpensTheThreadAtTheMessage() {
        model.openPush(["deepLink": "liaison://thread/t1", "replyRootId": "r1", "messageId": "m2"])
        XCTAssertEqual(model.selectedTab, .threads)
        XCTAssertEqual(model.path(for: .threads), [.thread(id: "t1", replyRootId: "r1", focusMessageId: "m2")])
    }

    func testUniversalLinkToAnotherHostAsksFirst() {
        model.setPath([.thread(id: "x", replyRootId: nil, focusMessageId: nil)], for: .threads)
        model.open(link: "https://acme.liaison.sh/settings")
        // Another host than the current server: confirm first, nothing navigates yet.
        XCTAssertNotNil(model.pendingServerSwitch)
        XCTAssertEqual(model.selectedTab, .home)
    }

    func testConnectLinkAsksWithTheHostAndNeverSwitchesSilently() {
        model.open(link: "liaison://connect?server=https%3A%2F%2Fother.example.org")
        let pending = model.pendingServerSwitch
        XCTAssertEqual(pending?.target.host, "other.example.org")
        XCTAssertEqual(pending?.target.isLiaisonCloud, false, "the not-Cloud hint shows")
        XCTAssertEqual(model.current?.host, "acme.example.com")
        model.cancelServerSwitch()
        XCTAssertNil(model.pendingServerSwitch)
        XCTAssertEqual(model.phase, .signedIn)
    }

    func testConfirmingAnUnknownServerGoesToItsSignIn() async {
        model.open(link: "liaison://connect?server=https%3A%2F%2Fother.example.org")
        model.confirmServerSwitch()
        XCTAssertEqual(model.phase, .onboarding)
        XCTAssertTrue(model.onboarding.canCancel)
        let atSignIn = await eventually { self.model.onboarding.path == [.signIn] }
        XCTAssertTrue(atSignIn)
        XCTAssertEqual(model.onboarding.server?.host, "other.example.org")
    }

    func testMalformedLinksAreIgnored() {
        for link in ["liaison://thread/../../etc", "liaison://thread/a?x=1", "javascript:alert(1)", "https://evil.example.com/threads/1"] {
            model.open(link: link)
        }
        XCTAssertNil(model.pendingServerSwitch)
        XCTAssertEqual(model.selectedTab, .home)
        XCTAssertTrue(model.paths.values.allSatisfy(\.isEmpty))
    }

    func testALinkBeforeSignInOpensAfterIt() async {
        let fresh = FakeServerStore()
        let m = AppModel(servers: fresh, cloud: FakeCloudSignIn())
        m.start()
        m.open(link: "liaison://thread/t7")
        XCTAssertEqual(m.phase, .onboarding)
        m.onboarding.useSelfHosted()
        m.onboarding.addressInput = "liaison.example.com"
        await m.onboarding.submitAddress()
        m.onboarding.email = "a@example.com"
        m.onboarding.password = "pw"
        m.onboarding.showPassword()
        await m.onboarding.submitPassword()
        XCTAssertEqual(m.phase, .signedIn)
        XCTAssertEqual(m.selectedTab, .threads)
        XCTAssertEqual(m.path(for: .threads), [.thread(id: "t7", replyRootId: nil, focusMessageId: nil)])
    }
}
