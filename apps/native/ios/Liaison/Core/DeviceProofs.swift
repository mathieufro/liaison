// SPDX-License-Identifier: FSL-1.1-ALv2
import AuthenticationServices
import CryptoKit
import DeviceCheck
import Foundation
@preconcurrency import LiaisonCore
import UIKit

/// The iOS proof for the Cloud code send (S12, S13): App Attest over the exact payload
/// text (clientDataHash = SHA-256 of its UTF-8 bytes), its key attested once and asserted
/// after, and the Turnstile check in an `ASWebAuthenticationSession` where App Attest is
/// unavailable (simulator, unsupported device) or refused.
final class AppleDeviceAttestation: NSObject, DeviceAttestation, @unchecked Sendable {
    private let site: String
    private let keys: AppAttestKeys

    init(site: String = "https://liaison.sh", defaults: UserDefaults = .standard) {
        self.site = site
        keys = AppAttestKeys(defaults: defaults)
    }

    // SKIE exports the core's suspend requirements under `__` names; Swift's async form
    // satisfies them (the core awaits the answer).
    func __platformProof(payload: String, afterRefusal: Bool) async throws -> DeviceProof? {
        await AppAttestProver(keys: keys).proof(payload: payload, afterRefusal: afterRefusal)
    }

    func __humanCheck(locale: String) async throws -> String? {
        await TurnstileCheck.run(site: site, locale: locale)
    }

    func proofSettled(proof: DeviceProof, accepted: Bool) {
        Self.settle(proof, accepted: accepted, keys: keys)
    }

    /// Called by the core only on the site's answer about the proof itself: a 2xx (accepted)
    /// or an attestation refusal; a 429 or 5xx leaves the key as it was (P2S-3).
    static func settle(_ proof: DeviceProof, accepted: Bool, keys: AppAttestKeys) {
        if !accepted {
            // Unknown to the site (a reinstall, a refused key): the next send attests a fresh one.
            if proof is DeviceProof.AppAttestKey || proof is DeviceProof.AppAttestAssertion { keys.forget() }
            // A refused fresh key: no new attestation for a while, the Turnstile check instead
            // (Apple throttles attestKey; P2S-4).
            if proof is DeviceProof.AppAttestKey { keys.freshKeyRefused() }
        } else if let attested = proof as? DeviceProof.AppAttestKey {
            keys.markAttested(attested.keyId)
        }
    }
}

/// This install's App Attest key id and whether the site holds it (not a secret: the key
/// itself never leaves the Secure Enclave). UserDefaults, so a reinstall starts fresh.
final class AppAttestKeys: @unchecked Sendable {
    /// How long App Attest rests after the site refused a fresh key (P2S-4).
    static let refusedKeyBackoff: TimeInterval = 24 * 60 * 60

    private let defaults: UserDefaults
    private let now: @Sendable () -> Date
    private let lock = NSLock()
    private static let keyIdKey = "liaison.appAttest.keyId"
    private static let attestedKey = "liaison.appAttest.attested"
    private static let refusedAtKey = "liaison.appAttest.freshKeyRefusedAt"

    init(defaults: UserDefaults, now: @escaping @Sendable () -> Date = { Date() }) {
        self.defaults = defaults
        self.now = now
    }

    /// True while a refused fresh key's backoff runs: no attestation, the caller falls back.
    var resting: Bool {
        lock.withLock {
            guard let at = defaults.object(forKey: Self.refusedAtKey) as? Date else { return false }
            let elapsed = now().timeIntervalSince(at)
            // A clock set back (elapsed < 0) does not extend the rest forever.
            return elapsed >= 0 && elapsed < Self.refusedKeyBackoff
        }
    }

    func freshKeyRefused() {
        lock.withLock { defaults.set(now(), forKey: Self.refusedAtKey) }
    }

    var current: (keyId: String, attested: Bool)? {
        lock.withLock {
            guard let id = defaults.string(forKey: Self.keyIdKey) else { return nil }
            return (id, defaults.string(forKey: Self.attestedKey) == id)
        }
    }

    func store(_ keyId: String) {
        lock.withLock {
            defaults.set(keyId, forKey: Self.keyIdKey)
            defaults.removeObject(forKey: Self.attestedKey)
        }
    }

    func markAttested(_ keyId: String) {
        lock.withLock {
            if defaults.string(forKey: Self.keyIdKey) == keyId {
                defaults.set(keyId, forKey: Self.attestedKey)
                defaults.removeObject(forKey: Self.refusedAtKey)
            }
        }
    }

    func forget() {
        lock.withLock {
            defaults.removeObject(forKey: Self.keyIdKey)
            defaults.removeObject(forKey: Self.attestedKey)
        }
    }
}

/// The platform side of App Attest, behind a seam so tests run without the Secure Enclave.
protocol AppAttestPlatform: Sendable {
    var isSupported: Bool { get }
    func generateKey() async throws -> String
    func attestKey(_ keyId: String, clientDataHash: Data) async throws -> Data
    func generateAssertion(_ keyId: String, clientDataHash: Data) async throws -> Data
}

struct SystemAppAttest: AppAttestPlatform {
    var isSupported: Bool { DCAppAttestService.shared.isSupported }
    func generateKey() async throws -> String { try await DCAppAttestService.shared.generateKey() }
    func attestKey(_ keyId: String, clientDataHash: Data) async throws -> Data {
        try await DCAppAttestService.shared.attestKey(keyId, clientDataHash: clientDataHash)
    }
    func generateAssertion(_ keyId: String, clientDataHash: Data) async throws -> Data {
        try await DCAppAttestService.shared.generateAssertion(keyId, clientDataHash: clientDataHash)
    }
}

struct AppAttestProver {
    let keys: AppAttestKeys
    var platform: AppAttestPlatform = SystemAppAttest()

    /// nil: no App Attest here (simulator, unsupported, the service failed): the caller
    /// falls back to the Turnstile check.
    func proof(payload: String, afterRefusal: Bool) async -> DeviceProof? {
        guard platform.isSupported, !keys.resting else { return nil }
        if afterRefusal { keys.forget() }
        let hash = Data(SHA256.hash(data: Data(payload.utf8)))
        for _ in 0..<2 {
            do {
                if keys.current == nil { keys.store(try await platform.generateKey()) }
                guard let (keyId, attested) = keys.current else { return nil }
                if attested {
                    let assertion = try await platform.generateAssertion(keyId, clientDataHash: hash)
                    return DeviceProof.AppAttestAssertion(keyId: keyId, assertion: assertion.base64EncodedString())
                }
                let attestation = try await platform.attestKey(keyId, clientDataHash: hash)
                return DeviceProof.AppAttestKey(keyId: keyId, attestation: attestation.base64EncodedString())
            } catch let error as DCError where error.code == .invalidKey || error.code == .invalidInput {
                // The key is gone (a restore onto another device): a fresh one, once.
                keys.forget()
            } catch {
                return nil
            }
        }
        return nil
    }
}

/// The Turnstile check (S13): the Cloud site's check page in an ephemeral
/// `ASWebAuthenticationSession`, whose `liaison://challenge` return the session catches.
/// The return must carry the random state this check put in its URL (P2F-11).
@MainActor
final class TurnstileCheck: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var session: ASWebAuthenticationSession?

    static func run(site: String, locale: String) async -> String? {
        // No system randomness, no check (a constant state would be guessable): "not finished".
        guard let state = newState(),
              let url = checkURL(site: site, locale: locale, state: state) else { return nil }
        let check = TurnstileCheck()
        let token: String? = await withCheckedContinuation { continuation in
            // A session that failed to start may still call its handler: resume once only (P2S-10).
            let once = ResumeOnce(continuation)
            let session = ASWebAuthenticationSession(url: url, callback: .customScheme("liaison")) { callback, _ in
                once.resume(TurnstileCheck.token(from: callback, state: state))
            }
            session.presentationContextProvider = check
            session.prefersEphemeralWebBrowserSession = true
            check.session = session
            if !session.start() { once.resume(nil) }
        }
        check.session = nil
        return token
    }

    static func checkURL(site: String, locale: String, state: String) -> URL? {
        URL(string: "\(site)/native-check/?lang=\(locale == "fr" ? "fr" : "en")&state=\(state)")
    }

    /// The token of `liaison://challenge?token=…&state=…` when the state is this check's; else nil.
    nonisolated static func token(from url: URL?, state: String) -> String? {
        guard let url, url.scheme == "liaison", url.host == "challenge",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              let returned = items.first(where: { $0.name == "state" })?.value,
              Data(returned.utf8) == Data(state.utf8),
              let token = items.first(where: { $0.name == "token" })?.value,
              !token.isEmpty, token.count <= 4096
        else { return nil }
        return token
    }

    /// 32 random bytes, base64url without padding (the page accepts `[A-Za-z0-9_-]{16,128}`);
    /// nil when the system random source fails (P2S-9).
    nonisolated static func newState(
        random: (inout [UInt8]) -> OSStatus = { bytes in
            let count = bytes.count
            return SecRandomCopyBytes(kSecRandomDefault, count, &bytes)
        }
    ) -> String? {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard random(&bytes) == errSecSuccess else { return nil }
        return Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        if let key = scenes.flatMap(\.windows).first(where: \.isKeyWindow) { return key }
        if let scene = scenes.first { return ASPresentationAnchor(windowScene: scene) }
        return ASPresentationAnchor()
    }
}

/// A checked continuation resumed at most once: later calls are dropped, not a crash.
final class ResumeOnce<T: Sendable>: @unchecked Sendable {
    private var continuation: CheckedContinuation<T, Never>?
    private let lock = NSLock()

    init(_ continuation: CheckedContinuation<T, Never>) { self.continuation = continuation }

    func resume(_ value: T) {
        let pending: CheckedContinuation<T, Never>? = lock.withLock {
            defer { continuation = nil }
            return continuation
        }
        pending?.resume(returning: value)
    }
}
