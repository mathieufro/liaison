// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// The calls API this plugin speaks (apps/api calls/routes.ts, push/routes.ts),
/// as requests and decoders, so the shapes are tested without a network.
public enum CallsApi: Sendable {
    public struct CallView: Decodable, Equatable, Sendable {
        public let id: String
        public let threadId: String
        public let status: String
        public let transcription: Bool
        public let startedAt: String?
    }

    /// What start and join answer (service.ts `JoinGrant`).
    public struct JoinGrant: Decodable, Equatable, Sendable {
        public let call: CallView
        public let token: String
        public let url: String
        public let identity: String
        public let serverNowMs: Int64
        public let leaveToken: String
    }

    /// `GET /api/calls/:id/ring`.
    public struct RingState: Decodable, Equatable, Sendable {
        public let state: String
        public let expiresAt: String
        public let callStatus: String
    }

    struct Envelope<T: Decodable>: Decodable { let data: T }

    public static func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        try JSONDecoder().decode(Envelope<T>.self, from: data).data
    }

    /// The device id pattern the server accepts (calls/tokens.ts DEVICE_ID_PATTERN).
    public static func isValidDeviceId(_ s: String) -> Bool {
        !s.isEmpty && s.count <= 64 && s.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }
    }

    /// A fresh device id: `ios-` and 24 random hex digits.
    public static func newDeviceId() -> String {
        "ios-" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(24)
    }

    public static func json(_ method: String, _ server: String, _ path: String, body: [String: Any]?,
                            bearer: String?) -> URLRequest {
        var r = URLRequest(url: URL(string: server + "/api" + path)!)
        r.httpMethod = method
        r.timeoutInterval = 20
        if let bearer { r.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization") }
        if let body {
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])
        }
        return r
    }

    public static func start(_ server: String, threadId: String, deviceId: String, ring: [String], bearer: String) -> URLRequest {
        var body: [String: Any] = ["deviceId": deviceId]
        if !ring.isEmpty { body["ring"] = ring }
        return json("POST", server, "/threads/\(threadId)/calls", body: body, bearer: bearer)
    }

    public static func join(_ server: String, callId: String, deviceId: String, bearer: String) -> URLRequest {
        json("POST", server, "/calls/\(callId)/join", body: ["deviceId": deviceId], bearer: bearer)
    }

    public static func decline(_ server: String, callId: String, bearer: String) -> URLRequest {
        json("POST", server, "/calls/\(callId)/decline", body: [:], bearer: bearer)
    }

    /// `finalSeq`: the last seq this device gave out, -1 when none (D17).
    public static func leave(_ server: String, callId: String, deviceId: String, finalSeq: Int, bearer: String) -> URLRequest {
        json("POST", server, "/calls/\(callId)/leave", body: ["deviceId": deviceId, "finalSeq": max(-1, finalSeq)], bearer: bearer)
    }

    public static func ring(_ server: String, callId: String, bearer: String) -> URLRequest {
        json("GET", server, "/calls/\(callId)/ring", body: nil, bearer: bearer)
    }

    /// What `POST /api/push/tokens` answers: the row id (an alert row's id is the
    /// pair a VoIP registration names) and the receipt bearer (null for voip).
    public struct RegisteredToken: Decodable, Equatable, Sendable {
        public let id: String
        public let receiptCredential: String?
    }

    /// The APNs alert token (`kind: "alert"`), registered before the VoIP token:
    /// its row id is the pair the VoIP registration must name (D34).
    public static func registerAlert(_ server: String, token: String, environment: String, app: String? = nil,
                                     bearer: String) -> URLRequest {
        var body: [String: Any] = ["platform": "ios", "token": token, "kind": "alert", "environment": environment]
        if let app { body["app"] = app }
        return json("POST", server, "/push/tokens", body: body, bearer: bearer)
    }

    /// The PushKit token (D20, D34): `kind: "voip"`, paired with this phone's
    /// alert row so signing out drops both; `app` names the client ("native").
    /// The server refuses an unpaired VoIP token (422), so without a valid
    /// pair id there is no request (nil).
    public static func registerVoip(_ server: String, token: String, environment: String, pairedTokenId: String,
                                    app: String? = nil, bearer: String) -> URLRequest? {
        guard UUID(uuidString: pairedTokenId) != nil else { return nil }
        var body: [String: Any] = ["platform": "ios", "token": token, "kind": "voip", "environment": environment,
                                   "pairedTokenId": pairedTokenId.lowercased()]
        if let app { body["app"] = app }
        return json("POST", server, "/push/tokens", body: body, bearer: bearer)
    }

    public static func unregisterVoip(_ server: String, token: String, bearer: String) -> URLRequest {
        json("DELETE", server, "/push/tokens", body: ["platform": "ios", "token": token], bearer: bearer)
    }
}

/// Milliseconds to add to this phone's clock to read the server's (apps/web
/// calls/clock.ts, the same formula).
public enum ClockOffset: Sendable {
    public static func offset(sentAtMs: Int64, receivedAtMs: Int64, serverNowMs: Int64) -> Int64 {
        let rtt = max(0, receivedAtMs - sentAtMs)
        return serverNowMs + rtt / 2 - receivedAtMs
    }
}
