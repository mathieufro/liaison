// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore
import os

/// The version of the shared Kotlin core the app links (apps/native/core).
enum CoreVersion {
    static var current: String { CoreInfo.shared.version() }
}

/// The app's own semantic version (`2.Y.Z`, S28) for `X-Liaison-Client: ios/2.Y.Z`.
enum AppVersion {
    static var current: String {
        let raw = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0"
        var parts = raw.split(separator: ".").map(String.init).filter { Int($0) != nil }
        while parts.count < 3 { parts.append("0") }
        return parts.prefix(3).joined(separator: ".")
    }
}

/// Core log lines into the unified log, each with its trace id (S31): the same id the
/// request sent as `X-Request-Id`.
final class CoreLogger: NSObject, LiaisonCore.Logger, @unchecked Sendable {
    private let log = os.Logger(subsystem: "sh.liaison.mobile", category: "core")

    func log(level: LogLevel, message: String, traceId: String?) {
        let trace = traceId ?? "-"
        switch level {
        case .error: log.error("[\(trace, privacy: .public)] \(message, privacy: .public)")
        case .warn: log.warning("[\(trace, privacy: .public)] \(message, privacy: .public)")
        case .info: log.info("[\(trace, privacy: .public)] \(message, privacy: .public)")
        default: log.debug("[\(trace, privacy: .public)] \(message, privacy: .public)")
        }
    }
}

/// The saved servers on the core's `ServerRegistry`, and one `LiveServerClient` per server.
@MainActor
final class LiveServerStore: ServerStore {
    private let store: SecureStore
    private let registry: ServerRegistry
    private let client: ClientInfo
    private let logger = CoreLogger()
    private let cache: LiaisonCache?
    private var clients: [String: LiveServerClient] = [:]
    private let pushEnvironment: ApsEnvironment

    init(store: SecureStore, cache: LiaisonCache?, pushEnvironment: ApsEnvironment = .current) {
        self.store = store
        self.cache = cache
        self.pushEnvironment = pushEnvironment
        registry = ServerRegistry(store: store)
        client = ClientInfo(platform: .ios, appVersion: AppVersion.current)
    }

    /// The device's store and cache: the Keychain and the SQLite cache file.
    static func device() -> LiveServerStore {
        LiveServerStore(store: KeychainSecureStore(), cache: makeCache(name: cacheDatabaseName))
    }

    static let cacheDatabaseName = "liaison-cache.db"

    /// The SQLite cache, in a directory kept out of backups (ProtectedStorage) before the
    /// driver opens the file, and again after, for the files it created.
    static func makeCache(name: String) -> LiaisonCache {
        let directory = ProtectedStorage.databaseDirectory()
        if let directory { ProtectedStorage.protect(directory: directory) }
        let cache = LiaisonCache(driver: IosCacheDriverFactory(name: name).create())
        if let directory { ProtectedStorage.protect(directory: directory) }
        return cache
    }

    func parse(_ input: String) -> ServerAddress? {
        ServerOrigin.companion.parse(input: input, allowEmulatorHost: false).map(Self.address)
    }

    var servers: [ServerAddress] { registry.servers().compactMap { parse($0.origin) } }

    var current: ServerAddress? { registry.current().map(Self.address) }

    func add(_ address: ServerAddress, name: String?) {
        guard let origin = origin(of: address) else { return }
        _ = registry.add(origin: origin, name: name, makeCurrent: true)
    }

    func setCurrent(_ address: ServerAddress) {
        guard let origin = origin(of: address), registry.contains(origin: origin) else { return }
        registry.setCurrent(origin: origin)
    }

    func client(for address: ServerAddress) -> ServerClient {
        if let existing = clients[address.origin] { return existing }
        let origin = origin(of: address) ?? ServerOrigin.companion.parse(input: address.origin, allowEmulatorHost: false)!
        let made = LiveServerClient(address: address, origin: origin, client: client, store: store,
            logger: ServerLogger(origin: address.origin, base: logger), cache: cache,
            pushEnvironment: pushEnvironment)
        clients[address.origin] = made
        return made
    }

    private func origin(of address: ServerAddress) -> ServerOrigin? {
        ServerOrigin.companion.parse(input: address.origin, allowEmulatorHost: false)
    }

    nonisolated static func address(_ origin: ServerOrigin) -> ServerAddress {
        ServerAddress(origin: origin.origin, host: origin.host, isLiaisonCloud: origin.isLiaisonCloud)
    }
}

/// S28: 1.0's servers and sessions, written where the core reads them.
extension LiveServerStore: MigrationTarget {
    /// The core's spelling of an origin, or nil (ServerOrigin.parse).
    nonisolated static func origin(_ input: String) -> String? {
        ServerOrigin.companion.parse(input: input, allowEmulatorHost: false)?.origin
    }

    func adopt(origin input: String, name: String?, refreshToken: String?) {
        guard let origin = ServerOrigin.companion.parse(input: input, allowEmulatorHost: false) else { return }
        _ = registry.add(origin: origin, name: name, makeCurrent: false)
        if let refreshToken,
           let data = try? JSONSerialization.data(withJSONObject: ["refreshToken": refreshToken]),
           let json = String(data: data, encoding: .utf8) {
            store.set(key: AuthStore.companion.storageKeyFor(server: origin), value: json)
        }
    }

    func makeCurrent(origin input: String) {
        guard let origin = ServerOrigin.companion.parse(input: input, allowEmulatorHost: false), registry.contains(origin: origin) else { return }
        registry.setCurrent(origin: origin)
    }
}
