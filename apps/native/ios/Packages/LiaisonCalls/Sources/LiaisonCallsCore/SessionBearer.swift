// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// Helpers for a host that keeps its own bearer (the Example host, tests): a JWT's
/// expiry, the refresh call and its answer (apps/api auth/routes.ts). A host with a
/// session layer of its own (the native app's core) implements `CallsSessionProvider`
/// with it instead. A call made with the phone locked needs the stored refresh token
/// to be readable then: keep it in the keychain with
/// `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` (R1-P6).
public enum SessionBearer: Sendable {
    /// An app origin on the server's allowlist (`LIAISON_APP_ORIGINS`, default
    /// `capacitor://localhost,...`): auth answers to it carry the refresh token in
    /// the body instead of a cookie (apps/api lib/response.ts).
    public static let defaultAppOrigin = "capacitor://localhost"
    /// Below this much life left, a bearer is not used for a call request.
    public static let minimumLife: TimeInterval = 30

    /// `exp` of a JWT, without verifying it (the server does).
    public static func expiry(ofJWT token: String) -> Date? {
        let parts = token.split(separator: ".")
        guard parts.count == 3 else { return nil }
        var b64 = parts[1].replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while b64.count % 4 != 0 { b64 += "=" }
        guard let data = Data(base64Encoded: b64),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let exp = obj["exp"] as? Double else { return nil }
        return Date(timeIntervalSince1970: exp)
    }

    /// Good for a call request now.
    public static func isUsable(_ token: String?, now: Date = Date()) -> Bool {
        guard let token, let exp = expiry(ofJWT: token) else { return false }
        return exp.timeIntervalSince(now) > minimumLife
    }

    public static func refreshRequest(server: String, refreshToken: String, origin: String = defaultAppOrigin,
                                      userAgent: String? = nil) -> URLRequest {
        var r = URLRequest(url: URL(string: server + "/api/auth/refresh")!)
        r.httpMethod = "POST"
        r.timeoutInterval = 20
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.setValue(origin, forHTTPHeaderField: "Origin")
        r.setValue(refreshToken, forHTTPHeaderField: "X-Liaison-Refresh")
        if let userAgent, !userAgent.isEmpty { r.setValue(userAgent, forHTTPHeaderField: "User-Agent") }
        r.httpBody = Data("{}".utf8)
        return r
    }

    /// `POST /api/auth/login {email, password}` (a host without its own sign-in: the Example).
    public static func loginRequest(server: String, email: String, password: String,
                                    origin: String = defaultAppOrigin) -> URLRequest {
        var r = URLRequest(url: URL(string: server + "/api/auth/login")!)
        r.httpMethod = "POST"
        r.timeoutInterval = 20
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.setValue(origin, forHTTPHeaderField: "Origin")
        r.httpBody = try? JSONSerialization.data(withJSONObject: ["email": email, "password": password])
        return r
    }

    public struct Tokens: Equatable, Sendable {
        public let accessToken: String
        public let refreshToken: String
    }

    /// `{data:{accessToken, refreshToken}}` (auth/routes.ts respondWithTokens).
    public static func parseRefresh(_ data: Data) -> Tokens? {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let d = obj["data"] as? [String: Any],
              let a = d["accessToken"] as? String, !a.isEmpty,
              let r = d["refreshToken"] as? String, !r.isEmpty else { return nil }
        return Tokens(accessToken: a, refreshToken: r)
    }
}
