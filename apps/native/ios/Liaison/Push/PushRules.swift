// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import UserNotifications

/// The system's notification permission, as the app's rules see it.
enum PushAuthorization: Equatable, Sendable {
    case notDetermined, denied, authorized
}

/// Which APNs host this build's device tokens belong to (S18): an Xcode or simulator build
/// is sandbox, a TestFlight or App Store build production.
enum ApsEnvironment: Equatable, Sendable {
    case sandbox, production

    /// This build's, from the provisioning profile's `aps-environment` entitlement.
    static var current: ApsEnvironment {
        #if targetEnvironment(simulator)
        return .sandbox
        #else
        guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let data = try? Data(contentsOf: url) else { return .production }
        return fromProfile(data) ?? .production
        #endif
    }

    /// The profile is a signed CMS envelope around an XML plist: the plist is cut out by
    /// its markers (the system verified the signature when it installed the app).
    static func fromProfile(_ data: Data) -> ApsEnvironment? {
        guard let start = data.range(of: Data("<?xml".utf8)),
              let end = data.range(of: Data("</plist>".utf8), in: start.lowerBound..<data.endIndex) else { return nil }
        let plistData = data.subdata(in: start.lowerBound..<end.upperBound)
        guard let plist = try? PropertyListSerialization.propertyList(from: plistData, format: nil) as? [String: Any],
              let entitlements = plist["Entitlements"] as? [String: Any],
              let aps = entitlements["aps-environment"] as? String else { return nil }
        return aps == "development" ? .sandbox : .production
    }
}

/// A push's userInfo as values that cross actors: its top-level strings (what the Router
/// reads: `deepLink`, `server`, `threadId`...) and the badge.
struct PushPayload: Equatable, Sendable {
    let strings: [String: String]
    let badge: Int?

    init(strings: [String: String], badge: Int? = nil) {
        self.strings = strings
        self.badge = badge
    }

    init(userInfo: [AnyHashable: Any]) {
        var strings: [String: String] = [:]
        for (key, value) in userInfo {
            if let key = key as? String, key != "aps", let value = value as? String { strings[key] = value }
        }
        self.strings = strings
        badge = ((userInfo["aps"] as? [String: Any])?["badge"] as? NSNumber)?.intValue
    }
}

/// How a push that lands while the app is open is shown (a port of the 1.0 app's
/// ForegroundPushPresenter): a banner for anything but the conversation or node session
/// the person is reading on that same server, nothing for that one.
enum PushPresentation {
    struct Decision: Equatable {
        let options: UNNotificationPresentationOptions
        /// The receipt outcome: what iOS was told to do.
        let outcome: String
        let reason: String?
    }

    /// The conversation on screen: its server's origin and the thread or session id.
    struct OnScreen: Equatable, Sendable {
        let origin: String
        let id: String
    }

    static func decide(_ payload: PushPayload, onScreen: OnScreen?) -> Decision {
        if let onScreen, !onScreen.id.isEmpty {
            let server = PushContent.origin(of: payload.strings["server"])
            // A payload without `server` (an older server) is the current server's.
            if server == nil || server == onScreen.origin {
                for key in ["threadId", "sessionId"] where payload.strings[key] == onScreen.id {
                    return Decision(options: [], outcome: "suppressed", reason: "on_screen")
                }
            }
        }
        return Decision(options: [.banner, .list, .sound], outcome: "shown", reason: nil)
    }
}

/// When the app offers to turn notifications on (S18, settings charter): never at launch,
/// never during sign-in; once a sign-in has happened on this device, on Home after its
/// first fresh load, online, while the system has not been asked. "Not now" is final:
/// You > Notifications keeps the way to turn them on.
enum PushPermissionGate {
    struct Inputs: Equatable {
        var authorization: PushAuthorization
        var signedInOnce: Bool
        var dismissed: Bool
        var signedIn: Bool
        var homeSettled: Bool
        var offline: Bool
    }

    static func shouldOffer(_ i: Inputs) -> Bool {
        i.authorization == .notDetermined && i.signedInOnce && !i.dismissed && i.signedIn && i.homeSettled && !i.offline
    }
}
