// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// When the app offers notifications, and what it registers (S18).
@MainActor
final class PushPermissionTimingTests: XCTestCase {
    private var system: FakePushSystem!
    private var push: PushCoordinator!
    private var store: FakeServerStore!
    private var model: AppModel!

    override func setUp() async throws {
        system = FakePushSystem()
        push = PushCoordinator(system: system, receipts: FakeReceiptCredentials(), defaults: freshDefaults())
        push.calmDelay = .milliseconds(20)
        store = FakeServerStore()
        model = AppModel(servers: store, cloud: FakeCloudSignIn(), push: push)
    }

    private func inputs(_ change: (inout PushPermissionGate.Inputs) -> Void = { _ in }) -> PushPermissionGate.Inputs {
        var i = PushPermissionGate.Inputs(
            authorization: .notDetermined, signedInOnce: true, dismissed: false, signedIn: true, homeSettled: true, offline: false)
        change(&i)
        return i
    }

    func testTheGateOpensOnlyAtTheCalmMoment() {
        XCTAssertTrue(PushPermissionGate.shouldOffer(inputs()))
        XCTAssertFalse(PushPermissionGate.shouldOffer(inputs { $0.signedInOnce = false }), "never before a first sign-in")
        XCTAssertFalse(PushPermissionGate.shouldOffer(inputs { $0.signedIn = false }), "never on onboarding")
        XCTAssertFalse(PushPermissionGate.shouldOffer(inputs { $0.homeSettled = false }), "never at launch")
        XCTAssertFalse(PushPermissionGate.shouldOffer(inputs { $0.offline = true }))
        XCTAssertFalse(PushPermissionGate.shouldOffer(inputs { $0.dismissed = true }))
        XCTAssertFalse(PushPermissionGate.shouldOffer(inputs { $0.authorization = .denied }))
        XCTAssertFalse(PushPermissionGate.shouldOffer(inputs { $0.authorization = .authorized }))
    }

    func testAFreshLaunchNeverAsksAndOnboardingNeverOffers() async {
        model.start()
        XCTAssertEqual(model.phase, .onboarding)
        try? await Task.sleep(for: .milliseconds(80))
        XCTAssertFalse(push.offerVisible)
        XCTAssertEqual(system.prompts, 0, "no system prompt at launch")
    }

    func testFirstSignInThenHomeSettlesThenTheOfferShowsAfterAPause() async {
        model.start()
        model.onboarding.useSelfHosted()
        model.onboarding.addressInput = "liaison.example.com"
        await model.onboarding.submitAddress()
        model.onboarding.email = "a@example.com"
        model.onboarding.password = "pw"
        model.onboarding.showPassword()
        await model.onboarding.submitPassword()
        XCTAssertEqual(model.phase, .signedIn)
        XCTAssertFalse(push.offerVisible, "not the instant the tabs show")
        let shown = await eventually { self.push.offerVisible }
        XCTAssertTrue(shown, "after Home's first fresh load and a calm pause")
        XCTAssertEqual(system.prompts, 0, "the card asks first; the system prompt waits for Turn on")
    }

    func testRelaunchWhileHomeFailsOfflineDoesNotOffer() async {
        let client = store.signedIn("acme.example.com")
        client.attentionResult = .failure(.offline)
        model.start()
        try? await Task.sleep(for: .milliseconds(120))
        XCTAssertFalse(push.offerVisible)
    }

    func testTurnOnAsksTheSystemOnceAndAsksAPNsForTheToken() async {
        store.signedIn("acme.example.com")
        model.start()
        _ = await eventually { self.push.offerVisible }
        await push.acceptOffer()
        XCTAssertFalse(push.offerVisible)
        XCTAssertEqual(system.prompts, 1)
        XCTAssertEqual(system.remoteRegistrations, 1)
        XCTAssertEqual(push.authorization, .authorized)
        push.homeSettled(offline: false)
        try? await Task.sleep(for: .milliseconds(60))
        XCTAssertFalse(push.offerVisible, "never again once the system answered")
    }

    func testNotNowIsFinal() async {
        store.signedIn("acme.example.com")
        model.start()
        _ = await eventually { self.push.offerVisible }
        push.dismissOffer()
        XCTAssertFalse(push.offerVisible)
        push.homeSettled(offline: false)
        try? await Task.sleep(for: .milliseconds(60))
        XCTAssertFalse(push.offerVisible)
        XCTAssertEqual(system.prompts, 0)
    }

    func testSigningOutBeforeThePauseCancelsTheOffer() async {
        push.calmDelay = .milliseconds(200)
        store.signedIn("acme.example.com")
        model.start()
        _ = await eventually { self.model.attention.loaded && !self.model.attention.fromCache }
        await model.signOut()
        try? await Task.sleep(for: .milliseconds(300))
        XCTAssertFalse(push.offerVisible)
    }

    func testAnAlreadyGrantedLaunchAsksAPNsWithoutAnyPrompt() async {
        system.status = .authorized
        store.signedIn("acme.example.com")
        model.start()
        let asked = await eventually { self.system.remoteRegistrations == 1 }
        XCTAssertTrue(asked)
        XCTAssertEqual(system.prompts, 0)
    }
}

/// The token goes to every signed-in server through the core's registrar (here a fake).
@MainActor
final class PushRegistrationTests: XCTestCase {
    private var system: FakePushSystem!
    private var receipts: FakeReceiptCredentials!
    private var push: PushCoordinator!
    private var store: FakeServerStore!
    private var model: AppModel!

    override func setUp() async throws {
        system = FakePushSystem()
        system.status = .authorized
        receipts = FakeReceiptCredentials()
        push = PushCoordinator(system: system, receipts: receipts, defaults: freshDefaults())
        store = FakeServerStore()
        model = AppModel(servers: store, cloud: FakeCloudSignIn(), push: push)
    }

    func testTheTokenRegistersAsHexWithTheReceiptCredentialHandedToTheExtension() async {
        let client = store.signedIn("acme.example.com")
        model.start()
        await push.didReceiveToken(Data([0x0a, 0xff, 0x01]))
        // Upper case, as 1.0 (Capacitor) registered it: an updated phone lands on 1.0's row.
        XCTAssertEqual(client.pushRegistrations.map(\.token), ["0AFF01"])
        XCTAssertEqual(client.pushRegistrations.map(\.multiServer), [false])
        XCTAssertEqual(receipts.stored["https://acme.example.com"], ReceiptStore.Credential(credential: "lnr_1", deviceId: "dev-1"))
    }

    func testSeveralServersRegisterAsMultiServer() async {
        let a = store.signedIn("acme.example.com")
        let b = store.signedIn("other.example.org")
        model.start()
        await push.didReceiveToken(hex: "abcd")
        XCTAssertEqual(a.pushRegistrations.map(\.multiServer), [true])
        XCTAssertEqual(b.pushRegistrations.map(\.multiServer), [true])
        XCTAssertEqual(Set(receipts.stored.keys), ["https://acme.example.com", "https://other.example.org"])
    }

    func testAServerWithoutSessionIsNotRegistered() async {
        let a = store.signedIn("acme.example.com")
        let b = store.fake(store.parse("gone.example.org")!)
        store.add(b.address, name: nil)
        store.setCurrent(a.address)
        model.start()
        await push.didReceiveToken(hex: "abcd")
        XCTAssertTrue(b.pushRegistrations.isEmpty)
        XCTAssertEqual(a.pushRegistrations.count, 1)
    }

    func testARefusedRegistrationIsKeptAsAFailureAndStoresNothing() async {
        let client = store.signedIn("acme.example.com")
        client.pushResult = .failure(.server)
        model.start()
        await push.didReceiveToken(hex: "abcd")
        XCTAssertEqual(push.lastRegistrationFailure, .server)
        XCTAssertTrue(receipts.stored.isEmpty)
    }

    func testSignInWithAKnownTokenRegistersAtOnce() async {
        model.start()
        await push.didReceiveToken(hex: "abcd")
        model.onboarding.useSelfHosted()
        model.onboarding.addressInput = "liaison.example.com"
        await model.onboarding.submitAddress()
        model.onboarding.email = "a@example.com"
        model.onboarding.password = "pw"
        model.onboarding.showPassword()
        await model.onboarding.submitPassword()
        let client = store.fake(store.parse("liaison.example.com")!)
        let registered = await eventually { client.pushRegistrations.count == 1 }
        XCTAssertTrue(registered)
    }

    /// CALI-4: a first session accepts notifications after signing in: the VoIP token
    /// (paired with the alert row) registers as soon as the alert token did, not at the
    /// next launch.
    func testTheVoIPTokenRegistersRightAfterTheAlertToken() async {
        var voip = 0
        model.registerVoIP = { voip += 1 }
        store.signedIn("acme.example.com")
        model.start()
        try? await Task.sleep(for: .milliseconds(80))
        let before = voip
        await push.acceptOffer()
        await push.didReceiveToken(hex: "abcd")
        XCTAssertEqual(voip, before + 1, "registered with the alert token's row")
    }

    func testSignOutDropsTheCredentialAndTheOtherServerRegistersAlone() async {
        let a = store.signedIn("acme.example.com")
        let b = store.signedIn("other.example.org")
        store.setCurrent(a.address)
        model.start()
        await push.didReceiveToken(hex: "abcd")
        await model.signOut()
        XCTAssertTrue(a.signedOut)
        XCTAssertNil(receipts.stored["https://acme.example.com"])
        XCTAssertEqual(b.pushRegistrations.map(\.multiServer), [true, false], "re-registered with multiServer off")
        XCTAssertTrue(system.badges.isEmpty)
    }

    func testTheLastSignOutClearsTheBadge() async {
        store.signedIn("acme.example.com")
        model.start()
        await push.didReceiveToken(hex: "abcd")
        await model.signOut()
        XCTAssertEqual(system.badges, [0])
        XCTAssertTrue(receipts.stored.isEmpty)
    }

    func testASessionTheServerEndedDropsItsCredential() async {
        let a = store.signedIn("acme.example.com")
        model.start()
        await push.didReceiveToken(hex: "abcd")
        a.endSessionRemotely()
        let dropped = await eventually { self.receipts.stored.isEmpty }
        XCTAssertTrue(dropped)
    }

    func testTheProvisioningProfileNamesTheApnsEnvironment() {
        func profile(_ env: String) -> Data {
            Data(("garbage\u{0}<?xml version=\"1.0\"?><plist version=\"1.0\"><dict><key>Entitlements</key><dict>"
                + "<key>aps-environment</key><string>\(env)</string></dict></dict></plist>trailer").utf8)
        }
        XCTAssertEqual(ApsEnvironment.fromProfile(profile("development")), .sandbox)
        XCTAssertEqual(ApsEnvironment.fromProfile(profile("production")), .production)
        XCTAssertNil(ApsEnvironment.fromProfile(Data("no plist".utf8)))
        XCTAssertEqual(ApsEnvironment.current, .sandbox, "a simulator build is sandbox")
    }
}
