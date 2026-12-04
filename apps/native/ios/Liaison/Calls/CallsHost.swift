// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import LiaisonCalls
@preconcurrency import LiaisonCore
import UIKit

/// The call screen's server requests through the core's API of the CALL's server.
@MainActor
final class LiveCallServerActions: CallServerActions {
    private let apiFor: (String) -> LiaisonApi?

    init(apiFor: @escaping (String) -> LiaisonApi?) {
        self.apiFor = apiFor
    }

    func callsAvailable(server: String) async -> Bool {
        guard let api = apiFor(server) else { return false }
        return (try? await api.getCallsCapability(traceId: TraceId.shared.next()))?.available ?? false
    }

    func stopTranscription(server: String, callId: String) async -> Bool {
        guard let api = apiFor(server) else { return false }
        do {
            _ = try await api.stopCallTranscription(
                id: callId, body: StopCallTranscriptionRequest(transcription: false), traceId: TraceId.shared.next())
            return true
        } catch {
            return false
        }
    }

    func ring(server: String, callId: String, userIds: [String]) async -> Bool {
        guard let api = apiFor(server) else { return false }
        do {
            _ = try await api.ringCallMembers(id: callId, body: RingCallMembersRequest(userIds: userIds),
                                              traceId: TraceId.shared.next())
            return true
        } catch {
            return false
        }
    }

    func invite(server: String, callId: String, query: String, emailAfterCall: Bool) async -> InviteOutcome {
        guard let api = apiFor(server) else { return .refused(message: nil) }
        do {
            let d = try await api.inviteCallGuest(
                id: callId, body: InviteCallGuestRequest(emailAfterCall: KotlinBoolean(bool: emailAfterCall), name: nil, query: query), traceId: TraceId.shared.next())
            return d.deduped ? .already(email: d.email) : .sent(email: d.email)
        } catch {
            let f = CoreCallsAPI.failure(error)
            return .refused(message: f.status == 0 ? nil : f.message)
        }
    }

    func guests(server: String, callId: String) async -> [CallGuest]? {
        guard let api = apiFor(server) else { return nil }
        guard let items = try? await api.listCallGuests(id: callId, traceId: TraceId.shared.next()) else { return nil }
        return items.map { Self.guest($0) }
    }

    func withdrawGuest(server: String, callId: String, linkId: String) async -> Bool {
        guard let api = apiFor(server) else { return false }
        do {
            _ = try await api.withdrawCallGuest(id: callId, linkId: linkId, traceId: TraceId.shared.next())
            return true
        } catch {
            return false
        }
    }

    /// A guest row as the sheet shows it (an unknown state reads as invited).
    static func guest(_ item: ListCallGuestsDataItem) -> CallGuest {
        CallGuest(id: item.id, name: item.name, email: item.email, state: CallGuest.State(rawValue: item.state.wire) ?? .invited)
    }
}

/// The socket frames the calls care about while the app is awake: `call_ring_cancel`
/// stops a ring on this phone as soon as it is answered, declined or cancelled elsewhere
/// (the engine checks the ring at once instead of waiting for its 2 s poll).
enum CallFrames {
    /// The call id of a `call_ring_cancel` frame, nil for anything else.
    static func ringCancelled(_ event: RealtimeEvent) -> String? {
        guard case .unknown(let u) = onEnum(of: event), u.type == "call_ring_cancel" else { return nil }
        return ringCancelled(raw: u.raw)
    }

    static func ringCancelled(raw: String) -> String? {
        guard let data = raw.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              json["type"] as? String == "call_ring_cancel",
              let id = json["callId"] as? String, !id.isEmpty else { return nil }
        return id
    }
}

/// The engine's delegate: VoIP tokens go to every signed-in server (paired with that
/// server's alert token), call changes to the controller.
@MainActor
final class CallsEngineBridge: CallsEngineDelegate {
    weak var controller: CallsController?
    /// Posts a VoIP token to every signed-in server.
    var registerToken: (_ token: String, _ sandbox: Bool) -> Void = { _, _ in }
    /// Deletes a dead VoIP token's rows on every signed-in server.
    var unregisterToken: (_ token: String) -> Void = { _ in }
    private(set) var voipToken: (token: String, sandbox: Bool)?

    func callsEngine(_ engine: CallsEngine, didUpdateVoIPToken token: String, environment: String) {
        tokenUpdated(token, sandbox: environment == "sandbox")
    }

    func callsEngineDidInvalidateVoIPToken(_ engine: CallsEngine) { tokenInvalidated() }

    func callsEngine(_ engine: CallsEngine, didChange call: CallSnapshot) {
        controller?.engineChanged()
        controller?.callFailed(call)
    }

    func tokenUpdated(_ token: String, sandbox: Bool) {
        voipToken = (token, sandbox)
        registerVoIP()
    }

    /// PushKit dropped the token: this device's VoIP rows go from every signed-in server
    /// (they would ring nothing until APNs feedback pruned them).
    func tokenInvalidated() {
        guard let old = voipToken else { return }
        voipToken = nil
        unregisterToken(old.token)
    }

    /// Posts the VoIP token to every signed-in server (launch, token change, and after
    /// each alert-token registration, which the VoIP row is paired with).
    func registerVoIP() {
        guard let voipToken else { return }
        registerToken(voipToken.token, voipToken.sandbox)
    }
}

/// The app's calls, made once at launch: the engine (whose PushKit registry must exist
/// before the first scene, so the app delegate starts it), its bridge and the controller.
@MainActor
enum AppCalls {
    private(set) static var engine: CallsEngine?
    private(set) static var bridge: CallsEngineBridge?

    static func make(servers: ServerStore) -> CallsController {
        let apiFor: @MainActor @Sendable (String) -> LiaisonApi? = { origin in
            guard let address = servers.servers.first(where: { $0.origin == origin }),
                  let client = servers.client(for: address) as? LiveServerClient, client.hasSession else { return nil }
            return client.api
        }
        let engine = CallsEngine(api: CoreCallsAPI(apiFor: { CoreCallsAPI.Ref(api: apiFor($0)) }), deviceId: deviceId())
        let bridge = CallsEngineBridge()
        let signedIn = { servers.servers.compactMap { servers.client(for: $0) as? LiveServerClient }.filter(\.hasSession) }
        bridge.registerToken = { token, sandbox in
            for client in signedIn() { Task { await client.registerVoIP(token: token, sandbox: sandbox) } }
        }
        bridge.unregisterToken = { token in
            for client in signedIn() { Task { await client.unregisterVoIP(token: token) } }
        }
        engine.delegate = bridge
        let controller = CallsController(engine: engine, server: LiveCallServerActions(apiFor: apiFor))
        bridge.controller = controller
        engine.appCallScreen = { [weak controller] (snapshot: CallSnapshot) in controller?.handOff(snapshot) }
        self.engine = engine
        self.bridge = bridge
        return controller
    }

    /// From `application(_:didFinishLaunchingWithOptions:)`.
    static func start() { engine?.start() }

    /// A server's socket saw `call_ring_cancel` (LiveServerClient's realtime session).
    static func ringCancelled(callId: String) { bridge?.controller?.ringCancelled(callId: callId) }

    /// The calls device id: made once, kept, the same for every server (letters, digits, `-`).
    private static func deviceId() -> String {
        let key = "liaison.native.calls.deviceId"
        if let id = UserDefaults.standard.string(forKey: key) { return id }
        let id = UUID().uuidString.lowercased()
        UserDefaults.standard.set(id, forKey: key)
        return id
    }
}
