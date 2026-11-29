#if os(iOS)
import AVFoundation
import CallKit
import Foundation
import LiveKit
import PushKit
import UIKit

/// SPIKE T0.5 (branch spike/ios-calls, never landed).
///
/// PushKit VoIP token -> scratch server. Every VoIP push -> `reportNewIncomingCall`
/// inside the PushKit callback (Apple kills apps that do not). Answer -> LiveKit
/// connects to the `url` + `token` carried in the push (spike shortcut; the product
/// fetches them from the API). Audio session per D28. Transcript chunks from the
/// local audio track renderer (ChunkWriter). Ring cancel by polling
/// `<scratch>/ring/<callId>` every 2 s (D18). Every state change is logged.
public final class CallsManager: NSObject {
    public static let shared = CallsManager()

    private let log = ScratchClient.shared
    private var registry: PKPushRegistry?
    private let provider: CXProvider
    private let callController = CXCallController()
    public private(set) var voipToken: String?

    fileprivate final class ActiveCall {
        let uuid: UUID
        let callId: String
        let url: String?
        let token: String?
        let caller: String
        var answered = false
        var ended = false
        var room: Room?
        var writer: ChunkWriter?
        var answeredAt: Date?
        var probeTrack: LocalAudioTrack?
        init(uuid: UUID, callId: String, url: String?, token: String?, caller: String) {
            self.uuid = uuid; self.callId = callId; self.url = url; self.token = token; self.caller = caller
        }
    }

    fileprivate var calls: [UUID: ActiveCall] = [:]
    private var ringTimer: Timer?
    private var started = false
    /// Simulator only: the iOS Simulator has no CallKit service (callsourcehost XPC is
    /// interrupted, reportNewIncomingCall never completes), so the debug path can run
    /// the same answer/audio/LiveKit/chunk/poll code with CallKit bypassed.
    private var bypassCallKit = false
    private var chunkSeconds: Double = 30

    private override init() {
        let config = CXProviderConfiguration()
        config.supportsVideo = true
        config.maximumCallGroups = 1
        config.maximumCallsPerCallGroup = 1
        config.supportedHandleTypes = [.generic]
        config.includesCallsInRecents = false
        provider = CXProvider(configuration: config)
        super.init()
        provider.setDelegate(self, queue: nil) // main queue
    }

    /// Called from `application(_:didFinishLaunchingWithOptions:)`, so a VoIP push
    /// that relaunches a killed app finds the registry before the scene connects.
    public func start(launchedInBackground: Bool) {
        guard !started else { return }
        started = true
        log.log("app_launch", ["background": launchedInBackground,
                               "state": UIApplication.shared.applicationState.rawValue,
                               "aps": Self.apsEnvironment ?? "unknown",
                               "build": Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?",
                               "scratch": log.baseURL ?? "none",
                               "mic": Self.micPermission])
        // D28 step 1: the SDK must not touch the session; the engine stays off
        // until CallKit activates the session.
        AudioManager.shared.audioSession.isAutomaticConfigurationEnabled = false
        do {
            try AudioManager.shared.setEngineAvailability(.none)
            log.log("audio_engine_availability", ["value": "none", "where": "launch"])
        } catch {
            log.log("audio_engine_availability_failed", ["value": "none", "error": "\(error)"])
        }
        NotificationCenter.default.addObserver(self, selector: #selector(routeChanged(_:)),
                                               name: AVAudioSession.routeChangeNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(interrupted(_:)),
                                               name: AVAudioSession.interruptionNotification, object: nil)
        let r = PKPushRegistry(queue: .main)
        r.delegate = self
        r.desiredPushTypes = [.voIP]
        registry = r
        log.log("pushkit_registry_created")
        #if DEBUG
        debugStartFromEnvironment()
        #endif
    }

    /// `liaison://calls-spike?scratch=<url>` sets the scratch server;
    /// `&ring=1` asks the scratch server for a ring payload and runs it through the
    /// same path a VoIP push takes (fallback if the push does not arrive).
    public func handle(url: URL) -> Bool {
        guard url.scheme == "liaison", url.host == "calls-spike" else { return false }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        if let s = items.first(where: { $0.name == "scratch" })?.value { log.setBaseURL(s) }
        log.log("deeplink", ["url": url.absoluteString.prefix(200).description, "mic": Self.micPermission])
        // A call answered from the lock screen cannot show the microphone prompt: ask now,
        // while the app is in front (the QR step of the runbook).
        AVAudioSession.sharedInstance().requestRecordPermission { [weak self] granted in
            self?.log.log("mic_permission", ["granted": granted])
        }
        postToken()
        if items.contains(where: { $0.name == "ring" && $0.value == "1" }) { fetchDebugRing(autoAnswer: nil, hangUp: nil) }
        return true
    }

    public var status: [String: Any] {
        ["voipToken": voipToken ?? "", "scratch": log.baseURL ?? "", "aps": Self.apsEnvironment ?? "unknown",
         "calls": calls.count]
    }

    public func setScratch(_ url: String) {
        log.setBaseURL(url)
        postToken()
    }

    private func postToken() {
        guard let voipToken else { return }
        log.postJSON("/token", ["token": voipToken, "kind": "voip", "aps": Self.apsEnvironment ?? "unknown",
                                "bundle": Bundle.main.bundleIdentifier ?? "?",
                                "build": Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"]) { [weak self] ok in
            self?.log.log("voip_token_posted", ["ok": ok])
        }
    }

    // MARK: Incoming call (shared by PushKit and the debug/deep-link paths)

    private func reportIncoming(_ payload: [AnyHashable: Any], source: String, completion: @escaping () -> Void) {
        if let s = payload["scratch"] as? String, !s.isEmpty, s != log.baseURL { log.setBaseURL(s) }
        let callId = (payload["callId"] as? String) ?? "unknown-\(Int(Date().timeIntervalSince1970))"
        let caller = (payload["caller"] as? String) ?? "Liaison call"
        let uuid = UUID()
        let call = ActiveCall(uuid: uuid, callId: callId, url: payload["url"] as? String,
                              token: payload["token"] as? String, caller: caller)
        calls[uuid] = call
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: caller)
        update.localizedCallerName = caller
        update.hasVideo = (payload["video"] as? Bool) ?? false
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        update.supportsDTMF = false
        log.log("report_incoming_call", ["callId": callId, "uuid": uuid.uuidString, "source": source,
                                         "appState": UIApplication.shared.applicationState.rawValue,
                                         "hasLiveKit": call.url != nil && call.token != nil,
                                         "callkit": !bypassCallKit])
        if bypassCallKit {
            log.log("callkit_bypassed_ringing", ["callId": callId])
            startRingPoll()
            completion()
            return
        }
        provider.reportNewIncomingCall(with: uuid, update: update) { [weak self] error in
            guard let self else { completion(); return }
            if let error {
                self.log.log("report_incoming_call_failed", ["callId": callId, "error": "\(error)"])
                self.calls[uuid] = nil
            } else {
                self.log.log("callkit_ringing", ["callId": callId])
                self.startRingPoll()
                if call.url == nil || call.token == nil {
                    self.log.log("payload_missing_livekit", ["callId": callId])
                }
            }
            completion()
        }
    }

    // MARK: Ring cancel poll (D18)

    private func startRingPoll() {
        guard ringTimer == nil else { return }
        let t = Timer(timeInterval: 2, repeats: true) { [weak self] _ in self?.pollRings() }
        RunLoop.main.add(t, forMode: .common)
        ringTimer = t
        log.log("ring_poll_started")
    }

    private func stopRingPollIfIdle() {
        if !calls.values.contains(where: { !$0.answered && !$0.ended }) {
            ringTimer?.invalidate()
            ringTimer = nil
            log.log("ring_poll_stopped")
        }
    }

    private func pollRings() {
        for call in calls.values where !call.answered && !call.ended {
            log.getJSON("/ring/\(call.callId)") { [weak self] obj in
                DispatchQueue.main.async { self?.applyRing(obj, to: call) }
            }
        }
    }

    private func applyRing(_ obj: [String: Any]?, to call: ActiveCall) {
        guard !call.answered, !call.ended, let state = obj?["state"] as? String else { return }
        let reason: CXCallEndedReason?
        switch state {
        case "answered", "answered_elsewhere": reason = .answeredElsewhere
        case "declined": reason = .declinedElsewhere
        case "cancelled": reason = .remoteEnded
        case "expired": reason = .unanswered
        default: reason = nil
        }
        guard let reason else { return }
        call.ended = true
        if !bypassCallKit { provider.reportCall(with: call.uuid, endedAt: Date(), reason: reason) }
        log.log("ring_ended_by_poll", ["callId": call.callId, "state": state, "reason": reason.rawValue])
        calls[call.uuid] = nil
        stopRingPollIfIdle()
    }

    // MARK: LiveKit

    private func connect(_ call: ActiveCall) {
        let writer = ChunkWriter(prefix: call.callId, chunkSeconds: chunkSeconds)
        call.writer = writer
        writer.onEvent = { [weak self] e, d in
            var d = d; d["callId"] = call.callId
            self?.log.log(e, d)
        }
        writer.onChunk = { [weak self] chunk in self?.upload(chunk, call: call) }
        guard let url = call.url, let token = call.token else {
            log.log("livekit_skip_no_credentials", ["callId": call.callId])
            if bypassCallKit { startLocalRecordingProbe(call, writer: writer) }
            return
        }
        let room = Room(delegate: self)
        call.room = room
        Task {
            let t0 = Date()
            self.log.log("livekit_connecting", ["callId": call.callId, "url": url])
            do {
                try await room.connect(url: url, token: token)
                self.log.log("livekit_connected", ["callId": call.callId, "ms": Int(Date().timeIntervalSince(t0) * 1000),
                                                   "room": room.name ?? "?", "remotes": room.remoteParticipants.count])
                try await room.localParticipant.setMicrophone(enabled: true)
                self.log.log("livekit_mic_published", ["callId": call.callId,
                                                       "msSinceAnswer": call.answeredAt.map { Int(Date().timeIntervalSince($0) * 1000) } ?? -1])
                if let track = room.localParticipant.localAudioTracks.first?.track as? LocalAudioTrack {
                    track.add(audioRenderer: RendererBridge(writer: writer))
                    self.log.log("renderer_attached", ["callId": call.callId])
                } else {
                    self.log.log("renderer_no_local_track", ["callId": call.callId])
                }
            } catch {
                self.log.log("livekit_connect_failed", ["callId": call.callId, "error": "\(error)"])
            }
        }
    }

    /// Simulator without a LiveKit server: the same renderer -> ChunkWriter -> upload
    /// path, fed by LiveKit's own capture engine (`startLocalRecording`) instead of a
    /// published track. Same AudioManager, same renderer hook.
    private func startLocalRecordingProbe(_ call: ActiveCall, writer: ChunkWriter) {
        let track = LocalAudioTrack.createTrack()
        call.probeTrack = track
        track.add(audioRenderer: RendererBridge(writer: writer))
        do {
            try AudioManager.shared.startLocalRecording()
            log.log("probe_local_recording_started", ["callId": call.callId])
        } catch {
            log.log("probe_local_recording_failed", ["callId": call.callId, "error": "\(error)"])
        }
    }

    private func upload(_ chunk: ChunkWriter.Chunk, call: ActiveCall) {
        let size = (try? FileManager.default.attributesOfItem(atPath: chunk.url.path)[.size] as? Int) ?? 0
        log.log("chunk_written", ["callId": call.callId, "seq": chunk.seq, "durationMs": chunk.durationMs,
                                  "bytes": size, "peak": chunk.peak, "writer": chunk.writer, "startMs": chunk.startMs])
        let bg = UIApplication.shared.beginBackgroundTask(withName: "chunk-\(chunk.seq)")
        let path = "/chunk?callId=\(call.callId)&seq=\(chunk.seq)&startMs=\(chunk.startMs)&durationMs=\(chunk.durationMs)&writer=\(chunk.writer)"
        log.upload(path, file: chunk.url, contentType: "audio/mp4") { [weak self] ok, code in
            self?.log.log("chunk_uploaded", ["callId": call.callId, "seq": chunk.seq, "ok": ok, "status": code])
            try? FileManager.default.removeItem(at: chunk.url)
            DispatchQueue.main.async { UIApplication.shared.endBackgroundTask(bg) }
        }
    }

    private func teardown(_ call: ActiveCall, why: String) {
        let room = call.room
        let writer = call.writer
        call.room = nil
        call.writer = nil
        if call.probeTrack != nil {
            call.probeTrack = nil
            do { try AudioManager.shared.stopLocalRecording() } catch { log.log("probe_stop_failed", ["error": "\(error)"]) }
        }
        let bg = UIApplication.shared.beginBackgroundTask(withName: "call-teardown")
        writer?.stop { [weak self] in
            self?.log.log("writer_stopped", ["callId": call.callId])
        }
        Task {
            await room?.disconnect()
            self.log.log("livekit_disconnected", ["callId": call.callId, "why": why])
            try? await Task.sleep(nanoseconds: 8_000_000_000) // let the last chunk upload
            await MainActor.run { UIApplication.shared.endBackgroundTask(bg) }
        }
    }

    // MARK: Audio route / interruptions (proves speaker / Bluetooth routing)

    @objc private func routeChanged(_ note: Notification) {
        let s = AVAudioSession.sharedInstance()
        let reason = (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt) ?? 0
        log.log("audio_route", ["reason": reason, "category": s.category.rawValue, "mode": s.mode.rawValue,
                                "outputs": s.currentRoute.outputs.map { "\($0.portType.rawValue):\($0.portName)" },
                                "inputs": s.currentRoute.inputs.map { "\($0.portType.rawValue):\($0.portName)" }])
    }

    @objc private func interrupted(_ note: Notification) {
        log.log("audio_interruption", ["type": (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) ?? 99])
    }

    static var micPermission: String {
        switch AVAudioSession.sharedInstance().recordPermission {
        case .granted: return "granted"
        case .denied: return "denied"
        default: return "undetermined"
        }
    }

    static var apsEnvironment: String? {
        #if targetEnvironment(simulator)
        return "simulator"
        #else
        guard let path = Bundle.main.path(forResource: "embedded", ofType: "mobileprovision"),
              let data = FileManager.default.contents(atPath: path),
              let text = String(data: data, encoding: .isoLatin1),
              let r = text.range(of: "<key>aps-environment</key>") else { return "production" } // App Store/TestFlight builds carry no profile
        let rest = text[r.upperBound...]
        guard let a = rest.range(of: "<string>"), let b = rest.range(of: "</string>") else { return nil }
        return String(rest[a.upperBound..<b.lowerBound])
        #endif
    }

    // MARK: Debug / fallback trigger (same path as a VoIP push)

    /// GET `<scratch>/debug/push` returns the payload a VoIP push would carry.
    private func fetchDebugRing(autoAnswer: Double?, hangUp: Double?) {
        log.getJSON("/debug/push") { [weak self] obj in
            DispatchQueue.main.async {
                guard let self else { return }
                guard let obj else { self.log.log("debug_push_fetch_failed"); return }
                self.reportIncoming(obj, source: "debug") {
                    guard let autoAnswer else { return }
                    DispatchQueue.main.asyncAfter(deadline: .now() + autoAnswer) {
                        guard let call = self.calls.values.first(where: { !$0.answered && !$0.ended }) else {
                            self.log.log("debug_autoanswer_no_call"); return
                        }
                        self.request(CXAnswerCallAction(call: call.uuid), what: "answer")
                        if let hangUp {
                            DispatchQueue.main.asyncAfter(deadline: .now() + hangUp) {
                                self.request(CXEndCallAction(call: call.uuid), what: "end")
                            }
                        }
                    }
                }
            }
        }
    }

    private func request(_ action: CXAction, what: String) {
        if bypassCallKit {
            log.log("debug_direct_\(what)")
            if let a = action as? CXAnswerCallAction, let call = calls[a.callUUID] {
                answer(call)
                // What CallKit does after the answer action is fulfilled.
                let s = AVAudioSession.sharedInstance()
                do { try s.setActive(true) } catch { log.log("debug_session_activate_failed", ["error": "\(error)"]) }
                activateAudio(s)
            } else if let e = action as? CXEndCallAction, let call = calls[e.callUUID] {
                end(call)
                try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
                deactivateAudio()
            }
            return
        }
        callController.request(CXTransaction(action: action)) { [weak self] error in
            self?.log.log("debug_request_\(what)", ["error": error.map { "\($0)" } ?? "none"])
        }
    }

    #if DEBUG
    /// Simulator runs: `SIMCTL_CHILD_LIAISON_CALLS_SCRATCH=<url>`,
    /// `SIMCTL_CHILD_LIAISON_CALLS_DEBUG_RING=1`, `..._AUTOANSWER=<s>`, `..._HANGUP=<s>`.
    private func debugStartFromEnvironment() {
        let env = ProcessInfo.processInfo.environment
        if let s = env["LIAISON_CALLS_SCRATCH"] { log.setBaseURL(s) }
        bypassCallKit = env["LIAISON_CALLS_DEBUG_NO_CALLKIT"] == "1"
        if let c = env["LIAISON_CALLS_DEBUG_CHUNK_SECONDS"].flatMap(Double.init) { chunkSeconds = c }
        guard env["LIAISON_CALLS_DEBUG_RING"] == "1" else { return }
        let answer = env["LIAISON_CALLS_DEBUG_AUTOANSWER"].flatMap(Double.init)
        let hangUp = env["LIAISON_CALLS_DEBUG_HANGUP"].flatMap(Double.init)
        log.log("debug_ring_scheduled", ["autoAnswer": answer ?? -1, "hangUp": hangUp ?? -1])
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { self.fetchDebugRing(autoAnswer: answer, hangUp: hangUp) }
    }
    #endif
}

/// The renderer holds the writer only; LiveKit calls it on its audio thread.
private final class RendererBridge: AudioRenderer, @unchecked Sendable {
    let writer: ChunkWriter
    init(writer: ChunkWriter) { self.writer = writer }
    func render(pcmBuffer: AVAudioPCMBuffer) { writer.append(pcmBuffer) }
}

// MARK: - PushKit

extension CallsManager: PKPushRegistryDelegate {
    public func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
        let token = pushCredentials.token.map { String(format: "%02x", $0) }.joined()
        voipToken = token
        log.log("voip_token", ["prefix": String(token.prefix(8)), "length": token.count])
        postToken()
    }

    public func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        voipToken = nil
        log.log("voip_token_invalidated")
    }

    public func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload,
                             for type: PKPushType, completion: @escaping () -> Void) {
        log.log("voip_push_received", ["appState": UIApplication.shared.applicationState.rawValue,
                                       "keys": payload.dictionaryPayload.keys.map { "\($0)" }])
        // F3: if CallKit never answers, still release PushKit after 5 s.
        var done = false
        let finish = { if !done { done = true; completion() } }
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
            if !done { self?.log.log("pushkit_completion_timeout") }
            finish()
        }
        reportIncoming(payload.dictionaryPayload, source: "pushkit") { DispatchQueue.main.async { finish() } }
    }
}

// MARK: - CallKit

extension CallsManager: CXProviderDelegate {
    public func providerDidReset(_ provider: CXProvider) {
        log.log("callkit_provider_reset")
        for call in calls.values { teardown(call, why: "provider_reset") }
        calls.removeAll()
        stopRingPollIfIdle()
    }

    public func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        guard let call = calls[action.callUUID] else { action.fail(); return }
        answer(call)
        action.fulfill()
    }

    fileprivate func answer(_ call: ActiveCall) {
        call.answered = true
        call.answeredAt = Date()
        log.log("callkit_answer", ["callId": call.callId, "appState": UIApplication.shared.applicationState.rawValue,
                                   "mic": Self.micPermission])
        stopRingPollIfIdle()
        log.postJSON("/ring/\(call.callId)/answer", ["device": UIDevice.current.name])
        connect(call) // signalling only: the audio engine stays off until didActivate
    }

    public func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        guard let call = calls[action.callUUID] else { action.fulfill(); return }
        end(call)
        action.fulfill()
    }

    fileprivate func end(_ call: ActiveCall) {
        log.log(call.answered ? "callkit_hangup" : "callkit_decline", ["callId": call.callId])
        if !call.answered { log.postJSON("/ring/\(call.callId)/decline", [:]) }
        call.ended = true
        teardown(call, why: call.answered ? "local_hangup" : "declined")
        calls[call.uuid] = nil
        stopRingPollIfIdle()
    }

    public func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        let call = calls[action.callUUID]
        log.log("callkit_mute", ["muted": action.isMuted])
        Task { try? await call?.room?.localParticipant.setMicrophone(enabled: !action.isMuted) }
        action.fulfill()
    }

    public func provider(_ provider: CXProvider, timedOutPerforming action: CXAction) {
        log.log("callkit_action_timeout", ["action": "\(type(of: action))"])
    }

    /// D28 step 2: CallKit activated the session; configure it, then let the
    /// engine run.
    public func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        activateAudio(audioSession)
    }

    fileprivate func activateAudio(_ audioSession: AVAudioSession) {
        let since = calls.values.first(where: { $0.answered })?.answeredAt.map { Int(Date().timeIntervalSince($0) * 1000) } ?? -1
        do {
            try audioSession.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetooth])
            try AudioManager.shared.setEngineAvailability(.default)
            log.log("callkit_audio_activated", ["msSinceAnswer": since, "category": audioSession.category.rawValue,
                                                "mode": audioSession.mode.rawValue,
                                                "outputs": audioSession.currentRoute.outputs.map { $0.portType.rawValue }])
        } catch {
            log.log("callkit_audio_activate_failed", ["error": "\(error)"])
        }
    }

    /// D28 step 3: the engine off again.
    public func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        deactivateAudio()
    }

    fileprivate func deactivateAudio() {
        do {
            try AudioManager.shared.setEngineAvailability(.none)
            log.log("callkit_audio_deactivated")
        } catch {
            log.log("callkit_audio_deactivate_failed", ["error": "\(error)"])
        }
    }
}

// MARK: - LiveKit room events

extension CallsManager: RoomDelegate {
    public func room(_ room: Room, didUpdateConnectionState connectionState: ConnectionState, from oldConnectionState: ConnectionState) {
        log.log("livekit_state", ["from": "\(oldConnectionState)", "to": "\(connectionState)"])
    }

    public func room(_ room: Room, participantDidConnect participant: RemoteParticipant) {
        log.log("livekit_participant_joined", ["identity": participant.identity?.stringValue ?? "?"])
    }

    public func room(_ room: Room, participantDidDisconnect participant: RemoteParticipant) {
        log.log("livekit_participant_left", ["identity": participant.identity?.stringValue ?? "?"])
    }

    public func room(_ room: Room, participant: RemoteParticipant, didSubscribeTrack publication: RemoteTrackPublication) {
        log.log("livekit_remote_track_subscribed", ["identity": participant.identity?.stringValue ?? "?",
                                                    "kind": "\(publication.kind)"])
    }

    public func room(_ room: Room, didDisconnectWithError error: LiveKitError?) {
        log.log("livekit_room_disconnected", ["error": error.map { "\($0)" } ?? "none"])
        DispatchQueue.main.async {
            guard let call = self.calls.values.first(where: { $0.room === room }) else { return }
            call.ended = true
            if !self.bypassCallKit { self.provider.reportCall(with: call.uuid, endedAt: Date(), reason: .remoteEnded) }
            self.teardown(call, why: "room_disconnected")
            self.calls[call.uuid] = nil
        }
    }
}
#endif
