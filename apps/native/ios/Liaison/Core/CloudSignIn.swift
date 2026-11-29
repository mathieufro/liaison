// SPDX-License-Identifier: FSL-1.1-ALv2
import CryptoKit
import Foundation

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
    case rateLimited(retryAfterSeconds: Int?)
    case refused
}

/// Liaison Cloud's email-first sign-in through Control (the site worker on liaison.sh):
/// one email code, then the workspace list, then a token for the chosen workspace.
/// Wire shapes: Control's `/api/native/signin/` routes.
@MainActor
protocol CloudSignIn: AnyObject {
    func requestCode(email: String, codeChallenge: String, locale: String) async throws(CloudSignInError) -> CloudCodeRequest
    func verify(requestId: String, email: String, code: String) async throws(CloudSignInError) -> CloudVerified
    func select(requestId: String, selectToken: String, slug: String) async throws(CloudSignInError) -> CloudSelection
}

/// The PKCE pair of one Cloud sign-in: the app keeps `verifier`, Control gets `challenge`.
struct Pkce: Sendable {
    let verifier: String
    let challenge: String

    static func make() -> Pkce {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        let verifier = base64url(Data(bytes))
        return Pkce(verifier: verifier, challenge: challenge(for: verifier))
    }

    /// base64url(SHA-256(verifier)), no padding: 43 characters.
    static func challenge(for verifier: String) -> String {
        base64url(Data(SHA256.hash(data: Data(verifier.utf8))))
    }

    static func base64url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

/// Control's native sign-in over HTTPS (`https://liaison.sh/api/native/signin/*`).
///
/// The code-sending call carries `{ payload, attestation }`: `payload` is the JSON text
/// with `op`, `ts` and `deviceId`, `attestation` proves the app (App Attest). The App Attest
/// provider is wired in T2.7; until then the request goes without one and Control answers
/// with its unattested refusal, which the screen shows as a refusal.
@MainActor
final class ControlCloudSignIn: CloudSignIn {
    private let base: URL
    private let session: URLSession
    private let deviceId: String

    init(base: URL = URL(string: "https://liaison.sh")!, deviceId: String) {
        self.base = base
        self.deviceId = deviceId
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        session = URLSession(configuration: config)
    }

    func requestCode(email: String, codeChallenge: String, locale: String) async throws(CloudSignInError) -> CloudCodeRequest {
        let payload: [String: Any] = [
            "op": "signin.request", "ts": Int(Date().timeIntervalSince1970), "deviceId": deviceId,
            "email": email, "codeChallenge": codeChallenge, "platform": "ios", "locale": locale,
        ]
        let text = String(data: try encode(payload), encoding: .utf8) ?? "{}"
        let body = try await post("/api/native/signin/request", ["payload": text])
        guard let requestId = body["requestId"] as? String else { throw .refused }
        return CloudCodeRequest(requestId: requestId, resendAfterSeconds: body["resendAfterSeconds"] as? Int ?? 60)
    }

    func verify(requestId: String, email: String, code: String) async throws(CloudSignInError) -> CloudVerified {
        let body = try await post("/api/native/signin/verify", ["requestId": requestId, "email": email, "code": code])
        guard let token = body["selectToken"] as? String, let orgs = body["orgs"] as? [[String: Any]] else { throw .wrongCode }
        let workspaces = orgs.compactMap { o -> CloudWorkspace? in
            guard let slug = o["slug"] as? String, let host = o["host"] as? String else { return nil }
            return CloudWorkspace(slug: slug, host: host, name: o["name"] as? String ?? slug)
        }
        return CloudVerified(workspaces: workspaces, selectToken: token)
    }

    func select(requestId: String, selectToken: String, slug: String) async throws(CloudSignInError) -> CloudSelection {
        let body = try await post("/api/native/signin/select", ["requestId": requestId, "selectToken": selectToken, "slug": slug])
        guard let host = body["host"] as? String, let challengeId = body["challengeId"] as? String,
              let token = body["token"] as? String else { throw .refused }
        return CloudSelection(host: host, challengeId: challengeId, token: token)
    }

    private func encode(_ object: [String: Any]) throws(CloudSignInError) -> Data {
        do { return try JSONSerialization.data(withJSONObject: object) } catch { throw .refused }
    }

    private func post(_ path: String, _ object: [String: Any]) async throws(CloudSignInError) -> [String: Any] {
        var request = URLRequest(url: base.appendingPathComponent(path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try encode(object)
        let data: Data
        let response: URLResponse
        do { (data, response) = try await session.data(for: request) } catch { throw .offline }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        let body = json["data"] as? [String: Any] ?? json
        if status == 429 {
            let retry = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Retry-After").flatMap(Int.init)
            throw .rateLimited(retryAfterSeconds: retry)
        }
        if status >= 500 { throw .offline }
        guard (200..<300).contains(status), body["ok"] as? Bool != false else {
            throw path.hasSuffix("/verify") ? .wrongCode : .refused
        }
        return body
    }
}
