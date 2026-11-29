// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// What the notification service extension decides about one push, as pure functions
/// (compiled into the app too, so the app's tests run them; plain Swift, no core).
enum PushContent {
    /// The sender's alert on a redacted push (apps/api push/sender.ts `alert()`): a
    /// CONSTANT title and body, derived from nothing about the message.
    static let redactedTitle = "Liaison"
    static let redactedBody = "New message"

    /// A push whose alert is the sender's constant: a scope-tagged message (S17).
    static func isRedacted(title: String, body: String) -> Bool {
        title == redactedTitle && body == redactedBody
    }

    /// The copy key for a redacted push, by `aps.category` (NATIVE_PUSH_CATEGORY) or,
    /// without one, the payload's `type`. Never anything read from the message.
    static func redactedCopyKey(category: String?, type: String?) -> String {
        let kind = category.flatMap { $0.hasPrefix("liaison.") ? String($0.dropFirst("liaison.".count)) : nil } ?? type
        switch kind {
        case "mention": return "native.push.redactedMention"
        case "dm": return "native.push.redactedDm"
        case "approval": return "native.push.redactedApproval"
        case "node_session": return "native.push.redactedSession"
        default: return "native.push.redactedAttention"
        }
    }

    struct Alert: Equatable, Sendable {
        var title: String
        var body: String
    }

    /// The alert to show: a redacted push gets this app's own words for its kind, titled
    /// by the organisation when the payload names one; any other push is shown as sent.
    static func alert(title: String, body: String, category: String?, userInfo: [AnyHashable: Any],
                      localize: (String) -> String) -> Alert {
        guard isRedacted(title: title, body: body) else { return Alert(title: title, body: body) }
        let label = (userInfo["serverLabel"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let key = redactedCopyKey(category: category, type: userInfo["type"] as? String)
        return Alert(title: label?.isEmpty == false ? label! : redactedTitle, body: localize(key))
    }

    /// `scheme://host[:port]` as the server spells its origin; nil for anything not http(s).
    static func origin(of server: String?) -> String? {
        guard let server, let components = URLComponents(string: server),
              let scheme = components.scheme?.lowercased(), scheme == "https" || scheme == "http",
              let host = components.host?.lowercased(), !host.isEmpty else { return nil }
        var origin = "\(scheme)://\(host)"
        if let port = components.port, !(scheme == "https" && port == 443), !(scheme == "http" && port == 80) {
            origin += ":\(port)"
        }
        return origin
    }

    /// What the extension posts a receipt for: the payload's id and sending server.
    static func receiptTarget(_ userInfo: [AnyHashable: Any]) -> (origin: String, notificationId: String)? {
        guard let id = userInfo["notificationId"] as? String, !id.isEmpty,
              let origin = origin(of: userInfo["server"] as? String) else { return nil }
        return (origin, id)
    }
}
