// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// Waits (briefly) for the model's own tasks to land.
@MainActor
func eventually(_ timeout: TimeInterval = 2, _ condition: () -> Bool) async -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if condition() { return true }
        try? await Task.sleep(for: .milliseconds(10))
    }
    return condition()
}

@MainActor
final class AppModelTests: XCTestCase {
    private var store: FakeServerStore!
    private var cloud: FakeCloudSignIn!
    private var model: AppModel!

    override func setUp() async throws {
        store = FakeServerStore()
        cloud = FakeCloudSignIn()
        model = AppModel(servers: store, cloud: cloud)
    }

    private func address(_ host: String) -> ServerAddress { store.parse(host)! }

    // ---- launch --------------------------------------------------------------------

    func testSignedOutLaunchShowsOnboardingWithCloudFirst() {
        model.start()
        XCTAssertEqual(model.phase, .onboarding)
        XCTAssertEqual(model.onboarding.root, .cloud)
        XCTAssertEqual(model.onboarding.path, [])
        XCTAssertFalse(model.onboarding.canCancel)
    }

    func testSignedInLaunchShowsTabsWithCachedRowsThenFresh() async {
        let client = store.signedIn("acme.example.com")
        client.cachedThreadRows = Rows(rows: [ThreadRow(id: "t1", title: "Cached")], fromCache: true)
        client.threadsResult = .success(Rows(rows: [ThreadRow(id: "t2", title: "Fresh")], fromCache: false))
        model.start()
        XCTAssertEqual(model.phase, .signedIn)
        XCTAssertEqual(model.threads.rows.map(\.id), ["t1"], "cached rows show at once")
        XCTAssertTrue(model.threads.fromCache)
        let fresh = await eventually { self.model.threads.rows.map(\.id) == ["t2"] }
        XCTAssertTrue(fresh)
        XCTAssertEqual(model.profile?.name, "Elodie Vasseur")
        XCTAssertTrue(client.isRealtimeOpen, "realtime opens once the profile bound the user")
    }

    func testKnownServerWithoutSessionGoesStraightToItsSignIn() {
        store.add(address("acme.example.com"), name: nil)
        model.start()
        XCTAssertEqual(model.phase, .onboarding)
        XCTAssertEqual(model.onboarding.root, .address)
        XCTAssertEqual(model.onboarding.path, [.signIn])
        XCTAssertEqual(model.onboarding.server?.host, "acme.example.com")
    }

    // ---- self-hosted sign-in -------------------------------------------------------

    func testSelfHostedPasswordSignInLandsInTheTabs() async {
        model.start()
        let onboarding = model.onboarding
        onboarding.useSelfHosted()
        XCTAssertEqual(onboarding.root, .address)
        onboarding.addressInput = "liaison.example.com"
        await onboarding.submitAddress()
        XCTAssertEqual(onboarding.path, [.signIn])
        XCTAssertEqual(store.servers.map(\.host), ["liaison.example.com"], "saved once it answered")
        onboarding.email = "Elodie@Example.com "
        onboarding.showPassword()
        XCTAssertEqual(onboarding.path, [.signIn, .password], "password is one tap from the email screen")
        onboarding.password = "secret"
        await onboarding.submitPassword()
        XCTAssertEqual(model.phase, .signedIn)
        XCTAssertEqual(model.current?.host, "liaison.example.com")
        XCTAssertEqual(store.fake(address("liaison.example.com")).calls.last, "password:elodie@example.com")
    }

    func testAPastedInvitationLinkOpensItsJoinPageAndWaitsOnThatServersSignIn() async {
        model.start()
        let onboarding = model.onboarding
        onboarding.useSelfHosted()
        let token = "invite-token-for-tests-0000"
        onboarding.addressInput = "https://liaison.example.com/register?token=\(token)"
        await onboarding.submitAddress()
        XCTAssertEqual(onboarding.path, [.signIn], "the new member signs in here once the account exists")
        XCTAssertEqual(onboarding.server?.host, "liaison.example.com")
        XCTAssertEqual(onboarding.joinPage?.absoluteString, "https://liaison.example.com/register?token=\(token)")
        onboarding.joinPageOpened()
        XCTAssertNil(onboarding.joinPage)
    }

    func testEmailCodeThenTotpStep() async {
        model.start()
        let onboarding = model.onboarding
        onboarding.useSelfHosted()
        onboarding.addressInput = "liaison.example.com"
        await onboarding.submitAddress()
        let client = store.fake(address("liaison.example.com"))
        client.codeResult = .success(.totp(challengeToken: "tt"))
        onboarding.email = "elodie@example.com"
        await onboarding.submitEmail()
        XCTAssertEqual(onboarding.path, [.signIn, .code])
        onboarding.code = "123456"
        await onboarding.submitCode()
        XCTAssertEqual(onboarding.path, [.signIn, .code, .totp])
        XCTAssertEqual(model.phase, .onboarding, "no session before the second factor")
        onboarding.totpCode = "654321"
        await onboarding.submitTotp()
        XCTAssertEqual(client.calls.last, "totp:tt:654321:-")
        XCTAssertEqual(model.phase, .signedIn)
    }

    /// At the TOTP step after an email code (P8-F35).
    private func atTotpStep() async -> (OnboardingModel, FakeServerClient) {
        model.start()
        let onboarding = model.onboarding
        onboarding.useSelfHosted()
        onboarding.addressInput = "liaison.example.com"
        await onboarding.submitAddress()
        let client = store.fake(address("liaison.example.com"))
        client.codeResult = .success(.totp(challengeToken: "tt"))
        onboarding.email = "elodie@example.com"
        await onboarding.submitEmail()
        onboarding.code = "123456"
        await onboarding.submitCode()
        XCTAssertEqual(onboarding.path, [.signIn, .code, .totp])
        return (onboarding, client)
    }

    func testTotpLockoutGoesBackWithTheWaitInMinutes() async {
        let (onboarding, client) = await atTotpStep()
        client.totpResult = .failure(.rateLimited(retryAfterSeconds: 3525, code: "TOTP_LOCKED"))
        onboarding.totpCode = "000000"
        await onboarding.submitTotp()
        XCTAssertEqual(onboarding.path, [.signIn, .code], "the spent challenge cannot be retried")
        XCTAssertEqual(onboarding.notice, .tooManyAttempts)
        XCTAssertEqual(onboarding.retryAfterSeconds, 3525)
        XCTAssertEqual(RetryDelayText.text(seconds: 3525), SharedText.format("kernel.retryDelay.minutes", "59"))
    }

    func testSpentTotpChallengeGoesBack() async {
        let (onboarding, client) = await atTotpStep()
        client.totpResult = .failure(.rejected(status: 401, code: "TOTP_CHALLENGE_EXPIRED"))
        onboarding.totpCode = "000000"
        await onboarding.submitTotp()
        XCTAssertEqual(onboarding.path, [.signIn, .code])
        XCTAssertEqual(onboarding.notice, .signInExpired)
    }

    func testTheDaysWrongCodesTurnToARecoveryCode() async {
        let (onboarding, client) = await atTotpStep()
        client.totpResult = .failure(.rateLimited(retryAfterSeconds: nil, code: "TOTP_CODES_EXHAUSTED"))
        onboarding.totpCode = "000000"
        await onboarding.submitTotp()
        XCTAssertEqual(onboarding.path, [.signIn, .code, .totp])
        XCTAssertTrue(onboarding.useRecoveryCode)
        XCTAssertEqual(onboarding.notice, .totpCodesExhausted)
    }

    func testWrongCodeSaysSoAndStays() async {
        model.start()
        let onboarding = model.onboarding
        onboarding.useSelfHosted()
        onboarding.addressInput = "liaison.example.com"
        await onboarding.submitAddress()
        store.fake(address("liaison.example.com")).codeResult = .failure(.rejected(status: 400, code: "INVALID_CODE"))
        onboarding.email = "elodie@example.com"
        await onboarding.submitEmail()
        onboarding.code = "000000"
        await onboarding.submitCode()
        XCTAssertEqual(onboarding.notice, .didNotWork)
        XCTAssertEqual(model.phase, .onboarding)
    }

    func testInvalidAndUnreachableAddressesAreNeverSaved() async {
        model.start()
        let onboarding = model.onboarding
        onboarding.useSelfHosted()
        onboarding.addressInput = "not an address"
        await onboarding.submitAddress()
        XCTAssertEqual(onboarding.notice, .addressInvalid)
        store.failures["down.example.com"] = .offline
        onboarding.addressInput = "down.example.com"
        await onboarding.submitAddress()
        XCTAssertEqual(onboarding.notice, .addressUnreachable)
        XCTAssertEqual(onboarding.path, [])
        XCTAssertTrue(store.servers.isEmpty)
    }

    func testHandoffConfirmAsksBeforeAnySession() async {
        model.start()
        let onboarding = model.onboarding
        onboarding.useSelfHosted()
        onboarding.addressInput = "liaison.example.com"
        await onboarding.submitAddress()
        let client = store.fake(address("liaison.example.com"))
        client.codeResult = .success(.confirm(workspaceName: "Acme", workspaceSlug: "acme", accountEmail: "e@example.com", accountName: "E"))
        onboarding.email = "e@example.com"
        await onboarding.submitEmail()
        onboarding.code = "123456"
        await onboarding.submitCode()
        XCTAssertEqual(onboarding.path.last, .confirmAccount)
        XCTAssertEqual(onboarding.confirmation?.workspaceName, "Acme")
        client.codeResult = .success(.session)
        await onboarding.confirmAccount()
        XCTAssertEqual(client.calls.last, "verifyCode:123456:true")
        XCTAssertEqual(model.phase, .signedIn)
    }

    // ---- Liaison Cloud -------------------------------------------------------------

    func testCloudEmailFirstOneCodeThenPickAWorkspace() async {
        model.start()
        let onboarding = model.onboarding
        onboarding.email = "elodie@acme.com"
        await onboarding.submitCloudEmail()
        XCTAssertEqual(onboarding.path, [.cloudCode])
        XCTAssertTrue(onboarding.workspaces.isEmpty, "no workspace list before the code is verified")
        XCTAssertEqual(cloud.challenges.first?.count, 43, "a PKCE S256 challenge goes to Control")
        onboarding.code = "123456"
        await onboarding.submitCloudCode()
        XCTAssertEqual(onboarding.path, [.cloudCode, .cloudWorkspaces])
        XCTAssertEqual(onboarding.workspaces.map(\.slug), ["acme", "acme-labs"])
        await onboarding.pick(onboarding.workspaces[1])
        XCTAssertEqual(cloud.challenges.count, 1, "no second code to choose")
        XCTAssertEqual(cloud.selected, ["acme-labs"])
        XCTAssertEqual(model.phase, .signedIn)
        XCTAssertEqual(model.current?.host, "acme-labs.liaison.sh")
        XCTAssertEqual(store.fake(address("acme-labs.liaison.sh")).calls.last, "redeem:c1:t1:verifier")
    }

    func testCloudWithOneWorkspaceSignsInDirectly() async {
        cloud.workspaces = [CloudWorkspace(slug: "solo", host: "solo.liaison.sh", name: "Solo")]
        model.start()
        model.onboarding.email = "a@solo.com"
        await model.onboarding.submitCloudEmail()
        model.onboarding.code = "123456"
        await model.onboarding.submitCloudCode()
        XCTAssertEqual(model.phase, .signedIn)
        XCTAssertEqual(model.current?.host, "solo.liaison.sh")
    }

    // ---- gates ---------------------------------------------------------------------

    func test426FromTheServerShowsUpdateRequired() async {
        let client = store.signedIn("acme.example.com")
        client.profileResult = .failure(.clientUpdateRequired(minimum: "2.1.0"))
        model.start()
        let gated = await eventually { self.model.phase == .clientUpdateRequired(minimum: "2.1.0") }
        XCTAssertTrue(gated)
        XCTAssertFalse(client.isRealtimeOpen)
    }

    func test426DuringOnboardingShowsUpdateRequired() async {
        store.failures["old.example.com"] = .clientUpdateRequired(minimum: "2.0.0")
        model.start()
        model.onboarding.useSelfHosted()
        model.onboarding.addressInput = "old.example.com"
        await model.onboarding.submitAddress()
        XCTAssertEqual(model.phase, .clientUpdateRequired(minimum: "2.0.0"))
    }

    func testServerTooOldShowsServerUpdateRequiredNamingTheHost() async {
        store.failures["legacy.example.com"] = .serverUpdateRequired
        model.start()
        model.onboarding.useSelfHosted()
        model.onboarding.addressInput = "legacy.example.com"
        await model.onboarding.submitAddress()
        XCTAssertEqual(model.phase, .serverUpdateRequired(host: "legacy.example.com"))
        model.chooseAnotherServer()
        XCTAssertEqual(model.phase, .onboarding)
    }

    func testASuspendedWorkspaceShowsTheSuspendedScreenThenRetryReopensTheTabs() async {
        let client = store.signedIn("acme.example.com")
        let until = Date().addingTimeInterval(86_400 * 30)
        client.suspension = OrgSuspensionInfo(contact: "billing@example.com", adminUntil: until)
        client.attentionResult = .failure(.orgSuspended)
        model.start()
        let gated = await eventually { self.model.phase == .orgSuspended(OrgSuspensionInfo(contact: "billing@example.com", adminUntil: until)) }
        XCTAssertTrue(gated, "the suspended screen with the contact the server sent")
        XCTAssertTrue(client.hasSession, "a suspension is not a sign-out")
        client.attentionResult = .success(Rows(rows: [], fromCache: false))
        model.retrySuspended()
        XCTAssertEqual(model.phase, .signedIn)
        XCTAssertEqual(client.suspensionCleared, 1)
    }

    func testTheExportDateShowsOnlyForAnAdminWhileItIsAhead() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        XCTAssertNotNil(OrgSuspensionInfo.make(accessUntil: "2099-01-10T00:00:00.000Z", contact: nil, admin: true, now: now).adminUntil)
        XCTAssertNil(OrgSuspensionInfo.make(accessUntil: "2099-01-10T00:00:00.000Z", contact: nil, admin: false, now: now).adminUntil, "a member never sees it")
        XCTAssertNil(OrgSuspensionInfo.make(accessUntil: "2020-01-10T00:00:00Z", contact: nil, admin: true, now: now).adminUntil, "closed: the window is over")
        XCTAssertNil(OrgSuspensionInfo.make(accessUntil: nil, contact: "b@x.com", admin: true, now: now).adminUntil)
    }

    // ---- offline -------------------------------------------------------------------

    func testAServerThatDoesNotAnswerWhileOnlineNamesTheWorkspace() async {
        let client = store.signedIn("acme.example.com")
        client.profileResult = .failure(.offline)
        client.attentionResult = .failure(.offline)
        client.threadsResult = .failure(.offline)
        model.start()
        let offline = await eventually { self.model.isOffline }
        XCTAssertTrue(offline)
        XCTAssertEqual(model.unreachableHost, "acme.example.com", "online but not answering: Can't reach your workspace")
        model.setOnline(false)
        XCTAssertNil(model.unreachableHost, "no network at all is plain offline")
    }

    func testOfflineShowsTheBannerAndKeepsCachedRows() async {
        let client = store.signedIn("acme.example.com")
        client.cachedAttentionRows = Rows(rows: [AttentionRow(id: "a1", summary: "Cached", app: "kernel", kind: "mention", occurredAt: nil, urgency: 1, link: nil)], fromCache: true)
        client.profileResult = .failure(.offline)
        client.attentionResult = .failure(.offline)
        client.threadsResult = .failure(.offline)
        model.start()
        let offline = await eventually { self.model.isOffline }
        XCTAssertTrue(offline)
        XCTAssertEqual(model.attention.rows.map(\.id), ["a1"], "the cached rows stay on screen")
        XCTAssertEqual(model.phase, .signedIn)
        client.profileResult = .success(Profile(id: "u1", name: "E", email: "e@x.com", orgId: "o", avatarUrl: nil))
        client.attentionResult = .success(Rows(rows: [], fromCache: false))
        client.threadsResult = .success(Rows(rows: [], fromCache: false))
        model.setOnline(true)
        XCTAssertFalse(model.isOffline)
        XCTAssertTrue(client.online)
    }

    func testNetworkLossSetsOfflineOnEveryServer() {
        let client = store.signedIn("acme.example.com")
        model.start()
        model.setOnline(false)
        XCTAssertTrue(model.isOffline)
        XCTAssertFalse(client.online)
    }

    // ---- sign out, session end, lifecycle ------------------------------------------

    func testSignOutEndsTheSessionAndReturnsToSignIn() async {
        let client = store.signedIn("acme.example.com")
        model.start()
        await model.signOut()
        XCTAssertTrue(client.signedOut)
        XCTAssertEqual(model.phase, .onboarding)
        XCTAssertNil(model.profile)
        XCTAssertEqual(model.onboarding.path, [.signIn])
        XCTAssertEqual(model.onboarding.server?.host, "acme.example.com")
    }

    /// CALI-1: sign-out leaves a call on that server before the session is revoked (its
    /// leave and last chunk need the session); the core ending a session leaves it too.
    func testSignOutLeavesTheCallOnThatServerBeforeRevoking() async {
        let client = store.signedIn("acme.example.com")
        let engine = StubCallEngine(calls: [StubCalls.call(people: 2, server: client.address.origin)])
        let calls = CallsController(engine: engine, server: StubCallServer())
        calls.microphoneAllowed = { true }
        engine.onChange = { [weak calls] in calls?.engineChanged() }
        calls.engineChanged()
        model.calls = calls
        model.start()
        var signedOutAtLeave: Bool?
        engine.onEndWait = { signedOutAtLeave = client.signedOut }
        await model.signOut()
        XCTAssertEqual(signedOutAtLeave, false, "left while the session still worked")
        XCTAssertTrue(client.signedOut)
        XCTAssertNil(calls.call)
    }

    func testASessionTheCoreEndsLeavesItsCall() async {
        let client = store.signedIn("acme.example.com")
        let engine = StubCallEngine(calls: [StubCalls.call(people: 2, server: client.address.origin)])
        let calls = CallsController(engine: engine, server: StubCallServer())
        calls.microphoneAllowed = { true }
        engine.onChange = { [weak calls] in calls?.engineChanged() }
        calls.engineChanged()
        model.calls = calls
        model.start()
        client.endSessionRemotely()
        XCTAssertEqual(engine.log, ["end call-1"])
    }

    func testSessionEndedByTheCoreReturnsToSignIn() async {
        let client = store.signedIn("acme.example.com")
        model.start()
        client.endSessionRemotely()
        XCTAssertEqual(model.phase, .onboarding)
    }

    func testRealtimeClosesAfterTheBackgroundAndReopensWhenActive() async {
        let client = store.signedIn("acme.example.com")
        model.backgroundCloseDelay = .milliseconds(30)
        model.start()
        _ = await eventually { client.isRealtimeOpen }
        model.scenePhaseChanged(active: false)
        XCTAssertTrue(client.isRealtimeOpen, "a short trip to the background keeps the socket")
        let closed = await eventually { !client.isRealtimeOpen }
        XCTAssertTrue(closed)
        model.scenePhaseChanged(active: true)
        XCTAssertTrue(client.isRealtimeOpen)
    }

    func testComingBackBeforeTheDelayKeepsTheSocket() async {
        let client = store.signedIn("acme.example.com")
        model.backgroundCloseDelay = .milliseconds(80)
        model.start()
        _ = await eventually { client.isRealtimeOpen }
        model.scenePhaseChanged(active: false)
        model.scenePhaseChanged(active: true)
        try? await Task.sleep(for: .milliseconds(150))
        XCTAssertTrue(client.isRealtimeOpen)
    }

    // ---- app lock ------------------------------------------------------------------

    func testAppLockAsksBeforeTurningOnAndLocksInTheBackground() async {
        let defaults = UserDefaults(suiteName: "liaison.tests.lock")!
        defaults.removePersistentDomain(forName: "liaison.tests.lock")
        let auth = FakeAuthenticator()
        let lock = AppLock(defaults: defaults, authenticator: auth)
        XCTAssertFalse(lock.isLocked)
        auth.answer = false
        await lock.setEnabled(true)
        XCTAssertFalse(lock.isEnabled, "a failed Face ID does not turn the lock on")
        auth.answer = true
        await lock.setEnabled(true)
        XCTAssertTrue(lock.isEnabled)
        await lock.activityChanged(.background)
        XCTAssertTrue(lock.isLocked)
        auth.answer = false
        await lock.unlock()
        XCTAssertTrue(lock.isLocked)
        XCTAssertTrue(lock.failed)
        auth.answer = true
        await lock.unlock()
        XCTAssertFalse(lock.isLocked)
        XCTAssertTrue(AppLock(defaults: defaults, authenticator: auth).isLocked, "a cold start with the lock on starts locked")
    }
}
