// SPDX-License-Identifier: FSL-1.1-ALv2
import CryptoKit
import DeviceCheck
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// A Secure Enclave stand-in: records what it signed, fails as told.
private final class FakeAppAttest: AppAttestPlatform, @unchecked Sendable {
    var isSupported = true
    var generated = 0
    var attested: [(String, Data)] = []
    var asserted: [(String, Data)] = []
    var assertionError: Error?

    func generateKey() async throws -> String {
        generated += 1
        return "key-\(generated)"
    }

    func attestKey(_ keyId: String, clientDataHash: Data) async throws -> Data {
        attested.append((keyId, clientDataHash))
        return Data("att-\(keyId)".utf8)
    }

    func generateAssertion(_ keyId: String, clientDataHash: Data) async throws -> Data {
        if let assertionError { throw assertionError }
        asserted.append((keyId, clientDataHash))
        return Data("asr-\(keyId)".utf8)
    }
}

/// App Attest, the Turnstile return and the core error mapping of the Cloud sign-in (S12, P2A-6).
final class CloudSignInTests: XCTestCase {
    private var defaults: UserDefaults!

    override func setUp() {
        defaults = UserDefaults(suiteName: "cloud-sign-in-tests")
        defaults.removePersistentDomain(forName: "cloud-sign-in-tests")
    }

    func testPkceIsTheCoresSha256Pair() {
        // base64url(SHA-256(verifier)) without padding, computed independently (Python hashlib).
        XCTAssertEqual(Pkce.companion.challengeOf(verifier: "dBjftJeZ4CVP-mJ92K9yJ3_MuLb8XSQoTeRFDvPTnwI"), "NbjXgO2VIfMyqD0Ak8V3-DNCxTbUt3xX3VWlahhLJUE")
        let pair = Pkce.companion.create()
        XCTAssertEqual(pair.verifier.count, 43)
        XCTAssertEqual(Pkce.companion.challengeOf(verifier: pair.verifier), pair.challenge)
    }

    func testTheFirstSendAttestsTheKeyOverThePayloadThenAsserts() async {
        let keys = AppAttestKeys(defaults: defaults)
        let platform = FakeAppAttest()
        let prover = AppAttestProver(keys: keys, platform: platform)
        let payload = #"{"op":"signin.request","ts":1}"#
        let first = await prover.proof(payload: payload, afterRefusal: false)
        let key = try? XCTUnwrap(first as? DeviceProof.AppAttestKey)
        XCTAssertEqual(key?.keyId, "key-1")
        XCTAssertEqual(key?.attestation, Data("att-key-1".utf8).base64EncodedString())
        XCTAssertEqual(platform.attested.first?.1, Data(SHA256.hash(data: Data(payload.utf8))), "clientDataHash = SHA-256 of the payload text")
        AppleDeviceAttestation.settle(first!, accepted: true, keys: keys)
        let second = await prover.proof(payload: payload, afterRefusal: false)
        XCTAssertEqual((second as? DeviceProof.AppAttestAssertion)?.keyId, "key-1")
        XCTAssertEqual(platform.generated, 1)
    }

    func testARefusalAttestsAFreshKey() async {
        let keys = AppAttestKeys(defaults: defaults)
        let platform = FakeAppAttest()
        let prover = AppAttestProver(keys: keys, platform: platform)
        let first = await prover.proof(payload: "p", afterRefusal: false)!
        AppleDeviceAttestation.settle(first, accepted: true, keys: keys)
        let assertion = await prover.proof(payload: "p", afterRefusal: false)!
        AppleDeviceAttestation.settle(assertion, accepted: false, keys: keys)
        let retry = await prover.proof(payload: "p", afterRefusal: true)
        XCTAssertEqual((retry as? DeviceProof.AppAttestKey)?.keyId, "key-2")
    }

    func testAnInvalidKeyIsReplacedOnce() async {
        let keys = AppAttestKeys(defaults: defaults)
        keys.store("gone")
        keys.markAttested("gone")
        let platform = FakeAppAttest()
        platform.assertionError = DCError(.invalidKey)
        let proof = await AppAttestProver(keys: keys, platform: platform).proof(payload: "p", afterRefusal: false)
        XCTAssertEqual((proof as? DeviceProof.AppAttestKey)?.keyId, "key-1")
    }

    func testNoAppAttestMeansNoPlatformProof() async {
        let platform = FakeAppAttest()
        platform.isSupported = false
        let proof = await AppAttestProver(keys: AppAttestKeys(defaults: defaults), platform: platform).proof(payload: "p", afterRefusal: false)
        XCTAssertNil(proof, "the simulator falls back to the Turnstile check")
    }

    @MainActor
    func testTheTurnstileReturnMustCarryThisChecksState() {
        let state = TurnstileCheck.newState()!
        XCTAssertTrue((43...128).contains(state.count))
        XCTAssertEqual(TurnstileCheck.token(from: URL(string: "liaison://challenge?token=tok&state=\(state)"), state: state), "tok")
        XCTAssertNil(TurnstileCheck.token(from: URL(string: "liaison://challenge?token=tok&state=other"), state: state))
        XCTAssertNil(TurnstileCheck.token(from: URL(string: "liaison://challenge?token=tok"), state: state))
        XCTAssertNil(TurnstileCheck.token(from: URL(string: "liaison://thread/t1?token=tok&state=\(state)"), state: state))
        XCTAssertNil(TurnstileCheck.token(from: URL(string: "liaison://challenge?token=&state=\(state)"), state: state))
        XCTAssertNil(TurnstileCheck.token(from: nil, state: state))
        let url = TurnstileCheck.checkURL(site: "https://liaison.sh", locale: "fr", state: state)
        XCTAssertEqual(url?.absoluteString, "https://liaison.sh/native-check/?lang=fr&state=\(state)")
    }

    func testARefusedFreshKeyRestsAppAttestForADay() async {
        // P2S-4: a site that refuses every fresh key gets one attestKey a day, not one per send.
        let box = TestClock(Date(timeIntervalSince1970: 1_800_000_000))
        let start = box.now
        let keys = AppAttestKeys(defaults: defaults, now: { box.now })
        let platform = FakeAppAttest()
        let prover = AppAttestProver(keys: keys, platform: platform)
        let fresh = await prover.proof(payload: "p", afterRefusal: false)!
        XCTAssertTrue(fresh is DeviceProof.AppAttestKey)
        AppleDeviceAttestation.settle(fresh, accepted: false, keys: keys)
        let retry = await prover.proof(payload: "p", afterRefusal: true)
        XCTAssertNil(retry, "the same send falls back to the Turnstile check")
        box.now = start + AppAttestKeys.refusedKeyBackoff - 1
        let later = await prover.proof(payload: "p", afterRefusal: false)
        XCTAssertNil(later)
        XCTAssertEqual(platform.attested.count, 1, "no attestKey while resting")
        box.now = start + AppAttestKeys.refusedKeyBackoff + 1
        let nextDay = await prover.proof(payload: "p", afterRefusal: false)
        XCTAssertTrue(nextDay is DeviceProof.AppAttestKey)
        AppleDeviceAttestation.settle(nextDay!, accepted: true, keys: keys)
        XCTAssertFalse(keys.resting)
    }

    func testARefusedAssertionStillAttestsAFreshKeyOnce() async {
        let keys = AppAttestKeys(defaults: defaults)
        let platform = FakeAppAttest()
        let prover = AppAttestProver(keys: keys, platform: platform)
        let first = await prover.proof(payload: "p", afterRefusal: false)!
        AppleDeviceAttestation.settle(first, accepted: true, keys: keys)
        let assertion = await prover.proof(payload: "p", afterRefusal: false)!
        AppleDeviceAttestation.settle(assertion, accepted: false, keys: keys)
        XCTAssertFalse(keys.resting, "only a refused fresh key rests App Attest")
        let fresh = await prover.proof(payload: "p", afterRefusal: true)
        XCTAssertTrue(fresh is DeviceProof.AppAttestKey)
    }

    @MainActor
    func testNoSystemRandomnessMeansNoCheck() {
        // P2S-9: a failed SecRandomCopyBytes never yields the constant all-zero state.
        XCTAssertNil(TurnstileCheck.newState(random: { _ in errSecAllocate }))
        XCTAssertNotNil(TurnstileCheck.newState())
        XCTAssertNotEqual(TurnstileCheck.newState(), TurnstileCheck.newState())
    }

    func testAContinuationIsResumedOnceOnly() async {
        // P2S-10: a failed start then a late handler call resumes once, never twice (a crash).
        let value: String? = await withCheckedContinuation { continuation in
            let once = ResumeOnce<String?>(continuation)
            once.resume(nil)
            once.resume("late")
        }
        XCTAssertNil(value)
    }

    @MainActor
    func testCoreRefusalsMapToTheScreensLines() {
        func mapped(_ e: CloudSignInException) -> CloudSignInError {
            CoreCloudSignIn.failure(NSError(domain: "KotlinException", code: 0, userInfo: ["KotlinException": e]))
        }
        XCTAssertEqual(mapped(CloudSignInException.WrongCode(attemptsLeft: nil)), .wrongCode)
        XCTAssertEqual(mapped(CloudSignInException.NewCodeNeeded()), .codeExpired)
        XCTAssertEqual(mapped(CloudSignInException.CheckNotFinished()), .checkNotFinished)
        XCTAssertEqual(mapped(CloudSignInException.Unavailable()), .offline)
        XCTAssertEqual(mapped(CloudSignInException.Refused(code: "x")), .refused)
        XCTAssertEqual(OnboardingModel.notice(for: CloudSignInError.codeExpired), .codeExpired)
        XCTAssertEqual(OnboardingModel.notice(for: CloudSignInError.checkNotFinished), .checkNotFinished)
    }

    /// The core reads the device id on its own thread: the provider must not be main-actor
    /// isolated (it trapped with EXC_BREAKPOINT in _dispatch_assert_queue_fail on a send).
    func testTheDeviceIdProviderRunsOffTheMainActor() async {
        let provider = CoreCloudSignIn.deviceIdProvider("device-1")
        let read = await Task.detached { provider() }.value
        XCTAssertEqual(read, "device-1")
    }

    /// A test build can point the Cloud calls at a walk site (Android: -Pliaison.cloudSite);
    /// a store build, with the setting empty or unexpanded, always calls liaison.sh.
    func testTheCloudSiteIsLiaisonShUnlessABuildNamesAnHttpsSite() {
        XCTAssertEqual(CloudSite.resolve(nil), "https://liaison.sh")
        XCTAssertEqual(CloudSite.resolve(""), "https://liaison.sh")
        XCTAssertEqual(CloudSite.resolve("$(LIAISON_CLOUD_SITE)"), "https://liaison.sh")
        XCTAssertEqual(CloudSite.resolve("http://site.example.test"), "https://liaison.sh")
        XCTAssertEqual(CloudSite.resolve("https://"), "https://liaison.sh")
        XCTAssertEqual(CloudSite.resolve(" https://site.walk.example.test/ "), "https://site.walk.example.test")
        let built = Bundle.main.object(forInfoDictionaryKey: "LiaisonCloudSite") as? String
        XCTAssertNotNil(built, "Info.plist carries LiaisonCloudSite")
    }
}

private final class TestClock: @unchecked Sendable {
    var now: Date
    init(_ now: Date) { self.now = now }
}

/// Control as the onboarding sees it: code sends answer in turn; the token may name another host.
@MainActor
private final class ScriptedCloud: Liaison.CloudSignIn {
    var sends: [Result<CloudCodeRequest, CloudSignInError>]
    var tokenHost: String?
    private(set) var challenges: [String] = []
    let workspace = Liaison.CloudWorkspace(slug: "acme", host: "acme.liaison.sh", name: "Acme")

    init(sends: [Result<CloudCodeRequest, CloudSignInError>], tokenHost: String? = nil) {
        self.sends = sends
        self.tokenHost = tokenHost
    }

    func requestCode(email: String, codeChallenge: String, locale: String) async throws(CloudSignInError) -> CloudCodeRequest {
        let answer = try sends.removeFirst().get()
        challenges.append(codeChallenge)
        return answer
    }

    func verify(requestId: String, email: String, code: String) async throws(CloudSignInError) -> Liaison.CloudVerified {
        Liaison.CloudVerified(workspaces: [workspace], selectToken: "s-\(requestId)")
    }

    func select(requestId: String, selectToken: String, slug: String) async throws(CloudSignInError) -> CloudSelection {
        CloudSelection(host: tokenHost ?? workspace.host, challengeId: "c-\(requestId)", token: "t-\(requestId)")
    }
}

/// The Cloud onboarding's PKCE pair per code and the picked workspace's token (P2S-1, -2, -7).
@MainActor
final class CloudOnboardingTests: XCTestCase {
    private func model(_ cloud: ScriptedCloud) -> (AppModel, FakeServerStore) {
        let store = FakeServerStore()
        let app = AppModel(servers: store, cloud: cloud)
        app.start()
        app.onboarding.email = "ada@acme.com"
        return (app, store)
    }

    func testAFailedResendKeepsTheFirstCodesPair() async {
        let cloud = ScriptedCloud(sends: [.success(.init(requestId: "r1", resendAfterSeconds: 0)), .failure(.rateLimited(retryAfterSeconds: 60))])
        let (app, _) = model(cloud)
        await app.onboarding.submitCloudEmail()
        await app.onboarding.resendCloudCode()
        XCTAssertEqual(app.onboarding.notice, .tooManyAttempts)
        XCTAssertEqual(app.onboarding.pendingChallenge, cloud.challenges.single, "the verifier still matches the code that went out")
        app.onboarding.code = "123456"
        await app.onboarding.submitCloudCode()
        XCTAssertEqual(app.phase, .signedIn)
    }

    func testAResentCodeGoesWithAFreshPair() async {
        let cloud = ScriptedCloud(sends: [.success(.init(requestId: "r1", resendAfterSeconds: 0)), .success(.init(requestId: "r2", resendAfterSeconds: 0))])
        let (app, store) = model(cloud)
        await app.onboarding.submitCloudEmail()
        await app.onboarding.resendCloudCode()
        XCTAssertEqual(cloud.challenges.count, 2)
        XCTAssertNotEqual(cloud.challenges[0], cloud.challenges[1], "no challenge on two code requests")
        XCTAssertEqual(app.onboarding.pendingChallenge, cloud.challenges[1])
        app.onboarding.code = "123456"
        await app.onboarding.submitCloudCode()
        XCTAssertEqual(store.fake(store.parse("acme.liaison.sh")!).calls.last, "redeem:c-r2:t-r2:verifier")
    }

    func testATokenForAnotherWorkspaceIsNotRedeemed() async {
        let cloud = ScriptedCloud(sends: [.success(.init(requestId: "r1", resendAfterSeconds: 0))], tokenHost: "beta.liaison.sh")
        let (app, store) = model(cloud)
        await app.onboarding.submitCloudEmail()
        app.onboarding.code = "123456"
        await app.onboarding.submitCloudCode()
        XCTAssertEqual(app.onboarding.notice, .didNotWork)
        XCTAssertNotEqual(app.phase, .signedIn)
        XCTAssertFalse(store.fake(store.parse("beta.liaison.sh")!).calls.contains { $0.hasPrefix("redeem") })
    }

    func testAKnownAndAnUnknownEmailLeadToTheSameScreen() async {
        // The app adds nothing of its own (Control's uniformity is its own API test).
        var screens: [[OnboardingStep]] = []
        for email in ["ada@acme.com", "nobody@nowhere.test"] {
            let cloud = ScriptedCloud(sends: [.success(.init(requestId: "r1", resendAfterSeconds: 60))])
            let (app, _) = model(cloud)
            app.onboarding.email = email
            await app.onboarding.submitCloudEmail()
            XCTAssertNil(app.onboarding.notice)
            screens.append(app.onboarding.path)
        }
        XCTAssertEqual(screens[0], screens[1])
    }
}

private extension Array {
    var single: Element? { count == 1 ? first : nil }
}
