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
}

@MainActor
func freshDefaults(_ name: String = "liaison.tests.\(UUID().uuidString)") -> UserDefaults {
    let defaults = UserDefaults(suiteName: name)!
    defaults.removePersistentDomain(forName: name)
    return defaults
}
