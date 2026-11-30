// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Security

@testable import Liaison

/// The OS's push, scripted.
@MainActor
final class FakePushSystem: PushSystem {
    var status: PushAuthorization = .notDetermined
    var grant = true
    private(set) var prompts = 0
    private(set) var remoteRegistrations = 0
    private(set) var badges: [Int] = []

    func authorization() async -> PushAuthorization { status }

    func requestAuthorization() async -> Bool {
        prompts += 1
        status = grant ? .authorized : .denied
        return grant
    }

    func registerForRemoteNotifications() { remoteRegistrations += 1 }
    func setBadge(_ count: Int) { badges.append(count) }
    /// Each removal of delivered notifications: an origin, or nil for all of them.
    private(set) var removedDelivered: [String?] = []
    func removeDeliveredNotifications(origin: String?) async { removedDelivered.append(origin) }
}

/// The extension's credential store, in memory.
final class FakeReceiptCredentials: ReceiptCredentialStore, @unchecked Sendable {
    private let lock = NSLock()
    private var items: [String: ReceiptStore.Credential] = [:]

    var stored: [String: ReceiptStore.Credential] { lock.withLock { items } }

    func setCredential(_ value: ReceiptStore.Credential, for origin: String) -> OSStatus {
        lock.withLock { items[origin] = value }
        return errSecSuccess
    }

    func deleteCredential(for origin: String) -> OSStatus {
        lock.withLock { _ = items.removeValue(forKey: origin) }
        return errSecSuccess
    }

    private var queueCleared: [String] = []
    var clearedQueues: [String] { lock.withLock { queueCleared } }
    func removeQueued(origin: String) { lock.withLock { queueCleared.append(origin) } }
}

@MainActor
func freshDefaults(_ name: String = "liaison.tests.\(UUID().uuidString)") -> UserDefaults {
    let defaults = UserDefaults(suiteName: name)!
    defaults.removePersistentDomain(forName: name)
    return defaults
}
