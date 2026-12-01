// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// What a VoIP push carries (apps/api push/sender.ts `apnsRingBody`):
/// `{aps:{}, type:"call_ring", callId, threadId, callerName, expiresAt, server}`.
///
/// Apple ends an app's VoIP pushes when one arrives without a call reported to
/// CallKit, so a payload that does not parse still has to ring: `parse` answers
/// `.unusable` with whatever caller name it found, and the caller reports that
/// call and ends it at once (`CXCallEndedReason.failed`).
public struct RingPayload: Equatable, Sendable {
    public let callId: String
    public let threadId: String
    public let callerName: String
    public let expiresAt: Date
    /// The server's origin (`https://host[:port]`), where the call lives.
    public let server: String

    public init(callId: String, threadId: String, callerName: String, expiresAt: Date, server: String) {
        self.callId = callId
        self.threadId = threadId
        self.callerName = callerName
        self.expiresAt = expiresAt
        self.server = server
    }

    public enum Parsed: Equatable, Sendable {
        case ring(RingPayload)
        /// Not a ring this app can join; it is reported and ended at once.
        case unusable(reason: String, callerName: String)
    }

    public static func parse(_ payload: [AnyHashable: Any]) -> Parsed {
        let caller = (payload["callerName"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "Liaison"
        guard (payload["type"] as? String) == "call_ring" else {
            return .unusable(reason: "not_a_ring", callerName: caller)
        }
        guard let callId = payload["callId"] as? String, isUUID(callId) else {
            return .unusable(reason: "bad_call_id", callerName: caller)
        }
        guard let threadId = payload["threadId"] as? String, isUUID(threadId) else {
            return .unusable(reason: "bad_thread_id", callerName: caller)
        }
        guard let rawExpiry = payload["expiresAt"] as? String, let expiresAt = parseISODate(rawExpiry) else {
            return .unusable(reason: "bad_expiry", callerName: caller)
        }
        guard let rawServer = payload["server"] as? String, let server = serverOrigin(rawServer) else {
            return .unusable(reason: "bad_server", callerName: caller)
        }
        return .ring(RingPayload(callId: callId.lowercased(), threadId: threadId.lowercased(),
                                 callerName: caller, expiresAt: expiresAt, server: server))
    }

    /// `https://host[:port]` of a server address; plain http only for a
    /// loopback or `.local` host (a developer's machine, the simulator).
    public static func serverOrigin(_ raw: String) -> String? {
        guard let url = URL(string: raw.trimmingCharacters(in: .whitespaces)),
              let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased(), !host.isEmpty else { return nil }
        let local = host == "localhost" || host == "127.0.0.1" || host == "::1" || host.hasSuffix(".local")
        guard scheme == "https" || (scheme == "http" && local) else { return nil }
        let port = url.port.map { ":\($0)" } ?? ""
        return "\(scheme)://\(host)\(port)"
    }

    static func isUUID(_ s: String) -> Bool { UUID(uuidString: s) != nil }

    static func parseISODate(_ s: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: s)
    }
}

/// A ring for a call the engine already holds (a second push, or a member rung into a call
/// they are in). A VoIP push must still be reported to CallKit: iOS ends an app that does
/// not, and stops delivering its VoIP pushes. A ring the host reported needs nothing.
public enum DuplicateRing {
    public static func mustReport(source: String) -> Bool { source == "pushkit" }
}
