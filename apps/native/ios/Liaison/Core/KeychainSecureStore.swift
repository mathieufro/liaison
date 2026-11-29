// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore
import Security

/// The core's `SecureStore` on the iOS Keychain (spec S11).
///
/// Every item is a generic password of `service`, readable only after the first unlock
/// since boot and never migrated to another device
/// (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`), in the app's own default access
/// group: no group is named, so items land in the first entry of the app's
/// `keychain-access-groups` (`<team>.sh.liaison.mobile`), which the notification service
/// extension's entitlements do not name; the NSE can never read a refresh token.
final class KeychainSecureStore: NSObject, SecureStore, @unchecked Sendable {
    /// The service every app item is filed under.
    static let defaultService = "sh.liaison.mobile.native"

    let service: String

    init(service: String = KeychainSecureStore.defaultService) {
        self.service = service
    }

    private func query(_ key: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
            kSecUseDataProtectionKeychain as String: true,
        ]
    }

    func get(key: String) -> String? {
        var q = query(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func set(key: String, value: String) {
        let data = Data(value.utf8)
        let update: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let status = SecItemUpdate(query(key) as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            var add = query(key)
            add.merge(update) { _, new in new }
            SecItemAdd(add as CFDictionary, nil)
        }
    }

    func remove(key: String) {
        SecItemDelete(query(key) as CFDictionary)
    }

    /// The stored item's accessibility class (tests: S11 pins it).
    func accessibility(of key: String) -> String? {
        var q = query(key)
        q[kSecReturnAttributes as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let attrs = out as? [String: Any] else { return nil }
        return attrs[kSecAttrAccessible as String] as? String
    }

    /// Removes every item of this service (tests, and a reset the user asks for).
    func removeAll() {
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecUseDataProtectionKeychain as String: true,
        ]
        SecItemDelete(q as CFDictionary)
    }
}
