// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// You's in-place settings on iOS over the stand-in server: Notifications (kinds, digest,
/// reminders, work hours, muted conversations, on call), Sidebar and the Work list, two-step
/// verification setup, mail's Reset mailbox and Edit credentials prefill, the Google client
/// section, and an add-on view's discussion anchor.
@MainActor
final class YouSettingsTests: XCTestCase {
    private let address = ServerAddress(origin: "https://acme.liaison.sh", host: "acme.liaison.sh", isLiaisonCloud: true)

    private func client() -> StubServerClient { StubServerClient(address: address) }

    // ---- notifications ----------------------------------------------------------------

    func testTheKindsAreLaidOutBySectionWithTheirModes() async throws {
        let model = NotificationPreferencesModel(service: client())
        await model.load()
        XCTAssertEqual(model.sections.map(\.id), ["", "sessions"])
        XCTAssertEqual(model.sections[0].kinds.map(\.id), ["direct", "mail"])
        XCTAssertEqual(model.sections[0].kinds.map(\.mode), [.interrupt, .off])
        XCTAssertEqual(model.data?.digestCadence, .daily)
        XCTAssertEqual(model.conversations?.muted.map(\.threadId), ["t-muted"])
        XCTAssertEqual(model.onCall?.canEdit, true)
    }

    func testAModeChangeShowsAtOnceAndIsSaved() async throws {
        let stub = client()
        let model = NotificationPreferencesModel(service: stub)
        await model.load()
        let direct = try XCTUnwrap(model.sections[0].kinds.first)
        await model.setMode(direct, .off)
        XCTAssertTrue(stub.stubYou.calls.contains("kindMode:direct:off"))
        XCTAssertEqual(model.sections[0].kinds.first?.mode, .off)
        XCTAssertFalse(model.saveFailed)
    }

    func testARefusedSaveSaysSoAndReadsTheSettingsAgain() async throws {
        let stub = client()
        let model = NotificationPreferencesModel(service: stub)
        await model.load()
        stub.stubYou.failNext = true
        await model.setDigest(.off)
        XCTAssertTrue(model.saveFailed)
        XCTAssertEqual(model.data?.digestCadence, .daily, "the server's value again")
        await model.setReminder(.weekly)
        XCTAssertFalse(model.saveFailed)
        XCTAssertEqual(model.data?.approvalReminder, .weekly)
    }

    func testWorkHoursAreCheckedBeforeTheyAreSaved() async throws {
        let stub = client()
        let model = NotificationPreferencesModel(service: stub)
        await model.load()
        XCTAssertFalse(model.workHoursChanged)
        model.setStart("25:00")
        XCTAssertEqual(model.workHoursProblem, "native.notifications.workHoursTime")
        model.setStart("20:00")
        XCTAssertEqual(model.workHoursProblem, "native.notifications.workHoursSame")
        model.setStart("09:00")
        model.toggleDay(6)
        XCTAssertNil(model.workHoursProblem)
        XCTAssertTrue(model.workHoursChanged)
        await model.saveWorkHours()
        XCTAssertTrue(stub.stubYou.calls.contains("workHours:09:00-20:00:1,2,3,4,5,6"), "\(stub.stubYou.calls)")
        XCTAssertEqual(model.data?.workHours.explicit, true)
        XCTAssertFalse(model.workHoursChanged)
    }

    func testUnmuteAndMentionsOnlyLeaveTheirLists() async throws {
        let model = NotificationPreferencesModel(service: client())
        await model.load()
        await model.unmute("t-muted")
        XCTAssertEqual(model.conversations?.muted.count, 0)
        await model.mentionsOnly("t-all")
        XCTAssertEqual(model.conversations?.allPosts.count, 0)
    }

    func testAnAdminPicksWhoIsOnCall() async throws {
        let stub = client()
        let model = NotificationPreferencesModel(service: stub)
        await model.load()
        XCTAssertEqual(model.onCall?.source, .admins)
        XCTAssertFalse(model.onCallChanged)
        model.onCallPicked.insert("u2")
        XCTAssertTrue(model.onCallChanged)
        await model.saveOnCall()
        XCTAssertTrue(stub.stubYou.calls.contains("setOnCall:u2"))
        XCTAssertEqual(model.onCall?.onCall.map(\.id), ["u2"])
        XCTAssertFalse(model.onCallChanged)
    }

    // ---- sidebar ----------------------------------------------------------------------

    func testTheSidebarListHidesWorkRowsPerServer() async throws {
        let stub = client()
        let store = SidebarStore.shared
        store.hidden = [:]
        XCTAssertFalse(store.hides("tickets", origin: address.origin), "nothing read yet: every row shows")
        _ = try await stub.saveHiddenSidebarApps(["tickets"])
        await store.load(origin: address.origin, service: stub)
        XCTAssertTrue(store.hides("tickets", origin: address.origin))
        XCTAssertFalse(store.hides("tickets", origin: "https://other.example"))
        XCTAssertEqual(SidebarApps.shared.toggled(hidden: ["tickets"], id: "tickets", show: true), [])
        store.hidden = [:]
    }

    // ---- two-step verification ----------------------------------------------------------

    func testTwoStepSetupWalksEmailCodeAuthenticatorAndConfirm() async throws {
        let model = TwoFactorSetupModel(flow: StubTwoFactorFlow())
        XCTAssertEqual(model.state.step, .verify)
        await model.sendCode()
        XCTAssertTrue(model.state.codeSent)
        model.emailCode = "000000"
        await model.submitEmailCode()
        XCTAssertEqual(model.state.error, .invalidCode)
        model.emailCode = "123456"
        await model.submitEmailCode()
        XCTAssertEqual(model.state.step, .scan)
        XCTAssertEqual(model.state.recoveryCodes.count, 2)
        XCTAssertTrue(model.state.otpauthUri?.hasPrefix("otpauth://") == true)
        XCTAssertEqual(TwoFactorSetupView.grouped("JBSWY3DPEHPK3PXP"), "JBSW Y3DP EHPK 3PXP")
        model.codesSaved()
        XCTAssertEqual(model.state.step, .confirm)
        model.appCode = "123456"
        await model.confirm()
        XCTAssertEqual(model.state.step, .done)
        XCTAssertNil(model.state.secret, "the secret is forgotten once it is on")
    }

    // ---- mail: reset and edit credentials -------------------------------------------------

    func testResetMailboxSendsACodeThenResets() async {
        let service = StubConnectionsService()
        let sent = await service.requestMailResetCode()
        XCTAssertEqual(sent, .sent)
        let bad = await service.resetMailbox(code: "111111")
        XCTAssertEqual(bad, .refused(key: MailResetProblem.badCode.key))
        let done = await service.resetMailbox(code: "123456")
        XCTAssertEqual(done, .reset)
    }

    func testEditCredentialsStartsFromTheStoredSettings() async {
        let service = StubConnectionsService()
        let session = ConnectionsSession(service: service, browser: StubConnBrowser()) { false }
        let model = ConnectFormModel(session: session, app: "gitlab", connection: "api", prefillFrom: "ca-5")
        await model.start()
        XCTAssertEqual(model.plain["imapHost"], "imap.acme.example")
        XCTAssertTrue(service.calls.contains("credentialSettings:ca-5"))
        let fresh = ConnectFormModel(session: session, app: "gitlab", connection: "api")
        await fresh.start()
        XCTAssertNil(fresh.plain["imapHost"], "a new account starts empty")
    }

    func testEditCredentialsOpensWithTheMailboxAddressEvenWhenNothingIsStored() async {
        let service = StubConnectionsService()
        let session = ConnectionsSession(service: service, browser: StubConnBrowser()) { false }
        // No stored settings for this account (or the read failed): the address still fills the email.
        let saved = service.storedSettings
        service.storedSettings = [:]
        let model = ConnectFormModel(session: session, app: "gitlab", connection: "api", prefillFrom: "ca-none", prefillEmail: "support@acme.example")
        await model.start()
        XCTAssertEqual(model.plain, ["email": "support@acme.example"])
        service.storedSettings = saved
        let stored = ConnectFormModel(session: session, app: "gitlab", connection: "api", prefillFrom: "ca-5", prefillEmail: "support@acme.example")
        await stored.start()
        XCTAssertEqual(stored.plain["imapHost"], "imap.acme.example")
        XCTAssertEqual(stored.plain["email"], "support@acme.example")
    }

    // ---- Google client and discussions ---------------------------------------------------

    func testTheGoogleClientReadsItsSourceAndRemoveFallsBackToTheDeployment() async throws {
        let stub = client()
        let before = try await stub.googleClient()
        XCTAssertEqual(before.sourceKey, "mail.configuredForThisWorkspace")
        XCTAssertTrue(before.removable)
        let after = try await stub.removeGoogleClient()
        XCTAssertEqual(after.sourceKey, "mail.usingDeploymentDefault")
        XCTAssertFalse(after.removable)
    }

    func testADiscussionAnchorOffersTheDiscussionWhichOpensItsThread() async {
        let navigation = StubAppHostNavigation()
        let controller = AppHostStub.controller(export: "Fixture", navigation: navigation)
        controller.setDiscussion(DiscussionTarget(app: "invoicing", entityType: "document", entityId: "d1"))
        XCTAssertNil(controller.discussion, "no opener: nothing offered")
        controller.discussions = client()
        controller.setDiscussion(DiscussionTarget(app: "invoicing", entityType: "document", entityId: "d1"))
        XCTAssertNotNil(controller.discussion)
        await controller.openDiscussion()
        XCTAssertEqual(navigation.paths.last, "/threads/thread-discussion-d1")
        controller.setDiscussion(nil)
        XCTAssertNil(controller.discussion, "the anchor went away")
    }
}
