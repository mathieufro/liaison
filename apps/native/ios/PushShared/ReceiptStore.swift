// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Security

/// Delivery receipts, shared by the app and the notification service extension (compiled
/// into both; plain Swift, no core). A port of the 1.0 app's ReceiptStore with the same
/// storage layout, so a credential or a queued receipt 1.0 left behind still reads.
///
/// - Credentials: one generic password per server origin, service
///   `sh.liaison.mobile.receipts`, in the keychain group `<team>.sh.liaison.mobile.shared`
///   that both targets claim. The app's refresh tokens live in the app's own group, which
///   the extension's entitlements do not name: the extension can read a receipt
///   credential (it authorizes receipts and unregister only), never a session.
///   Accessible after the first unlock: a push arrives on a locked phone.
/// - Queue: one JSON file per receipt in the App Group container
///   (`group.sh.liaison.mobile/receipt-queue/`), so the extension appending and the app
///   flushing never rewrite each other. Non-secret.
struct ReceiptStore: Sendable {
    static let appGroup = "group.sh.liaison.mobile"
    /// The keychain group's suffix; Info.plist `LiaisonKeychainGroup` carries the full name.
    static let keychainGroupSuffix = "sh.liaison.mobile.shared"
    static let defaultService = "sh.liaison.mobile.receipts"
    static let receiptsPath = "/api/notifications/receipts"
    static let queueDirectoryName = "receipt-queue"
    /// A queued receipt older than this is dropped (receipts.ts QUEUE_MAX_AGE_MS).
    static let queueMaxAge: TimeInterval = 24 * 60 * 60

    struct Credential: Equatable, Sendable {
        let credential: String
        /// The registration's id on the server (`deviceId` of a receipt).
        let deviceId: String
    }

    struct QueuedReceipt: Equatable, Sendable {
        let origin: String
        let notificationId: String
        let outcome: String
        let appState: String?
        let queuedAt: Date
    }

    enum PostResult: Equatable, Sendable {
        case sent
        /// Offline, timed out, or a server error: worth trying again later.
        case retry
        /// Refused for good (revoked credential, no such delivery).
        case drop
        case noCredential
    }

    let service: String
    /// Nil: the process's default group (tests, unsigned simulator builds).
    let accessGroup: String?
    /// Nil: no queue (no App Group container).
    let queueDirectory: URL?

    /// The store both targets use on a device: the shared keychain group and App Group.
    static func device() -> ReceiptStore {
        let dir = FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: appGroup)?
            .appendingPathComponent(queueDirectoryName, isDirectory: true)
        return ReceiptStore(service: defaultService, accessGroup: sharedAccessGroup(), queueDirectory: dir)
    }

    /// The shared group from Info.plist, or nil when the build did not resolve it.
    static func sharedAccessGroup(_ bundle: Bundle = .main) -> String? {
        guard let group = bundle.object(forInfoDictionaryKey: "LiaisonKeychainGroup") as? String,
              group.hasSuffix("." + keychainGroupSuffix), !group.contains("$(") else { return nil }
        return group
    }

    // MARK: Keychain

    private func baseQuery(origin: String) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: origin,
        ]
        if let accessGroup { query[kSecAttrAccessGroup as String] = accessGroup }
        return query
    }

    func credential(for origin: String) -> Credential? {
        var query = baseQuery(origin: origin)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess,
              let data = out as? Data,
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: String],
              let credential = object["credential"], !credential.isEmpty,
              let deviceId = object["deviceId"] else { return nil }
        return Credential(credential: credential, deviceId: deviceId)
    }

    @discardableResult
    func setCredential(_ value: Credential, for origin: String) -> OSStatus {
        guard let data = try? JSONSerialization.data(withJSONObject: [
            "credential": value.credential, "deviceId": value.deviceId,
        ]) else { return errSecParam }
        SecItemDelete(baseQuery(origin: origin) as CFDictionary)
        var query = baseQuery(origin: origin)
        query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(query as CFDictionary, nil)
    }

    @discardableResult
    func deleteCredential(for origin: String) -> OSStatus {
        SecItemDelete(baseQuery(origin: origin) as CFDictionary)
    }

    /// Every origin holding a credential (tests; a sweep of servers no longer saved).
    func origins() -> [String] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll,
        ]
        if let accessGroup { query[kSecAttrAccessGroup as String] = accessGroup }
        var out: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess,
              let items = out as? [[String: Any]] else { return [] }
        return items.compactMap { $0[kSecAttrAccount as String] as? String }.sorted()
    }

    // MARK: App Group queue

    private func ensuredQueueDirectory() -> URL? {
        guard let queueDirectory else { return nil }
        if !FileManager.default.fileExists(atPath: queueDirectory.path) {
            try? FileManager.default.createDirectory(at: queueDirectory, withIntermediateDirectories: true)
        }
        // Device-local state: never in a backup, including a directory an earlier build made.
        let excluded = try? queueDirectory.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup
        if excluded != true {
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            var marked = queueDirectory
            try? marked.setResourceValues(values)
        }
        return queueDirectory
    }

    /// Writes one receipt as its own file (atomic: a flush never reads half a file).
    @discardableResult
    func enqueue(origin: String, notificationId: String, outcome: String, appState: String?, at now: Date = Date()) -> Bool {
        guard let dir = ensuredQueueDirectory() else { return false }
        var receipt: [String: Any] = [
            "origin": origin, "notificationId": notificationId, "outcome": outcome,
            "queuedAt": Int64(now.timeIntervalSince1970 * 1000),
        ]
        if let appState { receipt["appState"] = appState }
        guard let data = try? JSONSerialization.data(withJSONObject: receipt) else { return false }
        let url = dir.appendingPathComponent("\(Int64(now.timeIntervalSince1970 * 1000))-\(UUID().uuidString).json")
        return (try? data.write(to: url, options: .atomic)) != nil
    }

    /// The queued receipts, oldest first, by file name.
    func queued() -> [(key: String, receipt: QueuedReceipt)] {
        guard let dir = queueDirectory,
              let names = try? FileManager.default.contentsOfDirectory(atPath: dir.path) else { return [] }
        return names.filter { $0.hasSuffix(".json") }.sorted().compactMap { name in
            guard let data = FileManager.default.contents(atPath: dir.appendingPathComponent(name).path),
                  let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let origin = object["origin"] as? String,
                  let id = object["notificationId"] as? String,
                  let outcome = object["outcome"] as? String,
                  let millis = (object["queuedAt"] as? NSNumber)?.doubleValue else { return nil }
            let receipt = QueuedReceipt(
                origin: origin, notificationId: id, outcome: outcome, appState: object["appState"] as? String,
                queuedAt: Date(timeIntervalSince1970: millis / 1000))
            return (key: name, receipt: receipt)
        }
    }

    /// Drops every receipt queued for `origin` (its server signed out on this device).
    func removeQueued(origin: String) {
        removeQueued(keys: queued().filter { $0.receipt.origin == origin }.map(\.key))
    }

    func removeQueued(keys: [String]) {
        guard let dir = queueDirectory else { return }
        for key in keys where !key.contains("/") && key.hasSuffix(".json") {
            try? FileManager.default.removeItem(at: dir.appendingPathComponent(key))
        }
    }

    // MARK: Posting

    /// The receipt request for a stored credential (pure: tests read it).
    static func request(origin: String, notificationId: String, outcome: String, appState: String?,
                        credential: Credential) -> URLRequest? {
        guard let url = URL(string: origin + receiptsPath) else { return nil }
        var body: [String: String] = [
            "notificationId": notificationId, "outcome": outcome, "deviceId": credential.deviceId, "surface": "ios",
        ]
        if let appState { body["appState"] = appState }
        var request = URLRequest(url: url, timeoutInterval: 10)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(credential.credential)", forHTTPHeaderField: "Authorization")
        request.httpBody = try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])
        return request
    }

    /// What a status code means for a receipt: sent, worth a retry, or refused for good.
    static func result(status: Int?) -> PostResult {
        guard let status else { return .retry }
        switch status {
        case 200..<300: return .sent
        case 408, 429, 500...: return .retry
        default: return .drop
        }
    }

    func post(origin: String, notificationId: String, outcome: String, appState: String?,
              completion: @escaping @Sendable (PostResult) -> Void) {
        guard let stored = credential(for: origin) else {
            completion(.noCredential)
            return
        }
        guard let request = Self.request(
            origin: origin, notificationId: notificationId, outcome: outcome, appState: appState, credential: stored)
        else {
            completion(.drop)
            return
        }
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 10
        config.timeoutIntervalForResource = 15
        let session = URLSession(configuration: config)
        session.dataTask(with: request) { _, response, error in
            completion(error == nil ? Self.result(status: (response as? HTTPURLResponse)?.statusCode) : .retry)
        }.resume()
        session.finishTasksAndInvalidate()
    }

    func post(origin: String, notificationId: String, outcome: String, appState: String?) async -> PostResult {
        await withCheckedContinuation { continuation in
            post(origin: origin, notificationId: notificationId, outcome: outcome, appState: appState) {
                continuation.resume(returning: $0)
            }
        }
    }
}

/// Where the extension looks up a server's receipt credential: the shared keychain on a
/// device, an in-memory stand-in in the tests.
protocol ReceiptCredentialLookup: Sendable {
    func credential(for origin: String) -> ReceiptStore.Credential?
}

extension ReceiptStore: ReceiptCredentialLookup {}
