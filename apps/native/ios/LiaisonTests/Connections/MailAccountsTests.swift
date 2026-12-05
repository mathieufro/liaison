// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// app-settings:mail:accounts on iOS: the mailboxes over the stand-in server, the core's row
/// rules, Sync Now, Disconnect of the row's connection, offline writes refused, shared mailboxes
/// only with mail:accounts:admin, and the connect form opened with the page's ownership.
@MainActor
final class MailAccountsTests: XCTestCase {
    private var offline = false

    private func session(member: Bool = false) -> (ConnectionsSession, StubConnectionsService) {
        let service = StubConnectionsService()
        service.member = member
        return (ConnectionsSession(service: service, browser: StubConnBrowser()) { [unowned self] in self.offline }, service)
    }

    override func setUp() {
        super.setUp()
        offline = false
    }

    private let synced = "ma000000-0000-4000-8000-000000000001"
    private let stale = "ma000000-0000-4000-8000-000000000002"
    private let support = "ma000000-0000-4000-8000-000000000003"

    func testAnAdminSeesTheirMailboxesAndTheOrganizationsWithTheirActions() async throws {
        let (s, _) = session()
        let model = MailAccountsModel(session: s)
        await model.start()
        let view = try XCTUnwrap(model.view())
        XCTAssertEqual(view.mine.map(\.id), [stale, synced], "by address")
        XCTAssertTrue(view.showShared)
        XCTAssertEqual(view.shared.map(\.id), [support])
        XCTAssertEqual(view.connectShared, [.sharedGmail, .sharedImap])
        let ok = try XCTUnwrap(view.mine.first { $0.id == synced })
        XCTAssertEqual(ok.actions, [.syncNow, .disconnect])
        XCTAssertTrue(MailAccountsScreen.line(ok).hasPrefix(CNT.text("mail.lastSynced")))
        let bad = try XCTUnwrap(view.mine.first { $0.id == stale })
        XCTAssertEqual(bad.actions, [.retrySync, .reauthorize, .disconnect])
        XCTAssertEqual(bad.badge, .reauthorizationRequired)
        XCTAssertEqual(MailAccountsScreen.line(bad), CNT.text("mail.lastSyncFailed"))
    }

    func testAMemberSeesNoOrganizationMailbox() async throws {
        let (s, _) = session(member: true)
        let model = MailAccountsModel(session: s)
        await model.start()
        let view = try XCTUnwrap(model.view())
        XCTAssertFalse(view.showShared)
        XCTAssertTrue(view.shared.isEmpty)
        XCTAssertEqual(view.connectMine, [.gmail, .imap])
        XCTAssertTrue(view.connectShared.isEmpty)
    }

    func testSyncAndDisconnectGoToTheServerOnceAndNeverOffline() async throws {
        let (s, service) = session()
        let model = MailAccountsModel(session: s)
        await model.start()
        let row = try XCTUnwrap(model.view()?.mine.first { $0.id == synced })
        offline = true
        await model.sync(row)
        await model.disconnect(row)
        XCTAssertFalse(service.calls.contains { $0.hasPrefix("syncMail") || $0.hasPrefix("disconnect") }, "offline: nothing sent")
        offline = false
        await model.sync(row)
        XCTAssertTrue(service.calls.contains("syncMail:\(synced)"))
        await model.disconnect(row)
        XCTAssertTrue(service.calls.contains("disconnect:ca000000-0000-4000-8000-000000000001"), "the row's kernel connection")
        XCTAssertNil(model.view()?.mine.first { $0.id == synced }, "read again: gone")
    }

    func testTheConnectFormKeepsTheOwnershipThePageChose() async {
        let (s, _) = session()
        let personal = ConnectFormModel(session: s, app: "mail", connection: "imap", org: false)
        await personal.start()
        XCTAssertTrue(personal.canOrg)
        XCTAssertFalse(personal.orgMode, "Connect IMAP/SMTP: a personal mailbox, even for an admin")
        let shared = ConnectFormModel(session: s, app: "mail", connection: "imap", org: true)
        await shared.start()
        XCTAssertTrue(shared.orgMode)
    }

    func testTheMailSectionOpensTheNativePage() {
        XCTAssertEqual(MailAccountsScreen.connectKey(.gmail), "mail.connectGmail")
        XCTAssertEqual(MailAccountsScreen.actionKey(.disconnect), "kernel.common.disconnect")
        XCTAssertNotEqual(CNT.text("mail.disconnectConfirmBody"), "mail.disconnectConfirmBody", "the catalog carries the confirm")
    }

    func testMakePrivateAndSetUpAreOfferedWithAMailboxPasswordAndGoToTheServer() async throws {
        let (s, service) = session()
        let model = MailAccountsModel(session: s)
        await model.start()
        XCTAssertEqual(model.view()?.mine.first { $0.id == synced }?.actions, [.syncNow, .disconnect], "no password known: no switch")
        service.security = MailboxSecurity(allowPrivate: true, hasMailboxPassword: true, canMakeTransparent: false)
        await model.start()
        let row = try XCTUnwrap(model.view()?.mine.first { $0.id == synced })
        XCTAssertEqual(row.actions, [.makePrivate, .syncNow, .disconnect])
        await model.makePrivate(row)
        XCTAssertTrue(service.calls.contains("makePrivate:\(synced)"))
        offline = true
        await model.setUp()
        XCTAssertFalse(service.calls.contains("setUpMailbox"), "offline: nothing sent")
        XCTAssertEqual(MailAccountsScreen.actionKey(.setUpMailbox), "kernel.mailboxEncryption.setupCard.turnOn")
        XCTAssertNotEqual(CNT.text("mail.encryption.makePrivateConfirm"), "mail.encryption.makePrivateConfirm")
    }

    func testAnOrganizationMailboxOpensManageAccessAndTheSwitchGrantsIt() async throws {
        let (s, service) = session()
        let model = MailAccountsModel(session: s)
        await model.start()
        let shared = try XCTUnwrap(model.view()?.shared.first)
        XCTAssertTrue(shared.actions.contains(.manageAccess))
        let access = MailboxAccessModel(session: s, mailboxId: shared.id)
        await access.start()
        XCTAssertEqual(access.people.value?.map(\.userId), ["u2", "u1"])
        let amy = try XCTUnwrap(access.people.value?.first)
        XCTAssertEqual(MailboxAccessScreen.lines(amy), ["amy@acme.example", CNT.text("kernel.settingsUi.fromRole") + " Support"])
        let zed = try XCTUnwrap(access.people.value?.last)
        await access.set(zed, on: true)
        XCTAssertTrue(service.calls.contains("setMailboxAccess:u1:\(shared.id):true"))
        XCTAssertEqual(access.people.value?.last?.direct, true)
    }
}
