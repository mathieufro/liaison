// SPDX-License-Identifier: FSL-1.1-ALv2
import Security
import XCTest

@testable import Liaison

/// S28: the first 2.0 launch over 1.0. The fixture writes 1.0's state exactly where and
/// how 1.0 wrote it: Capacitor Preferences keys `CapacitorStorage.<key>` in UserDefaults,
/// and KeychainSwift generic passwords (no service, account `liaison_<key>`, raw UTF-8
/// token) in the app's default keychain group.
@MainActor
final class Legacy10MigrationTests: XCTestCase {
    private var defaults: UserDefaults!
    private let native = KeychainSecureStore(service: "sh.liaison.mobile.native.migration-tests")
    private let receipts = ReceiptStore(service: "sh.liaison.mobile.receipts.migration-tests", accessGroup: nil, queueDirectory: nil)
    private let keychain = SystemLegacyKeychain()
    /// Unique per run, so the real Keychain holds nothing another test wrote.
    private let tag = UUID().uuidString.prefix(8).lowercased()

    private var acme: String { "https://acme-\(tag).example.com" }
    private var other: String { "https://other-\(tag).example.org:8443" }

    override func setUp() async throws {
        defaults = freshDefaults()
        native.removeAll()
    }

    override func tearDown() async throws {
        native.removeAll()
        for o in receipts.origins() { receipts.deleteCredential(for: o) }
        for account in keychain.accounts(prefix: "liaison_liaison.refreshToken") where account.contains(tag) || account == "liaison_liaison.refreshToken" {
            keychain.remove(account: account)
        }
    }

    // ---- the 1.0 fixture -----------------------------------------------------------

    private func preference(_ key: String, _ value: String) { defaults.set(value, forKey: "CapacitorStorage.\(key)") }

    /// What KeychainSwift.set(_:forKey:withAccess:) writes (synchronizable off).
    private func legacySecret(_ key: String, _ value: String) {
        let account = "liaison_\(key)"
        let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: account]
        SecItemDelete(base as CFDictionary)
        var add = base
        add[kSecValueData as String] = Data(value.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        XCTAssertEqual(SecItemAdd(add as CFDictionary, nil), errSecSuccess)
    }

    private func install10(withTokens: Bool = true) {
        preference("liaison.installed", "1")
        preference("liaison.serverAddress", "https://acme-\(tag).example.com/")
        preference("liaison.servers", """
            [{"address":"https://acme-\(tag).example.com","label":"Acme"},{"address":"https://other-\(tag).example.org:8443","label":null},{"address":"not a url","label":"x"}]
            """)
        preference("liaison.pageStorage@\(acme)", "{\"tab\":\"1\"}")
        if withTokens {
            legacySecret("liaison.refreshToken@\(acme)", "rt-acme")
            legacySecret("liaison.refreshToken@\(other)", "rt-other")
        }
    }

    private func storage() -> Legacy10Storage { Legacy10Storage(defaults: defaults, keychain: keychain) }

    private func prepare() -> FirstLaunch {
        FirstLaunch.prepare(defaults: defaults, nativeStore: native, receipts: receipts, legacy: storage())
    }

    private func liveStore() -> LiveServerStore { LiveServerStore(store: native, cache: nil, pushEnvironment: .sandbox) }

    private func sessionJSON(_ origin: String) -> [String: String]? {
        let key = "liaison.native.session@\(origin)"
        guard let raw = native.get(key: key), let data = raw.data(using: .utf8) else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? [String: String]
    }

    // ---- tests ---------------------------------------------------------------------

    func testThe10StateIsReadAsItWasWritten() {
        install10()
        let snapshot = storage().read(origin: FirstLaunch.coreOrigin)
        XCTAssertEqual(snapshot.servers, [.init(origin: acme, label: "Acme"), .init(origin: other, label: nil)])
        XCTAssertEqual(snapshot.current, acme)
        XCTAssertEqual(snapshot.tokens, [acme: "rt-acme", other: "rt-other"])
    }

    func testTheFirst20LaunchKeepsTheServersAndTheSessions() {
        install10()
        let first = prepare()
        XCTAssertTrue(first.isFirst)
        let store = liveStore()
        XCTAssertTrue(first.migrate(into: store), "a session moved: push re-registers")

        XCTAssertEqual(store.servers.map(\.origin), [acme, other])
        XCTAssertEqual(store.current?.origin, acme)
        XCTAssertEqual(sessionJSON(acme), ["refreshToken": "rt-acme"], "where the core's AuthStore reads it")
        XCTAssertEqual(sessionJSON(other), ["refreshToken": "rt-other"])
        let fresh = liveStore()
        XCTAssertTrue(fresh.client(for: fresh.parse(acme)!).hasSession, "the core sees the session")
        XCTAssertTrue(fresh.client(for: fresh.parse(other)!).hasSession)

        XCTAssertTrue(keychain.accounts(prefix: "liaison_liaison.refreshToken@").filter { $0.contains(tag) }.isEmpty,
                      "1.0's copies are gone")
        XCTAssertTrue(defaults.bool(forKey: FirstLaunch.installedKey))
    }

    func testTheSecondLaunchIsANoOp() {
        install10()
        prepare().migrate(into: liveStore())
        native.set(key: "liaison.native.session@\(acme)", value: "{\"refreshToken\":\"rotated\"}")
        let again = prepare()
        XCTAssertFalse(again.isFirst)
        XCTAssertFalse(again.migrate(into: liveStore()))
        XCTAssertEqual(sessionJSON(acme), ["refreshToken": "rotated"], "no purge, no overwrite")
    }

    func testTheSingleServerTokenBelongsToTheCurrentServer() {
        preference("liaison.installed", "1")
        preference("liaison.serverAddress", acme)
        legacySecret("liaison.refreshToken", "rt-single")
        prepare().migrate(into: liveStore())
        XCTAssertEqual(sessionJSON(acme), ["refreshToken": "rt-single"])
        XCTAssertNil(keychain.string(account: "liaison_liaison.refreshToken"))
    }

    func testAPreferencesTokenFromBeforeTheSecretStoreMovesAndTheKeychainCopyWins() {
        install10(withTokens: false)
        preference("liaison.refreshToken@\(acme)", "rt-prefs")
        preference("liaison.refreshToken@\(other)", "rt-old")
        legacySecret("liaison.refreshToken@\(other)", "rt-keychain")
        prepare().migrate(into: liveStore())
        XCTAssertEqual(sessionJSON(acme), ["refreshToken": "rt-prefs"])
        XCTAssertEqual(sessionJSON(other), ["refreshToken": "rt-keychain"])
        XCTAssertNil(defaults.string(forKey: "CapacitorStorage.liaison.refreshToken@\(acme)"), "no plaintext copy left")
    }

    func testServersWithoutTokensStaySavedAndSignedOut() {
        install10(withTokens: false)
        let store = liveStore()
        XCTAssertFalse(prepare().migrate(into: store))
        XCTAssertEqual(store.servers.map(\.origin), [acme, other])
        XCTAssertFalse(store.client(for: store.parse(acme)!).hasSession)
    }

    func testAFreshInstallPurgesWhatAPreviousInstallLeft() {
        // An uninstall removed 1.0's Preferences but not its Keychain items, nor 2.0's.
        legacySecret("liaison.refreshToken@\(acme)", "rt-stale")
        native.set(key: "liaison.native.session@\(acme)", value: "{\"refreshToken\":\"stale\"}")
        receipts.setCredential(.init(credential: "lnr_stale", deviceId: "d"), for: acme)
        let first = prepare()
        XCTAssertTrue(first.isFirst)
        XCTAssertNil(first.legacy)
        let store = liveStore()
        XCTAssertFalse(first.migrate(into: store))
        XCTAssertNil(native.get(key: "liaison.native.session@\(acme)"))
        XCTAssertNil(keychain.string(account: "liaison_liaison.refreshToken@\(acme)"))
        XCTAssertNil(receipts.credential(for: acme))
        XCTAssertTrue(store.servers.isEmpty)
    }

    func testTheMigratedItemsAreNotPurged() {
        install10()
        native.set(key: "liaison.native.session@https://stale.example.com", value: "{\"refreshToken\":\"stale\"}")
        prepare().migrate(into: liveStore())
        XCTAssertNil(native.get(key: "liaison.native.session@https://stale.example.com"), "a previous install's item goes")
        XCTAssertNotNil(native.get(key: "liaison.native.session@\(acme)"), "the migrated one stays")
    }

    func testAMigratedSessionReRegistersPush() async {
        install10()
        let first = prepare()
        let store = FakeServerStore()
        let target = RecordingTarget()
        XCTAssertTrue(first.migrate(into: target))
        XCTAssertEqual(target.adopted.map(\.origin), [acme, other])
        XCTAssertEqual(target.current, acme)
        // The app then calls didSignIn: with the permission 1.0 got, APNs is asked again.
        let system = FakePushSystem()
        system.status = .authorized
        let push = PushCoordinator(system: system, receipts: FakeReceiptCredentials(), defaults: freshDefaults())
        let client = store.signedIn("acme.example.com")
        push.signedInClients = { [client] }
        await push.didSignIn()
        XCTAssertEqual(system.remoteRegistrations, 1)
        await push.didReceiveToken(hex: "beef")
        XCTAssertEqual(client.pushRegistrations.map(\.token), ["beef"])
        XCTAssertTrue(push.signedInOnce, "no first-sign-in offer for a migrated session that already allowed pushes")
    }
}

@MainActor
private final class RecordingTarget: MigrationTarget {
    private(set) var adopted: [(origin: String, name: String?, token: String?)] = []
    private(set) var current: String?
    func adopt(origin: String, name: String?, refreshToken: String?) { adopted.append((origin, name, refreshToken)) }
    func makeCurrent(origin: String) { current = origin }
}
