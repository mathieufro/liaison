// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Security

/// What the 1.0 (Capacitor) app left on the device, read exactly as it wrote it (S28):
///
/// - Capacitor Preferences: `UserDefaults.standard`, every key prefixed `CapacitorStorage.`
///   (the plugin's default group): `liaison.servers` (JSON `[{address, label}]`),
///   `liaison.serverAddress` (the current server), `liaison.installed` (its install flag),
///   and, from builds before the secret store, `liaison.refreshToken[@<origin>]`.
/// - The refresh tokens, through @aparajita/capacitor-secure-storage (KeychainSwift):
///   generic passwords with no service, account `liaison_` + key, the raw token as UTF-8,
///   in the app's own (first) keychain group: `liaison_liaison.refreshToken@<origin>`,
///   and the single-server `liaison_liaison.refreshToken`.
struct Legacy10Storage {
    static let preferencesPrefix = "CapacitorStorage."
    static let secretPrefix = "liaison_"
    static let tokenKey = "liaison.refreshToken"

    let defaults: UserDefaults
    let keychain: LegacyKeychain

    static func device() -> Legacy10Storage { Legacy10Storage(defaults: .standard, keychain: SystemLegacyKeychain()) }

    struct Server: Equatable {
        let origin: String
        let label: String?
    }

    struct Snapshot: Equatable {
        var servers: [Server]
        var current: String?
        /// origin -> refresh token.
        var tokens: [String: String]
    }

    private func preference(_ key: String) -> String? { defaults.string(forKey: Self.preferencesPrefix + key) }

    /// 1.0 ran on this install: its Preferences survive an update, never an uninstall.
    var wasInstalled: Bool {
        ["liaison.installed", "liaison.servers", "liaison.serverAddress"].contains { preference($0) != nil }
    }

    /// 1.0's servers and tokens, origins normalized by `origin` (the core's parse).
    func read(origin: (String) -> String?) -> Snapshot {
        var servers: [Server] = []
        func add(_ address: String, _ label: String?) {
            guard let o = origin(address), !servers.contains(where: { $0.origin == o }) else { return }
            servers.append(Server(origin: o, label: label))
        }
        if let raw = preference("liaison.servers"), let data = raw.data(using: .utf8),
           let list = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] {
            for entry in list {
                guard let address = entry["address"] as? String else { continue }
                let label = (entry["label"] as? String)?.trimmingCharacters(in: .whitespaces)
                add(address, label?.isEmpty == false ? label : nil)
            }
        }
        let current = preference("liaison.serverAddress").flatMap(origin)
        if let current, !servers.contains(where: { $0.origin == current }) { servers.append(Server(origin: current, label: nil)) }

        var tokens: [String: String] = [:]
        let perServer = Self.tokenKey + "@"
        // Preferences first: a token in the Keychain is the newer copy and wins.
        let preferenceKeys = defaults.dictionaryRepresentation().keys
            .filter { $0.hasPrefix(Self.preferencesPrefix + perServer) }
            .map { String($0.dropFirst(Self.preferencesPrefix.count)) }
        let keychainKeys = keychain.accounts(prefix: Self.secretPrefix + perServer)
            .map { String($0.dropFirst(Self.secretPrefix.count)) }
        for key in preferenceKeys.sorted() {
            if let o = origin(String(key.dropFirst(perServer.count))), let value = preference(key), !value.isEmpty { tokens[o] = value }
        }
        for key in keychainKeys.sorted() {
            if let o = origin(String(key.dropFirst(perServer.count))), let value = keychain.string(account: Self.secretPrefix + key),
               !value.isEmpty { tokens[o] = value }
        }
        // The single-server token belonged to the current server (server-list.ts migrate()).
        if let current, tokens[current] == nil,
           let single = keychain.string(account: Self.secretPrefix + Self.tokenKey) ?? preference(Self.tokenKey), !single.isEmpty {
            tokens[current] = single
        }
        // Only saved servers keep a session: a token for a server the list lost belongs to nobody.
        tokens = tokens.filter { origin, _ in servers.contains { $0.origin == origin } }
        return Snapshot(servers: servers, current: current, tokens: tokens)
    }

    /// Deletes 1.0's refresh tokens wherever it kept them (after the move, or on a fresh
    /// install where they are a previous install's).
    func removeSecrets() {
        for account in keychain.accounts(prefix: Self.secretPrefix + Self.tokenKey) { keychain.remove(account: account) }
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix(Self.preferencesPrefix + Self.tokenKey) {
            defaults.removeObject(forKey: key)
        }
    }
}

/// 1.0's Keychain items (no service attribute: KeychainSwift files them by account only).
protocol LegacyKeychain {
    func string(account: String) -> String?
    func accounts(prefix: String) -> [String]
    func remove(account: String)
}

struct SystemLegacyKeychain: LegacyKeychain {
    func string(account: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func accounts(prefix: String) -> [String] {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll,
        ]
        var out: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess, let items = out as? [[String: Any]] else { return [] }
        return items.compactMap { item -> String? in
            // 1.0's items carry no service; the native app's and the receipts' always do.
            guard (item[kSecAttrService as String] as? String ?? "").isEmpty else { return nil }
            return (item[kSecAttrAccount as String] as? String).flatMap { $0.hasPrefix(prefix) ? $0 : nil }
        }
    }

    func remove(account: String) {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: account]
        SecItemDelete(query as CFDictionary)
    }
}

/// Where a migrated server and its session go: the core's ServerRegistry and the
/// per-server session item AuthStore reads.
@MainActor
protocol MigrationTarget: AnyObject {
    func adopt(origin: String, name: String?, refreshToken: String?)
    func makeCurrent(origin: String)
}

/// The first launch of this install (S28).
///
/// Keychain items outlive an uninstall, so a launch with no install flag drops what a
/// previous install left: the native session items, receipt credentials and 1.0's tokens.
/// Except on the first 2.0 launch over 1.0 (its Preferences are still there, which an
/// uninstall would have removed): then 1.0's servers and sessions move into the native
/// stores, and 1.0's receipt credentials stay for the servers whose session moved (the
/// extension keeps posting receipts for 1.0's registrations until push re-registers, which
/// overwrites them per server). A credential for any other origin goes with the move: no
/// re-registration would ever replace it, and the extension would keep showing that
/// server's message text on a device signed out of it.
///
/// The move is safe to interrupt at any point (the app killed mid-way):
/// 1. adopt 1.0's servers and sessions into the native stores (1.0's copies untouched),
///    and drop the receipt credentials of origins that moved no session;
/// 2. set the install flag and the "1.0 cleanup pending" flag together;
/// 3. delete 1.0's tokens, then clear the pending flag.
/// A kill before 2 leaves 1.0's state whole: the next launch is "first" again and adopts it
/// again (nothing has used the adopted sessions yet: this all runs before the first request).
/// A kill after 2 leaves the cleanup pending: the next launch finishes it, never touching
/// the native sessions.
struct FirstLaunch {
    static let installedKey = "liaison.native.installed"
    static let legacyCleanupKey = "liaison.native.legacyCleanupPending"

    /// The steps of the move, for tests that interrupt it.
    enum Step: Equatable {
        case adopted
        case flagged
    }

    let isFirst: Bool
    let legacy: Snapshot?
    private let defaults: UserDefaults
    private let storage: Legacy10Storage
    private let receipts: ReceiptStore

    typealias Snapshot = Legacy10Storage.Snapshot

    /// Runs before the native store is opened: the purge must come before anything reads.
    static func prepare(
        defaults: UserDefaults = .standard,
        nativeStore: KeychainSecureStore = KeychainSecureStore(),
        receipts: ReceiptStore = .device(),
        legacy: Legacy10Storage = .device(),
        origin: (String) -> String? = FirstLaunch.coreOrigin
    ) -> FirstLaunch {
        guard !defaults.bool(forKey: installedKey) else {
            if defaults.bool(forKey: legacyCleanupKey) {
                legacy.removeSecrets()
                defaults.removeObject(forKey: legacyCleanupKey)
            }
            return FirstLaunch(isFirst: false, legacy: nil, defaults: defaults, storage: legacy, receipts: receipts)
        }
        // A previous install's native items go; on a retried move, so do the half-adopted
        // ones, which 1.0's intact copies replace.
        nativeStore.removeAll()
        let snapshot = legacy.wasInstalled ? legacy.read(origin: origin) : nil
        if snapshot == nil {
            for o in receipts.origins() { receipts.deleteCredential(for: o) }
            legacy.removeSecrets()
        }
        return FirstLaunch(isFirst: true, legacy: snapshot, defaults: defaults, storage: legacy, receipts: receipts)
    }

    /// Moves 1.0's state into `target` and marks the install; true when a session moved
    /// (the app then re-registers push for it). `stopAfter` simulates a kill (tests).
    @MainActor
    @discardableResult
    func migrate(into target: MigrationTarget, stopAfter: Step? = nil) -> Bool {
        guard isFirst else { return false }
        var moved = false
        if let legacy {
            for server in legacy.servers {
                let token = legacy.tokens[server.origin]
                target.adopt(origin: server.origin, name: server.label, refreshToken: token)
                moved = moved || token != nil
            }
            if let current = legacy.current ?? legacy.servers.first?.origin { target.makeCurrent(origin: current) }
            // Idempotent, so a retried move after a kill repeats it harmlessly.
            let sessions = Set(legacy.tokens.keys.compactMap { PushContent.origin(of: $0) })
            for o in receipts.origins() where !sessions.contains(PushContent.origin(of: o) ?? o) {
                receipts.deleteCredential(for: o)
            }
            if stopAfter == .adopted { return moved }
            defaults.set(true, forKey: Self.legacyCleanupKey)
        }
        defaults.set(true, forKey: Self.installedKey)
        if stopAfter == .flagged { return moved }
        if legacy != nil {
            storage.removeSecrets()
            defaults.removeObject(forKey: Self.legacyCleanupKey)
        }
        return moved
    }

    nonisolated static func coreOrigin(_ input: String) -> String? { LiveServerStore.origin(input) }
}
