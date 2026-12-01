// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// The app's recent log lines, in memory only (never on disk), for a bug report the user
/// reads in full before sending. Each line is kept with the server it came from: a report
/// to one server carries only that server's lines, and signing out of a server clears
/// them. Sensitive values are removed as each line is kept: bearer and refresh tokens,
/// codes, email addresses, query strings.
final class RecentLogs: @unchecked Sendable {
    static let shared = RecentLogs()
    static let maxLines = 200

    private let lock = NSLock()
    private var byOrigin: [String: [String]] = [:]
    var now: () -> Date = Date.init

    func log(origin: String, level: String, message: String, traceId: String?) {
        let stamp = ISO8601DateFormatter().string(from: now())
        let line = "\(stamp) \(level) \(Self.redact(message))" + (traceId.map { " trace=\($0)" } ?? "")
        lock.lock()
        defer { lock.unlock() }
        var kept = byOrigin[origin] ?? []
        kept.append(line)
        if kept.count > Self.maxLines { kept.removeFirst(kept.count - Self.maxLines) }
        byOrigin[origin] = kept
    }

    /// The lines of `origin` only, oldest first.
    func lines(origin: String) -> [String] {
        lock.lock()
        defer { lock.unlock() }
        return byOrigin[origin] ?? []
    }

    /// Sign-out of `origin` (or a session that ended there): its lines go.
    func clear(origin: String) {
        lock.lock()
        defer { lock.unlock() }
        byOrigin[origin] = nil
    }

    nonisolated(unsafe) private static let rules: [(NSRegularExpression, String)] = [
        (#"(?i)(bearer\s+)[A-Za-z0-9._~+/=-]+"#, "$1[redacted]"),
        (#"(?i)("?(?:access|refresh)_?token"?\s*[:=]\s*"?)[^"\s,}]+"#, "$1[redacted]"),
        (#"(?i)("?(?:password|code|secret|ticket)"?\s*[:=]\s*"?)[^"\s,}]+"#, "$1[redacted]"),
        (#"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"#, "[email]"),
        (#"\?[^\s"]+"#, "?[query]"),
    ].map { (try! NSRegularExpression(pattern: $0.0), $0.1) }

    static func redact(_ text: String) -> String {
        rules.reduce(text) { acc, rule in
            rule.0.stringByReplacingMatches(in: acc, range: NSRange(acc.startIndex..., in: acc), withTemplate: rule.1)
        }
    }
}

/// One server's core logger: the unified log (CoreLogger) plus that server's recent lines.
final class ServerLogger: NSObject, LiaisonCore.Logger, @unchecked Sendable {
    private let origin: String
    private let base: LiaisonCore.Logger

    init(origin: String, base: LiaisonCore.Logger) {
        self.origin = origin
        self.base = base
    }

    func log(level: LogLevel, message: String, traceId: String?) {
        base.log(level: level, message: message, traceId: traceId)
        let name: String
        switch level {
        case .error: name = "ERROR"
        case .warn: name = "WARN"
        case .info: name = "INFO"
        default: name = "DEBUG"
        }
        RecentLogs.shared.log(origin: origin, level: name, message: message, traceId: traceId)
    }
}
