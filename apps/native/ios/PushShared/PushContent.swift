// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import UserNotifications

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
    ///
    /// `serverSignedIn` false (this device holds no receipt credential for the payload's
    /// server: it signed out there, perhaps offline, and the server still had the push row)
    /// shows the generic copy whatever was sent, never the previous user's text or org name.
    static func alert(title: String, body: String, category: String?, userInfo: [AnyHashable: Any],
                      serverSignedIn: Bool = true, localize: (String) -> String) -> Alert {
        let key = redactedCopyKey(category: category, type: userInfo["type"] as? String)
        guard serverSignedIn else { return Alert(title: redactedTitle, body: localize(key)) }
        guard isRedacted(title: title, body: body) else { return Alert(title: title, body: body) }
        let label = (userInfo["serverLabel"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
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

extension PushContent {
    /// Whether this device still holds the receipt credential of the payload's server (a
    /// payload naming no server is not judged). Before the first unlock after a reboot the
    /// keychain item is unreadable, so a push then shows the generic copy: safe by default.
    static func holdsCredential(_ credentials: ReceiptCredentialLookup, server: String?) -> Bool {
        guard let origin = origin(of: server) else { return true }
        return credentials.credential(for: origin) != nil
    }

    /// What the extension shows for one push, rewritten in place: the app's copy for a
    /// redacted push, and for a server this device signed out of (its receipt credential
    /// went at sign-out) the generic copy with no subtitle or attachment. Returns whether the
    /// server counts as signed in.
    @discardableResult
    static func prepare(_ content: UNMutableNotificationContent, credentials: ReceiptCredentialLookup,
                        localize: (String) -> String) -> Bool {
        let userInfo = content.userInfo
        let signedIn = holdsCredential(credentials, server: userInfo["server"] as? String)
        let alert = alert(title: content.title, body: content.body, category: content.categoryIdentifier,
                          userInfo: userInfo, serverSignedIn: signedIn, localize: localize)
        content.title = alert.title
        content.body = alert.body
        if !signedIn {
            content.subtitle = ""
            content.attachments = []
        }
        return signedIn
    }
}
