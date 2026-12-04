// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// A Liaison Cloud workspace the email belongs to (shown only after the code is verified).
struct CloudWorkspace: Identifiable, Hashable, Sendable {
    var id: String { slug }
    let slug: String
    let host: String
    let name: String
}

struct CloudCodeRequest: Equatable, Sendable {
    let requestId: String
    let resendAfterSeconds: Int
}

struct CloudVerified: Equatable, Sendable {
    let workspaces: [CloudWorkspace]
    let selectToken: String
}

/// A one-time sign-in token for one user on one cell, redeemed at that cell's
/// `POST /api/auth/magic-link/verify` with the PKCE verifier (S12).
struct CloudSelection: Equatable, Sendable {
    let host: String
    let challengeId: String
    let token: String
}

enum CloudSignInError: Error, Equatable, Sendable {
    case offline
    case wrongCode
    /// The code or request is spent (expired, used, too many tries): send a new code.
    case codeExpired
    case rateLimited(retryAfterSeconds: Int?)
    /// No device proof was accepted and the security check did not finish.
    case checkNotFinished
    case refused
}

/// Liaison Cloud's email-first sign-in through Control (the site worker on liaison.sh):
/// one email code, then the workspace list, then a token for the chosen workspace.
/// The live one is the core's client ([CoreCloudSignIn]); tests and stub launches fake it.
@MainActor
protocol CloudSignIn: AnyObject {
    func requestCode(email: String, codeChallenge: String, locale: String) async throws(CloudSignInError) -> CloudCodeRequest
    func verify(requestId: String, email: String, code: String) async throws(CloudSignInError) -> CloudVerified
    func select(requestId: String, selectToken: String, slug: String) async throws(CloudSignInError) -> CloudSelection
}

/// [CloudSignIn] on the Kotlin core's client (the one both apps run): the wire shapes,
/// the proof ladder (App Attest, then the Turnstile check) and the error mapping live there.
@MainActor
final class CoreCloudSignIn: CloudSignIn {
    private let client: LiaisonCore.ControlCloudSignIn

    init(site: String = "https://liaison.sh", attestation: DeviceAttestation, deviceId: String) {
        client = LiaisonCore.ControlCloudSignIn(site: site, platform: .ios, attestation: attestation, deviceId: Self.deviceIdProvider(deviceId))
    }

    /// The core calls this from its own coroutine thread while it builds the signed payload.
    /// A closure written inside this @MainActor class would inherit main-actor isolation and
    /// trap there (Swift 6 executor check, "Continue with email" crashed the app); one made in
    /// a nonisolated function is free to run on any thread.
    nonisolated static func deviceIdProvider(_ deviceId: String) -> @Sendable () -> String {
        { deviceId }
    }

    func requestCode(email: String, codeChallenge: String, locale: String) async throws(CloudSignInError) -> CloudCodeRequest {
        do {
            let sent = try await client.requestCode(email: email, codeChallenge: codeChallenge, locale: locale)
            return CloudCodeRequest(requestId: sent.requestId, resendAfterSeconds: Int(sent.resendAfterSeconds))
        } catch {
            throw Self.failure(error)
        }
    }

    func verify(requestId: String, email: String, code: String) async throws(CloudSignInError) -> CloudVerified {
        do {
            let verified = try await client.verifyCode(requestId: requestId, email: email, code: code)
            return CloudVerified(
                workspaces: verified.workspaces.map { CloudWorkspace(slug: $0.slug, host: $0.host, name: $0.name) },
                selectToken: verified.selectToken)
        } catch {
            throw Self.failure(error)
        }
    }

    func select(requestId: String, selectToken: String, slug: String) async throws(CloudSignInError) -> CloudSelection {
        do {
            let token = try await client.select(requestId: requestId, selectToken: selectToken, slug: slug)
            return CloudSelection(host: token.host, challengeId: token.challengeId, token: token.token)
        } catch {
            throw Self.failure(error)
        }
    }

    static func failure(_ error: Error) -> CloudSignInError {
        guard let e = (error as NSError).userInfo["KotlinException"] as? CloudSignInException else { return .offline }
        switch onEnum(of: e) {
        case .offline, .unavailable: return .offline
        case .wrongCode: return .wrongCode
        case .newCodeNeeded: return .codeExpired
        case .rateLimited(let r): return .rateLimited(retryAfterSeconds: r.retryAfterSeconds.map { Int(truncating: $0) })
        case .checkNotFinished: return .checkNotFinished
        case .refused: return .refused
        }
    }
}

/// The Cloud site of this build (S12): https://liaison.sh, or the https site a test build
/// names with the LIAISON_CLOUD_SITE build setting (Info.plist LiaisonCloudSite), as the
/// Android build's -Pliaison.cloudSite. Anything but an https origin falls back to liaison.sh.
enum CloudSite {
    static let production = "https://liaison.sh"

    static func resolve(_ raw: String?) -> String {
        var site = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard site.hasPrefix("https://"), site.count > "https://".count, !site.contains("$(") else { return production }
        while site.hasSuffix("/") { site.removeLast() }
        return site
    }
}
