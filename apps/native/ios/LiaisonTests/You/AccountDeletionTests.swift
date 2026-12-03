// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

@MainActor
final class FakeDeleter: AccountDeleting {
    var sendResult: Result<String?, CoreFailure> = .success(nil)
    var accountResult: Result<AccountDeleteAnswer, CoreFailure> = .success(.deleted(.accountDeleted))
    var workspaceResult: Result<DeletionOutcome, CoreFailure> = .success(.workspaceDeleting)
    private(set) var sent = 0
    private(set) var accountCodes: [String] = []
    private(set) var workspaceCodes: [String] = []

    func requestDeletionCode() async throws(CoreFailure) -> String? {
        sent += 1
        return try sendResult.get()
    }

    func deleteAccount(code: String) async throws(CoreFailure) -> AccountDeleteAnswer {
        accountCodes.append(code)
        return try accountResult.get()
    }

    func deleteWorkspaceAndAccount(code: String) async throws(CoreFailure) -> DeletionOutcome {
        workspaceCodes.append(code)
        return try workspaceResult.get()
    }

    private(set) var accountPasswords: [String] = []
    private(set) var workspacePasswords: [String] = []

    func deleteAccount(password: String) async throws(CoreFailure) -> AccountDeleteAnswer {
        accountPasswords.append(password)
        return try accountResult.get()
    }

    func deleteWorkspaceAndAccount(password: String) async throws(CoreFailure) -> DeletionOutcome {
        workspacePasswords.append(password)
        return try workspaceResult.get()
    }
}

@MainActor
final class AccountDeletionTests: XCTestCase {
    private var deleter: FakeDeleter!
    private var offline = false
    private var outcomes: [DeletionOutcome] = []
    private var unconfirmed = 0

    override func setUp() async throws {
        deleter = FakeDeleter()
        offline = false
        outcomes = []
        unconfirmed = 0
    }

    private func model(
        host: String = "acme.example.com", email: String = "elodie@acme.example", passwordOffered: Bool = false
    ) -> AccountDeletionModel {
        AccountDeletionModel(
            host: host, email: email, deleter: deleter,
            isOffline: { [unowned self] in self.offline }, onDeleted: { [unowned self] in self.outcomes.append($0) },
            onUnconfirmed: { [unowned self] in self.unconfirmed += 1 }, passwordOffered: passwordOffered)
    }

    func testTheAccountPasswordDeletesInsteadOfACodeWhenOffered() async {
        let m = model(passwordOffered: true)
        m.usePassword()
        XCTAssertEqual(m.step, .password)
        XCTAssertFalse(m.canDelete)
        m.password = "correct horse"
        XCTAssertTrue(m.canDelete)
        await m.delete()
        XCTAssertEqual(deleter.accountPasswords, ["correct horse"])
        XCTAssertEqual(deleter.sent, 0, "no code was sent")
        XCTAssertEqual(outcomes, [.accountDeleted])
    }

    func testNoPasswordStepWhenTheProfileDoesNotOfferIt() {
        let m = model()
        m.usePassword()
        XCTAssertEqual(m.step, .intro)
    }

    func testAWrongOrLockedPasswordSaysSoAndTheCodeIsStillThere() async {
        let m = model(passwordOffered: true)
        m.usePassword()
        m.password = "nope"
        deleter.accountResult = .failure(.rejected(status: 422, code: nil))
        await m.delete()
        XCTAssertEqual(m.errorKey, "kernel.deleteAccount.wrongPassword")
        deleter.accountResult = .failure(.rateLimited(retryAfterSeconds: 60, code: nil))
        await m.delete()
        XCTAssertEqual(m.errorKey, "kernel.deleteAccount.passwordLocked")
        m.useCode()
        XCTAssertEqual(m.step, .intro)
        XCTAssertEqual(m.password, "")
        XCTAssertTrue(outcomes.isEmpty)
    }

    func testAPasswordTheServerRefusesForThisAccountGoesBackToTheCode() async {
        let m = model(passwordOffered: true)
        m.usePassword()
        m.password = "x"
        deleter.accountResult = .failure(.rejected(status: 400, code: nil))
        await m.delete()
        XCTAssertEqual(m.step, .intro)
        XCTAssertEqual(m.errorKey, "kernel.deleteAccount.codeOnly")
        XCTAssertFalse(m.passwordOffered)
        XCTAssertEqual(m.password, "")
    }

    func testTheSoleMemberMovesToTheWorkspaceWithTheSamePassword() async {
        let m = model(passwordOffered: true)
        m.usePassword()
        m.password = "correct horse"
        deleter.accountResult = .success(.soleMember(.immediate))
        await m.delete()
        XCTAssertEqual(m.mode, .workspace)
        await m.delete()
        XCTAssertEqual(deleter.workspacePasswords, ["correct horse"])
    }

    private func soleMember(_ timing: WorkspaceTiming?, host: String) async -> AccountDeletionModel {
        deleter.accountResult = .success(.soleMember(timing))
        let m = model(host: host)
        await m.sendCode()
        m.code = "123456"
        await m.delete()
        return m
    }

    func testCodeIsSentOnlyWhenAskedThenTheAccountIsDeletedWithIt() async {
        let m = model()
        XCTAssertEqual(m.step, .intro)
        XCTAssertEqual(deleter.sent, 0, "no code without the person asking")
        await m.sendCode()
        XCTAssertEqual(m.step, .code)
        XCTAssertEqual(deleter.sent, 1)
        XCTAssertFalse(m.canDelete)
        m.code = "12 34 56"
        XCTAssertTrue(m.canDelete)
        await m.delete()
        XCTAssertEqual(deleter.accountCodes, ["123456"])
        XCTAssertEqual(outcomes, [.accountDeleted])
    }

    func testDemoCodeIsShown() async {
        deleter.sendResult = .success("424242")
        let m = model()
        await m.sendCode()
        XCTAssertEqual(m.demoCode, "424242")
    }

    func testSoleMemberMovesToWorkspaceDeletionWithTheSameCode() async {
        deleter.workspaceResult = .success(.workspaceClosed(deleteAfter: "2026-12-30T10:00:00Z"))
        let m = await soleMember(.deferred(days: 30), host: "acme.liaison.sh")
        XCTAssertEqual(m.mode, .workspace)
        XCTAssertEqual(m.workspaceTiming, .deferred(days: 30))
        XCTAssertNil(m.errorKey)
        XCTAssertEqual(m.code, "123456", "the code was not spent by the refusal")
        XCTAssertTrue(outcomes.isEmpty)
        await m.delete()
        XCTAssertEqual(deleter.workspaceCodes, ["123456"])
        XCTAssertEqual(outcomes, [.workspaceClosed(deleteAfter: "2026-12-30T10:00:00Z")])
    }

    /// P2Y-1: the timing comes from the server, never the host. A self-hosted server under
    /// `*.liaison.sh` (a demo or review box) deletes at once and the copy says so.
    func testTheTimingCopyFollowsTheServerNotTheHostName() async {
        let selfHosted = await soleMember(.immediate, host: "demo.liaison.sh")
        XCTAssertEqual(selfHosted.timingText, String(localized: "native.account.workspaceWhenSelfHosted"))
        XCTAssertFalse(selfHosted.timingText.contains("30"))

        let managed = await soleMember(.deferred(days: 30), host: "acme.example.com")
        XCTAssertTrue(managed.timingText.contains("30"), managed.timingText)
        XCTAssertNotEqual(managed.timingText, String(localized: "native.account.workspaceWhenSelfHosted"))

        let silent = await soleMember(nil, host: "acme.liaison.sh")
        XCTAssertEqual(silent.timingText, String(localized: "native.account.workspaceWhenSelfHosted"), "never a promised delay the server did not state")
    }

    func testALostAnswerAsksToCheckAndStartsTheSessionCheck() async {
        deleter.accountResult = .failure(.offline)
        let m = model()
        await m.sendCode()
        m.code = "123456"
        await m.delete()
        XCTAssertEqual(m.errorKey, "native.account.checkDeleted")
        XCTAssertEqual(unconfirmed, 1)
        XCTAssertTrue(outcomes.isEmpty)
    }

    func testWithoutAProfileTheCodeLineNamesNoEmptyAddress() {
        XCTAssertEqual(model(email: "").codeSentText, String(localized: "kernel.deleteAccount.codeSent"))
        XCTAssertTrue(model().codeSentText.contains("elodie@acme.example"))
    }

    func testTheDoneTitleFitsTheOutcomeAndAnUnreadableDateStaysReadable() {
        XCTAssertEqual(DeletionOutcome.workspaceClosed(deleteAfter: "x").titleKey, "native.account.doneClosedTitle")
        XCTAssertEqual(DeletionOutcome.accountDeleted.titleKey, "native.account.doneTitle")
        XCTAssertEqual(DeletionOutcome.formatDeleteAfter("soon"), "soon")
        XCTAssertFalse(DeletionOutcome.formatDeleteAfter("2026-12-30T10:00:00.000Z").contains("T10"))
    }

    func testLastAdminWithMembersShowsTheWayOut() async {
        deleter.accountResult = .failure(.rejected(status: 409, code: "LAST_ADMIN"))
        let m = model()
        await m.sendCode()
        m.code = "123456"
        await m.delete()
        XCTAssertEqual(m.step, .lastAdmin)
        XCTAssertTrue(outcomes.isEmpty)
    }

    func testRefusalsReadAsSentencesNeverRawCodes() {
        XCTAssertEqual(AccountDeletionModel.refusal(.rejected(status: 422, code: nil)), .message("kernel.deleteAccount.wrongCode"))
        XCTAssertEqual(AccountDeletionModel.refusal(.rejected(status: 409, code: "WORKSPACE_BUSY")), .message("native.account.busy"))
        XCTAssertEqual(AccountDeletionModel.refusal(.rejected(status: 409, code: "OPERATOR_ORG")), .message("native.account.operatorOrg"))
        XCTAssertEqual(
            AccountDeletionModel.refusal(.rejected(status: 503, code: "WORKSPACE_CLOSE_UNAVAILABLE")),
            .message("native.account.closeUnavailable"))
        XCTAssertEqual(AccountDeletionModel.refusal(.rateLimited(retryAfterSeconds: 60)), .message("kernel.deleteAccount.tooManyAttempts"))
        XCTAssertEqual(
            AccountDeletionModel.refusal(.rateLimited(retryAfterSeconds: nil, code: "STEP_UP_CODES_EXHAUSTED")),
            .message("native.account.tooManyWrongToday"), "the day's ceiling says tomorrow, not an hour")
        XCTAssertEqual(
            AccountDeletionModel.refusal(.rejected(status: 422, code: "STEP_UP_CODE_VOIDED")), .message("kernel.deleteAccount.tooManyWrong"))
        XCTAssertEqual(
            AccountDeletionModel.sendErrorKey(.rateLimited(retryAfterSeconds: nil, code: "STEP_UP_CODES_EXHAUSTED")),
            "native.account.tooManyWrongToday")
        XCTAssertEqual(AccountDeletionModel.refusal(.server), .message("kernel.deleteAccount.failed"))
        XCTAssertEqual(AccountDeletionModel.refusal(.rejected(status: 409, code: "NOT_SOLE_MEMBER")), .notSoleMember)
    }

    func testWrongCodeKeepsTheScreenAndSaysSo() async {
        deleter.accountResult = .failure(.rejected(status: 422, code: nil))
        let m = model()
        await m.sendCode()
        m.code = "000000"
        await m.delete()
        XCTAssertEqual(m.errorKey, "kernel.deleteAccount.wrongCode")
        XCTAssertEqual(m.step, .code)
        XCTAssertTrue(outcomes.isEmpty)
    }

    func testOfflineRefusesWithoutCallingTheServer() async {
        offline = true
        let m = model()
        await m.sendCode()
        XCTAssertEqual(m.errorKey, "native.account.offline")
        XCTAssertEqual(deleter.sent, 0)
        XCTAssertEqual(m.step, .intro)
    }

    func testTermsAndPrivacyOpenTheRealPagesInTheAppLanguage() {
        XCTAssertEqual(ProductLinks.terms(language: "en").absoluteString, "https://liaison.sh/terms")
        XCTAssertEqual(ProductLinks.terms(language: "fr").absoluteString, "https://liaison.sh/fr/terms")
        XCTAssertEqual(ProductLinks.privacy(language: "fr").absoluteString, "https://liaison.sh/fr/privacy")
    }
}

@MainActor
final class YouAppModelTests: XCTestCase {
    private var store: FakeServerStore!
    private var model: AppModel!
    private var system: FakePushSystem!
    private var receipts: FakeReceiptCredentials!

    override func setUp() async throws {
        store = FakeServerStore()
        system = FakePushSystem()
        receipts = FakeReceiptCredentials()
        let push = PushCoordinator(system: system, receipts: receipts, defaults: freshDefaults())
        model = AppModel(servers: store, cloud: FakeCloudSignIn(), push: push)
    }

    private func row(_ id: String) -> AttentionRow {
        AttentionRow(id: id, summary: "Row \(id)", app: "tickets", kind: "ticket", occurredAt: nil, urgency: 0, link: nil)
    }

    func testSwitchingToAnotherSignedInServerShowsItsTabs() {
        let a = store.signedIn("acme.example.com")
        let b = store.signedIn("beta.example.com")
        store.setCurrent(a.address)
        model.start()
        XCTAssertEqual(model.current, a.address)
        model.switchServer(to: b.address)
        XCTAssertEqual(model.phase, .signedIn)
        XCTAssertEqual(model.current, b.address)
        XCTAssertEqual(model.selectedTab, .home)
    }

    func testASwitchShowsNoRowOfThePreviousServer() {
        let a = store.signedIn("acme.example.com")
        a.cachedAttentionRows = Rows(rows: [row("a1")], fromCache: true)
        a.attentionResult = .success(Rows(rows: [row("a1")], fromCache: false))
        a.profileResult = .failure(.offline)
        let b = store.signedIn("beta.example.com")
        b.profileResult = .failure(.offline)
        b.attentionResult = .failure(.offline)
        store.setCurrent(a.address)
        model.start()
        XCTAssertEqual(model.attention.rows.map(\.id), ["a1"])
        a.openRealtime()
        model.switchServer(to: b.address)
        XCTAssertTrue(model.attention.rows.isEmpty, "none of acme's rows on beta")
        XCTAssertNil(model.profile)
        XCTAssertFalse(a.isRealtimeOpen, "the previous server's socket closed")
    }

    func testAddingAServerClosesTheCurrentSocket() {
        let a = store.signedIn("acme.example.com")
        model.start()
        a.openRealtime()
        model.chooseAnotherServer()
        XCTAssertEqual(model.phase, .onboarding)
        XCTAssertFalse(a.isRealtimeOpen)
        XCTAssertTrue(model.onboarding.canCancel)
    }

    func testSwitchingToASignedOutServerOpensItsSignInWithAWayBack() {
        let a = store.signedIn("acme.example.com")
        let other = store.parse("gamma.example.com")!
        store.add(other, name: nil)
        store.setCurrent(a.address)
        model.start()
        model.switchServer(to: other)
        XCTAssertEqual(model.phase, .onboarding)
        XCTAssertTrue(model.onboarding.canCancel)
    }

    func testDeletionLeavesTheServerAndKeepsANotice() {
        let a = store.signedIn("acme.example.com")
        model.start()
        a.hasSession = false
        model.accountDeleted(.accountDeleted)
        XCTAssertEqual(model.phase, .onboarding)
        XCTAssertEqual(model.deletionNotice?.host, "acme.example.com")
        XCTAssertEqual(model.deletionNotice?.outcome, .accountDeleted)
        XCTAssertNil(model.profile, "nothing of the workspace stays on screen")
    }

    /// P2Y-2 / P2Y-11: after a deletion this device unregisters its push with the receipt
    /// credential, THEN forgets that credential, its queued receipts and the server's
    /// delivered notifications; the other server's credential stays.
    func testDeletionUnregistersPushBeforeWipingThatServersLocalData() async {
        let a = store.signedIn("acme.liaison.sh")
        a.cachedAttentionRows = Rows(rows: [row("a1")], fromCache: true)
        a.profileResult = .failure(.offline)
        a.attentionResult = .failure(.offline)
        a.threadsResult = .failure(.offline)
        let b = store.signedIn("beta.example.com")
        store.setCurrent(a.address)
        _ = receipts.setCredential(.init(credential: "lnr_a", deviceId: "d-a"), for: a.address.origin)
        _ = receipts.setCredential(.init(credential: "lnr_b", deviceId: "d-b"), for: b.address.origin)
        model.start()
        XCTAssertFalse(model.attention.rows.isEmpty)
        a.hasSession = false
        model.accountDeleted(.workspaceClosed(deleteAfter: "2026-12-30T10:00:00Z"))
        await model.deletionCleanup?.value
        XCTAssertTrue(a.calls.contains("unregisterPush"), "the closed workspace keeps its push rows: unregister them")
        XCTAssertNil(receipts.stored[a.address.origin], "acme's receipt credential is gone")
        XCTAssertNotNil(receipts.stored[b.address.origin], "beta's stays")
        XCTAssertEqual(receipts.clearedQueues, [a.address.origin])
        XCTAssertEqual(system.removedDelivered, [a.address.origin])
        XCTAssertTrue(model.attention.rows.isEmpty)
        XCTAssertTrue(model.threads.rows.isEmpty)
        XCTAssertNil(model.profile)
        XCTAssertEqual(model.phase, .onboarding)
    }

    /// P2Y-9: a delete whose answer was lost, then the session check ends the session:
    /// the deletion notice shows (not a bare sign-out).
    func testALostDeleteAnswerReadsAsDeletedWhenTheSessionTurnsOutGone() {
        let a = store.signedIn("acme.example.com")
        model.start()
        model.checkUnconfirmedDeletion()
        a.endSessionRemotely()
        XCTAssertEqual(model.deletionNotice?.host, "acme.example.com")
        XCTAssertEqual(model.phase, .onboarding)
    }

    /// The bundled list is the one the guard checks (core LicencesGuardTest: every klib the
    /// framework links, every Swift package the app links); here: it ships, iOS-only.
    func testLicencesShipInTheAppWithTheFrameworksTransitiveComponents() throws {
        let licences = try Licences.load()
        for name in ["Ktor", "SQLDelight", "SQLiter", "atomicfu", "kotlinx-io", "Stately", "SKIE"] {
            XCTAssertTrue(licences.contains { $0.name == name }, name)
        }
        XCTAssertFalse(licences.contains { $0.name == "OkHttp" }, "Android-only components stay off the iOS list")
        XCTAssertTrue(licences.allSatisfy { $0.url.hasPrefix("https://") })
    }
}
