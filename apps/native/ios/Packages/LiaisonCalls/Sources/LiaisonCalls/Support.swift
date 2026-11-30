// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import os

/// One line per state change, `event {json}`, in the unified log
/// (`log stream --predicate 'subsystem == "sh.liaison.mobile" AND category == "calls"'`).
/// Never a token, never audio: ids, states, timings and sizes only.
public enum CallsLog {
    private static let logger = Logger(subsystem: "sh.liaison.mobile", category: "calls")

    /// Every line also goes here (the Example host shows them on screen).
    @MainActor public static var observer: ((String) -> Void)?

    public static func log(_ event: String, _ fields: [String: any Sendable] = [:]) {
        var text = event
        if !fields.isEmpty,
           let data = try? JSONSerialization.data(withJSONObject: fields.mapValues(jsonSafe), options: [.sortedKeys]),
           let json = String(data: data, encoding: .utf8) {
            text += " " + json
        }
        logger.notice("\(text, privacy: .public)")
        let line = text
        Task { @MainActor in observer?(line) }
    }

    private static func jsonSafe(_ v: Any) -> Any {
        switch v {
        case is String, is Int, is Int64, is Double, is Bool, is Float, is UInt32: return v
        case let a as [Any]: return a.map(jsonSafe)
        case let d as [String: Any]: return d.mapValues(jsonSafe)
        default: return "\(v)"
        }
    }

    static func ms(since d: Date?) -> Int { d.map { Int(Date().timeIntervalSince($0) * 1000) } ?? -1 }
}
