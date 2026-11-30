// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// Findings of the P2 close walk at the model level (P2W-7, -8, -9, -10, -12, -17).
@MainActor
final class P2WalkTests: XCTestCase {
    private func address(_ origin: String, host: String) -> ServerAddress {
        ServerAddress(origin: origin, host: host, isLiaisonCloud: false)
    }

    func testTheLabelKeepsANonDefaultPort() {
        XCTAssertEqual(address("http://localhost:3900", host: "localhost").label, "localhost:3900")
        XCTAssertEqual(address("http://localhost:3901", host: "localhost").label, "localhost:3901")
        XCTAssertEqual(address("https://liaison.example.com", host: "liaison.example.com").label, "liaison.example.com")
        XCTAssertEqual(address("https://liaison.example.com:8443", host: "liaison.example.com").label, "liaison.example.com:8443")
    }

    func testBackFromASignInPrefillsAnAddressThatConnectsAgain() {
        let onboarding = OnboardingModel(servers: FakeServerStore(), cloud: FakeCloudSignIn())
        onboarding.reset(for: address("http://localhost:3900", host: "localhost"))
        XCTAssertEqual(onboarding.addressInput, "http://localhost:3900", "scheme and port kept: plain http to this machine")
        onboarding.reset(for: address("https://liaison.example.com:8443", host: "liaison.example.com"))
        XCTAssertEqual(onboarding.addressInput, "liaison.example.com:8443")
        onboarding.reset(for: address("https://liaison.example.com", host: "liaison.example.com"))
        XCTAssertEqual(onboarding.addressInput, "liaison.example.com")
    }

    func testSwitchingToARecoveryCodeClearsTheWrongCodeNotice() {
        let onboarding = OnboardingModel(servers: FakeServerStore(), cloud: FakeCloudSignIn())
        onboarding.totpCode = "000000"
        onboarding.notice = .didNotWork
        onboarding.toggleRecoveryCode()
        XCTAssertTrue(onboarding.useRecoveryCode)
        XCTAssertEqual(onboarding.totpCode, "")
        XCTAssertNil(onboarding.notice, "the empty recovery field says nothing about the other code")
    }

    func testAfterTheDeletionNoEmailIsLeftOnTheSignIn() {
        let store = FakeServerStore()
        store.signedIn("acme.example.com")
        let model = AppModel(servers: store, cloud: FakeCloudSignIn())
        model.start()
        XCTAssertEqual(model.phase, .signedIn)
        model.onboarding.email = "elodie@resonantaudiolabs.example"
        model.accountDeleted(.accountDeleted)
        XCTAssertEqual(model.phase, .onboarding)
        XCTAssertEqual(model.onboarding.email, "", "nothing of the deleted account on screen")
        XCTAssertNotNil(model.deletionNotice)
    }

    func testAppLockWithoutAPasscodeNeitherPromptsNorTurnsOn() async {
        let auth = FakeAuthenticator()
        auth.available = false
        let lock = AppLock(defaults: freshDefaults(), authenticator: auth)
        XCTAssertFalse(lock.isAvailable)
        await lock.setEnabled(true)
        XCTAssertFalse(lock.isEnabled)
        XCTAssertEqual(auth.asked, 0, "no prompt that cannot succeed")
        auth.available = true
        XCTAssertTrue(lock.isAvailable, "a passcode set since counts at once")
    }

    func testAnAddressBreaksAnywhereWithoutAHyphenAndReadsAsWritten() {
        XCTAssertEqual(BreakableText.breakable("a.b"), "a\u{200B}.\u{200B}b")
        XCTAssertEqual(BreakableText.breakable("x"), "x")
        XCTAssertEqual(BreakableText.breakable("local").replacingOccurrences(of: "\u{200B}", with: ""), "local")
    }
}
