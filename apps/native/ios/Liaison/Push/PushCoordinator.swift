// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
import UIKit
import UserNotifications

/// The operating system's side of push, behind a protocol so tests drive it.
@MainActor
protocol PushSystem: AnyObject {
    func authorization() async -> PushAuthorization
    /// Shows the system prompt; true when the person allowed notifications.
    func requestAuthorization() async -> Bool
    func registerForRemoteNotifications()
    func setBadge(_ count: Int)
    /// Removes the delivered notifications a server sent (by the payload's `server`), or
    /// every delivered notification when `origin` is nil.
    func removeDeliveredNotifications(origin: String?) async
}

/// Where the receipt credentials go for the notification service extension.
protocol ReceiptCredentialStore: Sendable {
    @discardableResult func setCredential(_ value: ReceiptStore.Credential, for origin: String) -> OSStatus
    @discardableResult func deleteCredential(for origin: String) -> OSStatus
    /// Drops the receipts queued for a server (the extension's shared state for it).
    func removeQueued(origin: String)
}

extension ReceiptStore: ReceiptCredentialStore {}

/// UNUserNotificationCenter and UIApplication.
final class SystemPushSystem: PushSystem {
    func authorization() async -> PushAuthorization {
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .notDetermined: .notDetermined
        case .denied: .denied
        default: .authorized
        }
    }

    func requestAuthorization() async -> Bool {
        (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
    }

    func registerForRemoteNotifications() { UIApplication.shared.registerForRemoteNotifications() }

    func setBadge(_ count: Int) { UNUserNotificationCenter.current().setBadgeCount(count) }

    func removeDeliveredNotifications(origin: String?) async {
        let center = UNUserNotificationCenter.current()
        guard let origin else {
            center.removeAllDeliveredNotifications()
            return
        }
        let delivered = await center.deliveredNotifications()
        let ids = delivered.filter { PushContent.origin(of: $0.request.content.userInfo["server"] as? String) == origin }
            .map(\.request.identifier)
        center.removeDeliveredNotifications(withIdentifiers: ids)
    }
}

/// Builds and tests that run without the OS's push (UI tests, previews).
final class NoPushSystem: PushSystem {
    func authorization() async -> PushAuthorization { .denied }
    func requestAuthorization() async -> Bool { false }
    func registerForRemoteNotifications() {}
    func setBadge(_ count: Int) {}
    func removeDeliveredNotifications(origin: String?) async {}
}

struct NoReceiptCredentials: ReceiptCredentialStore {
    func setCredential(_ value: ReceiptStore.Credential, for origin: String) -> OSStatus { errSecSuccess }
    func deleteCredential(for origin: String) -> OSStatus { errSecSuccess }
    func removeQueued(origin: String) {}
}

/// The app's push lifecycle (S18): the permission offer at a calm moment, the APNs token
/// registered with every signed-in server through the core's PushRegistrar (app "native",
/// this build's APNs environment), the receipt credentials handed to the extension, and
/// their removal on sign-out.
@Observable
@MainActor
final class PushCoordinator {
    static let signedInOnceKey = "liaison.native.push.signedInOnce"
    static let dismissedKey = "liaison.native.push.offerDismissed"

    private let system: PushSystem
    private let receipts: ReceiptCredentialStore
    private let defaults: UserDefaults
    /// The servers to register with: every signed-in one.
    var signedInClients: () -> [ServerClient] = { [] }
    /// How long Home stays settled before the offer shows (a calm moment, not the first frame).
    var calmDelay: Duration = .seconds(2)
    /// Sends the receipts the extension queued (PushHub): called when the app becomes active
    /// and after the registrations, when fresh credentials can carry what waited.
    var receiptFlush: (() async -> Void)?
    /// After each pass of alert-token registrations: the VoIP token is paired with the
    /// alert row, so it registers then (a first session accepts notifications after signing in).
    var didRegisterAlertTokens: () -> Void = {}

    private(set) var authorization: PushAuthorization = .notDetermined
    private(set) var deviceToken: String?
    /// The calm "turn on notifications" card on Home.
    private(set) var offerVisible = false
    private(set) var lastRegistrationFailure: CoreFailure?
    private var offerTask: Task<Void, Never>?

    init(system: PushSystem, receipts: ReceiptCredentialStore, defaults: UserDefaults = .standard) {
        self.system = system
        self.receipts = receipts
        self.defaults = defaults
    }

    var signedInOnce: Bool { defaults.bool(forKey: Self.signedInOnceKey) }
    var offerDismissed: Bool { defaults.bool(forKey: Self.dismissedKey) }

    // ---- lifecycle -----------------------------------------------------------------

    /// App start: read the permission; when granted, ask APNs for the token (every
    /// launch: the token can change, and the registration then re-asserts itself).
    func appStarted(signedIn: Bool) async {
        if signedIn { noteSignedIn() }
        authorization = await system.authorization()
        if authorization == .authorized, signedIn { system.registerForRemoteNotifications() }
    }

    /// A session exists on this device (said at once, before Home's first load).
    func noteSignedIn() {
        defaults.set(true, forKey: Self.signedInOnceKey)
    }

    /// A sign-in finished (or a 1.0 session was migrated).
    func didSignIn() async {
        noteSignedIn()
        authorization = await system.authorization()
        guard authorization == .authorized else { return }
        if deviceToken != nil {
            await registerAll()
        } else {
            system.registerForRemoteNotifications()
        }
    }

    /// Home showed its first fresh rows: offer, after a calm pause, if the rules say so.
    func homeSettled(offline: Bool) {
        offerTask?.cancel()
        let inputs = { [weak self] () -> PushPermissionGate.Inputs? in
            guard let self else { return nil }
            return .init(
                authorization: authorization, signedInOnce: signedInOnce, dismissed: offerDismissed,
                signedIn: !signedInClients().isEmpty, homeSettled: true, offline: offline)
        }
        guard let first = inputs(), PushPermissionGate.shouldOffer(first) else { return }
        let delay = calmDelay
        offerTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled, let self, let again = inputs(), PushPermissionGate.shouldOffer(again) else { return }
            self.offerVisible = true
        }
    }

    /// Home went away (sign-out, another server) before the offer showed.
    func cancelOffer() {
        offerTask?.cancel()
        offerTask = nil
        offerVisible = false
    }

    /// The card's "Turn on": the system prompt, then the token.
    func acceptOffer() async {
        offerVisible = false
        defaults.set(true, forKey: Self.dismissedKey)
        let granted = await system.requestAuthorization()
        authorization = granted ? .authorized : .denied
        if granted { system.registerForRemoteNotifications() }
    }

    /// The card's "Not now": never offered again (You > Notifications keeps the way in).
    func dismissOffer() {
        offerVisible = false
        defaults.set(true, forKey: Self.dismissedKey)
    }

    /// You > Notifications' "Turn on" while the system has not been asked yet.
    func requestFromSettings() async {
        await acceptOffer()
    }

    // ---- tokens and registrations --------------------------------------------------

    /// APNs answered with this device's token, as upper-case hex: the form 1.0 (Capacitor's push
    /// plugin) registered. The server keeps one row per token text, so after a 1.0 -> 2.0 update
    /// the same handset re-registers onto 1.0's row (now `app: native`) instead of adding a second
    /// row for the same device, which would deliver every alert twice (S28 walk, 2026-12-05).
    func didReceiveToken(_ token: Data) async {
        await didReceiveToken(hex: token.map { String(format: "%02X", $0) }.joined())
    }

    func didReceiveToken(hex: String) async {
        deviceToken = hex
        await registerAll()
    }

    /// Registers the token with every signed-in server (multiServer when there are
    /// several, so each prefixes its organisation) and hands each receipt credential to
    /// the extension.
    func registerAll() async {
        guard let token = deviceToken else { return }
        let clients = signedInClients()
        for client in clients {
            do {
                let credential = try await client.registerPush(token: token, multiServer: clients.count > 1)
                receipts.setCredential(credential, for: client.address.origin)
                lastRegistrationFailure = nil
            } catch {
                lastRegistrationFailure = error
            }
        }
        if !clients.isEmpty { didRegisterAlertTokens() }
        await receiptFlush?()
    }

    /// The app is in front again: what the extension could not send goes now.
    func appBecameActive() async {
        await receiptFlush?()
    }

    /// A server's session ended on this device (sign-out, or the server ended it): its
    /// receipt credential and queued receipts go, and so do the notifications it delivered
    /// (all of them once no server is left), so the previous user's messages never stay on
    /// the device; the others re-register when multiServer changed.
    func didSignOut(of address: ServerAddress, remaining: Int) async {
        receipts.deleteCredential(for: address.origin)
        receipts.removeQueued(origin: address.origin)
        await system.removeDeliveredNotifications(origin: remaining == 0 ? nil : address.origin)
        if remaining == 0 {
            system.setBadge(0)
            cancelOffer()
        } else if remaining == 1 {
            await registerAll()
        }
    }

    /// A push presented in the foreground: the icon takes its badge.
    func applyBadge(_ count: Int?) {
        if let count { system.setBadge(count) }
    }
}
