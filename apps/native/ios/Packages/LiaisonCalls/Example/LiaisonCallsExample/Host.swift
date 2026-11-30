// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE EXAMPLE HOST: the smallest app that embeds the call engine, for proving it on a
// device (spec S17) before the native app wires it. It signs in with email and
// password, keeps the session in the keychain readable after first unlock (so a
// VoIP push that relaunches it on a locked phone can join), registers the APNs
// alert token and then the VoIP token the engine reports, paired with the alert
// row (D34: the server refuses an unpaired VoIP token), and shows the engine's
// log. Not a product surface.
import Foundation
import LiaisonCalls
import LiaisonCallsCore
import Security
import UIKit

/// Keychain items of the Example, `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`.
enum ExampleKeychain {
    static let service = "sh.liaison.calls.example"

    static func read(_ account: String) -> String? {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: account, kSecReturnData as String: true,
                                kSecMatchLimit as String: kSecMatchLimitOne]
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }

    static func write(_ account: String, _ value: String?) {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: account]
        SecItemDelete(q as CFDictionary)
        guard let value else { return }
        var add = q
        add[kSecValueData as String] = Data(value.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }
}

/// The signed-in session: the server's access and refresh tokens, rotated here.
actor ExampleSession: CallsSessionProvider {
    private(set) var server: String?
    private var access: String?
    private var refresh: String?

    init() {
        server = ExampleKeychain.read("server")
        access = ExampleKeychain.read("access")
        refresh = ExampleKeychain.read("refresh")
    }

    var signedIn: Bool { server != nil && refresh != nil }

    func signIn(server raw: String, email: String, password: String) async throws -> String {
        guard let origin = RingPayload.serverOrigin(raw) else {
            throw CallsAPIError(status: 0, code: "bad_server", message: "The address must start with https://")
        }
        let (data, response) = try await URLSession.shared.data(for: SessionBearer.loginRequest(server: origin, email: email,
                                                                                                password: password))
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200, let tokens = SessionBearer.parseRefresh(data) else {
            throw CallsAPIError(status: status, code: ApiErrorBody.code(data),
                                message: ApiErrorBody.message(data) ?? "Sign-in failed (two-step sign-in is not supported here)")
        }
        store(server: origin, tokens.accessToken, tokens.refreshToken)
        return origin
    }

    #if DEBUG
    func debugSet(server: String, access: String) {
        store(server: server, access, "debug")
    }
    #endif

    func signOut() {
        server = nil
        access = nil
        refresh = nil
        for k in ["server", "access", "refresh"] { ExampleKeychain.write(k, nil) }
    }

    func bearer(for server: String, forceRefresh: Bool) async throws -> String {
        guard server == self.server, let refresh else { throw CallsAPIError(status: 401, code: "signed_out", message: nil) }
        if !forceRefresh, SessionBearer.isUsable(access), let access { return access }
        let (data, response) = try await URLSession.shared.data(for: SessionBearer.refreshRequest(server: server,
                                                                                                  refreshToken: refresh))
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200, let tokens = SessionBearer.parseRefresh(data) else {
            CallsLog.log("example_refresh_failed", ["status": status])
            throw CallsAPIError(status: status == 0 ? 0 : 401, code: "refresh_failed", message: nil)
        }
        store(server: server, tokens.accessToken, tokens.refreshToken)
        CallsLog.log("example_refreshed")
        return tokens.accessToken
    }

    private func store(server: String, _ access: String, _ refresh: String) {
        self.server = server
        self.access = access
        self.refresh = refresh
        ExampleKeychain.write("server", server)
        ExampleKeychain.write("access", access)
        ExampleKeychain.write("refresh", refresh)
    }
}

@MainActor
final class Host: ObservableObject, CallsEngineDelegate {
    static let shared = Host()

    let session = ExampleSession()
    let api: URLSessionCallsAPI
    let engine: CallsEngine
    @Published var server: String?
    @Published var log: [String] = []
    @Published var voipStatus = "no token yet"
    @Published var alertStatus = "no token yet"
    /// The APNs alert token (hex), from `didRegisterForRemoteNotificationsWithDeviceToken`.
    private(set) var alertToken: String?
    @Published var error: String?

    static let deviceId: String = {
        if let id = ExampleKeychain.read("deviceId"), CallsApi.isValidDeviceId(id) { return id }
        let id = CallsApi.newDeviceId()
        ExampleKeychain.write("deviceId", id)
        return id
    }()

    private init() {
        api = URLSessionCallsAPI(session: session)
        engine = CallsEngine(api: api, deviceId: Self.deviceId)
        engine.delegate = self
        CallsLog.observer = { [weak self] line in
            guard let self else { return }
            let stamp = Date().formatted(date: .omitted, time: .standard)
            self.log.insert("\(stamp) \(line)", at: 0)
            if self.log.count > 300 { self.log.removeLast(self.log.count - 300) }
        }
        #if DEBUG
        engine.bypassCallKit = ProcessInfo.processInfo.environment["LIAISON_CALLS_DEBUG_NO_CALLKIT"] == "1"
        #endif
        Task { self.server = await self.session.server }
    }

    func signIn(server: String, email: String, password: String) async {
        error = nil
        do {
            let origin = try await session.signIn(server: server, email: email, password: password)
            self.server = origin
            CallsLog.log("example_signed_in")
            _ = await CallsEngine.requestMicrophone() // F5: before the first call
            await registerPush()
        } catch {
            self.error = (error as? CallsAPIError)?.userMessage ?? "\(error)"
        }
    }

    func signOut() async {
        if let server, let token = engine.voipToken { try? await api.unregisterVoIP(server: server, token: token) }
        // Deleting the alert row drops its paired VoIP row too (D34); both are named anyway.
        if let server, let alertToken { try? await api.unregisterVoIP(server: server, token: alertToken) }
        await session.signOut()
        server = nil
        voipStatus = "signed out"
        alertStatus = "signed out"
    }

    /// The APNs alert token arrived (AppDelegate): register it, then the VoIP token paired with it.
    func didReceiveAlertToken(_ token: Data) {
        alertToken = token.map { String(format: "%02x", $0) }.joined()
        alertStatus = "token (\(CallsEngine.apsEnvironment)), posting"
        CallsLog.log("alert_token", ["length": alertToken?.count ?? 0, "aps": CallsEngine.apsEnvironment])
        Task { await registerPush() }
    }

    func didFailAlertToken(_ error: Error) {
        alertStatus = "APNs registration failed: \(error.localizedDescription)"
        CallsLog.log("alert_token_failed", ["error": error.localizedDescription])
    }

    /// Alert first, then VoIP (D34, SK2): `POST /api/push/tokens {kind:"alert", app:"native"}`
    /// answers the alert row's id, and the VoIP registration names it as `pairedTokenId`. The
    /// server refuses a VoIP token without one (422), so nothing is sent until both tokens exist.
    func registerPush() async {
        guard let server else { return }
        guard let alertToken else {
            if engine.voipToken != nil { voipStatus = "waiting for the alert token" }
            return
        }
        let environment = CallsEngine.apsEnvironment
        let alertRowId: String
        do {
            alertRowId = try await api.registerAlert(server: server, token: alertToken, environment: environment)
            alertStatus = "registered (\(environment))"
            CallsLog.log("alert_token_posted", ["ok": true])
        } catch {
            alertStatus = "register failed: \(error)"
            CallsLog.log("alert_token_post_failed", ["error": "\(error)"])
            return
        }
        guard let token = engine.voipToken else { return }
        do {
            try await api.registerVoIP(server: server, token: token, environment: environment, pairedTokenId: alertRowId)
            voipStatus = "registered, paired (\(environment))"
            CallsLog.log("voip_token_posted", ["ok": true, "paired": true])
        } catch {
            voipStatus = "register failed: \(error)"
            CallsLog.log("voip_token_post_failed", ["error": "\(error)"])
        }
    }

    func call(threadId: String) async {
        guard let server else { return }
        error = nil
        do {
            try await engine.startCall(server: server, threadId: threadId.trimmingCharacters(in: .whitespaces).lowercased(),
                                       title: "Liaison")
        } catch {
            self.error = (error as? CallsAPIError)?.userMessage ?? "\(error)"
        }
    }

    // MARK: CallsEngineDelegate

    func callsEngine(_ engine: CallsEngine, didUpdateVoIPToken token: String, environment: String) {
        voipStatus = "token (\(environment)), posting"
        Task { await registerPush() }
    }

    func callsEngineDidInvalidateVoIPToken(_ engine: CallsEngine) {
        voipStatus = "token invalidated"
    }

    func callsEngine(_ engine: CallsEngine, didChange call: CallSnapshot) {
        if let e = call.error { error = e }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        // PushKit before any scene: a VoIP push that relaunches a killed app is delivered.
        Host.shared.engine.start()
        // The alert token comes first: the VoIP token is registered paired with its row (D34).
        application.registerForRemoteNotifications()
        #if DEBUG
        Host.shared.debugFromEnvironment()
        #endif
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Host.shared.didReceiveAlertToken(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        Host.shared.didFailAlertToken(error)
    }
}

#if DEBUG
extension Host {
    /// Simulator runs: `SIMCTL_CHILD_LIAISON_CALLS_DEBUG_RING=<payload json>` after 3 s,
    /// `..._AUTOANSWER=<s>`, `..._HANGUP=<s>`; `..._SESSION=<server>|<access token>` signs in without a server.
    func debugFromEnvironment() {
        let env = ProcessInfo.processInfo.environment
        if let s = env["LIAISON_CALLS_DEBUG_SESSION"], let bar = s.firstIndex(of: "|") {
            let server = String(s[..<bar])
            let access = String(s[s.index(after: bar)...])
            Task {
                await session.debugSet(server: server, access: access)
                self.server = server
            }
        }
        guard let raw = env["LIAISON_CALLS_DEBUG_RING"], let data = raw.data(using: .utf8),
              let payload = try? JSONSerialization.jsonObject(with: data) as? [String: String] else { return }
        let answer = env["LIAISON_CALLS_DEBUG_AUTOANSWER"].flatMap(Double.init)
        let hangUp = env["LIAISON_CALLS_DEBUG_HANGUP"].flatMap(Double.init)
        CallsLog.log("debug_ring_scheduled", ["autoAnswer": answer ?? -1, "hangUp": hangUp ?? -1])
        Task {
            try? await Task.sleep(for: .seconds(3))
            engine.debugReportPush(payload)
            guard let answer else { return }
            try? await Task.sleep(for: .seconds(answer))
            engine.debugAnswerRinging()
            guard let hangUp else { return }
            try? await Task.sleep(for: .seconds(hangUp))
            if let live = engine.calls.first { engine.end(callId: live.callId) }
        }
    }
}
#endif
