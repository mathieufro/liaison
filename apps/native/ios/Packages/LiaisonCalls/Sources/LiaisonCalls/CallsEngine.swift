// SPDX-License-Identifier: FSL-1.1-ALv2
#if os(iOS)
@preconcurrency import AVFoundation
@preconcurrency import CallKit
import Foundation
import LiaisonCallsCore
@preconcurrency import LiveKit
@preconcurrency import PushKit
import UIKit

/// What the engine tells its host.
@MainActor public protocol CallsEngineDelegate: AnyObject {
    /// PushKit gave this phone a VoIP token (hex) for `environment` ("sandbox" or
    /// "production"). The host posts it to every signed-in server:
    /// `POST /api/push/tokens {platform:"ios", token, kind:"voip", environment, pairedTokenId, app:"native"}`.
    func callsEngine(_ engine: CallsEngine, didUpdateVoIPToken token: String, environment: String)
    func callsEngineDidInvalidateVoIPToken(_ engine: CallsEngine)
    /// Every change of a call, its end included (`phase == .ended`).
    func callsEngine(_ engine: CallsEngine, didChange call: CallSnapshot)
}

public struct CallsEngineConfiguration: Sendable {
    /// Transcript chunk length (S9).
    public var chunkSeconds: Double = 30
    /// The app's name on the CallKit screen comes from the bundle; this is the icon (template PNG), if any.
    public var iconTemplateImageData: Data?

    public init(chunkSeconds: Double = 30, iconTemplateImageData: Data? = nil) {
        self.chunkSeconds = chunkSeconds
        self.iconTemplateImageData = iconTemplateImageData
    }
}

/// THE iPHONE'S CALL ENGINE (spec C5, D11, D18, D28).
///
/// - PushKit: the registry exists from `start()` (call it from
///   `application(_:didFinishLaunchingWithOptions:)`: a VoIP push that relaunches a
///   killed app is delivered only to a registry made before the first scene). The
///   token goes to the delegate; the host posts it.
/// - Every VoIP push is reported to CallKit in the PushKit callback, a payload that
///   does not parse included (reported, then ended as failed): Apple stops VoIP
///   delivery to an app that does not. PushKit is released after 5 s even if
///   CallKit never answers (F3), and that ring is ended.
/// - While ringing: `GET /api/calls/:id/ring` every 2 s, at once on `ringChanged`
///   (the host's socket saw a cancel); answered or declined elsewhere, cancelled,
///   expired end the CXCall with its reason (RingMachine, D18).
/// - Answer -> `join` -> LiveKit. The audio session follows CallKit (D28): automatic
///   configuration off and the engine off from `start()`; `.playAndRecord` /
///   `.voiceChat` and the engine on in `didActivate`; off in `didDeactivate`. An
///   engine that cannot start (no input, mic refused, F2) ends the call with an error.
/// - Transcript audio from the local audio track renderer -> ChunkWriter (30 s AAC
///   M4A, 1 s overlap) -> `upload` with x-call-device/seq/captured-at/duration-ms/final;
///   leaving sends the last chunk as final and `leave {finalSeq}` (D17).
/// - Outgoing calls (`startCall`) and answers from the host's UI go through CallKit
///   too, so CallKit owns the audio session either way.
@MainActor
public final class CallsEngine: NSObject, ObservableObject {
    public weak var delegate: (any CallsEngineDelegate)?
    /// The calls in progress (ringing, connecting, connected).
    @Published public private(set) var calls: [CallSnapshot] = []
    public private(set) var voipToken: String?
    /// A call's close (its last transcript chunk, then `/leave`) is still running; the
    /// next call's join or start waits for it (CallSequence).
    @Published public private(set) var closing = false

    private let api: any CallsAPI
    private let deviceId: String
    private let configuration: CallsEngineConfiguration
    private var registry: PKPushRegistry?
    private let provider: CXProvider
    private let callController = CXCallController()
    private var started = false
    private var pollTask: Task<Void, Never>?
    private var observers: [NSObjectProtocol] = []
    /// Simulator: no CallKit service there (F1). DEBUG builds only, by the host.
    public var bypassCallKit = false
    /// The app's own call screen (its conversation's call screen), or nil to keep the
    /// system one only. The engine calls it with the live call when the app should show
    /// that screen: the call was answered or started (connecting or connected) while the
    /// app is in front and the phone unlocked, or the person came back to the app during
    /// the call (tapping the app in the CallKit screen, or unlocking with the app in
    /// front). A locked phone stays on the system call screen. It may be called again
    /// for the same call: showing a screen already shown changes nothing.
    public var appCallScreen: (@MainActor (CallSnapshot) -> Void)?

    @MainActor final class Call {
        let uuid: UUID
        var snapshot: CallSnapshot
        let ring: RingMachine?
        var reported = false
        var grant: CallsApi.JoinGrant?
        var room: Room?
        var writer: ChunkWriter?
        var uploads: ChunkUploadQueue?
        fileprivate var renderer: RendererBridge?
        var offsetMs: Int64 = 0
        var answeredAt: Date?
        var leaving = false
        /// The app's call screen was shown for this call's live phase (once per call).
        var handedOff = false

        init(uuid: UUID, snapshot: CallSnapshot, ring: RingMachine?) {
            self.uuid = uuid
            self.snapshot = snapshot
            self.ring = ring
        }
        var callId: String { snapshot.callId }
        var server: String { snapshot.server }
    }

    private var table: [UUID: Call] = [:]
    private let sequence = CallSequence()

    /// `deviceId`: this phone's calls device id (spec "Device id": made once, kept;
    /// letters, digits, `_` and `-`, at most 64), the same one for every server.
    public init(api: any CallsAPI, deviceId: String, configuration: CallsEngineConfiguration = .init()) {
        precondition(CallsApi.isValidDeviceId(deviceId), "deviceId must match [A-Za-z0-9_-]{1,64}")
        self.api = api
        self.deviceId = deviceId
        self.configuration = configuration
        let config = CXProviderConfiguration()
        config.supportsVideo = true
        config.maximumCallGroups = 1
        config.maximumCallsPerCallGroup = 1
        config.supportedHandleTypes = [.generic]
        config.includesCallsInRecents = false
        config.iconTemplateImageData = configuration.iconTemplateImageData
        provider = CXProvider(configuration: config)
        super.init()
        provider.setDelegate(self, queue: nil) // main queue
    }

    // MARK: Launch

    /// From `application(_:didFinishLaunchingWithOptions:)`.
    public func start() {
        guard !started else { return }
        started = true
        CallsLog.log("app_launch", ["state": UIApplication.shared.applicationState.rawValue,
                                    "build": Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?",
                                    "mic": Self.micPermission])
        // D28 step 1: the SDK never configures the session itself, and its engine
        // stays off until CallKit activates the session.
        AudioManager.shared.audioSession.isAutomaticConfigurationEnabled = false
        do {
            try AudioManager.shared.setEngineAvailability(.none)
            CallsLog.log("audio_engine_availability", ["value": "none", "where": "launch"])
        } catch {
            CallsLog.log("audio_engine_availability_failed", ["error": "\(error)"])
        }
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { note in
            let reason = (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt) ?? 0
            let outputs = AVAudioSession.sharedInstance().currentRoute.outputs.map { "\($0.portType.rawValue):\($0.portName)" }
            CallsLog.log("audio_route", ["reason": reason, "outputs": outputs])
        })
        // Back to the app during a call (the CallKit screen's app button, the app
        // switcher, an unlock with the app in front): the app's call screen.
        for name in [UIApplication.didBecomeActiveNotification, UIApplication.protectedDataDidBecomeAvailableNotification] {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.offerAppCallScreen(returning: true) }
            })
        }
        let r = PKPushRegistry(queue: .main)
        r.delegate = self
        r.desiredPushTypes = [.voIP]
        registry = r
        CallsLog.log("pushkit_registry_created")
    }

    // MARK: Rings

    /// A ring the host learned of another way (its socket's `call_ring` frame while
    /// the app is open): rung through CallKit once, whether or not a VoIP push also comes.
    /// `payload` has the VoIP push's keys (apps/api push/sender.ts `apnsRingBody`).
    public func reportRing(_ payload: [String: String]) {
        reportIncoming(payload, source: "host") {}
    }

    /// The host's socket saw a `call_ring_cancel` or a call event: check that ring now.
    public func ringChanged(callId: String) {
        guard let call = table.values.first(where: { $0.callId == callId }) else { return }
        poll(call)
    }

    private func reportIncoming(_ payload: [AnyHashable: Any], source: String, completion done: @escaping () -> Void) {
        let release = Release(done)
        let completion: @Sendable () -> Void = { _ = release.fire() }
        let uuid = UUID()
        switch RingPayload.parse(payload) {
        case let .unusable(reason, caller):
            CallsLog.log("ring_payload_unusable", ["reason": reason, "source": source])
            guard source == "pushkit" else { completion(); return }
            // Apple: every VoIP push reports a call. Report it, end it.
            provider.reportNewIncomingCall(with: uuid, update: Self.update(caller: caller)) { [provider] _ in
                provider.reportCall(with: uuid, endedAt: Date(), reason: .failed)
                completion()
            }
        case let .ring(ring):
            if let held = table.values.first(where: { $0.callId == ring.callId }) {
                CallsLog.log("ring_duplicate", ["callId": ring.callId, "source": source])
                guard DuplicateRing.mustReport(source: source), !bypassCallKit else { completion(); return }
                // Apple: every VoIP push reports a call, a duplicate too (iOS ends an app
                // that does not, then stops its VoIP pushes). The held call's uuid: CallKit
                // refuses it as already known, which reports the push and changes nothing.
                provider.reportNewIncomingCall(with: held.uuid, update: Self.update(caller: ring.callerName)) { _ in
                    completion()
                }
                return
            }
            let snapshot = CallSnapshot(callId: ring.callId, threadId: ring.threadId, server: ring.server,
                                        title: ring.callerName, incoming: true, phase: .ringing, micEnabled: true,
                                        cameraEnabled: false, speaker: false, transcription: false, recorder: "idle")
            let call = Call(uuid: uuid, snapshot: snapshot, ring: RingMachine(callId: ring.callId, expiresAt: ring.expiresAt))
            table[uuid] = call
            CallsLog.log("report_incoming_call", ["callId": ring.callId, "source": source,
                                                  "appState": UIApplication.shared.applicationState.rawValue,
                                                  "callkit": !bypassCallKit])
            publish(call)
            if bypassCallKit {
                call.reported = true
                startPolling()
                completion()
                return
            }
            provider.reportNewIncomingCall(with: uuid, update: Self.update(caller: ring.callerName)) { error in
                MainActor.assumeIsolated {
                    if let error {
                        // Do Not Disturb, a blocked caller, a call already on: no ring.
                        CallsLog.log("report_incoming_call_failed", ["callId": ring.callId, "error": "\(error)"])
                        self.drop(call)
                        self.stopPollingIfIdle()
                    } else {
                        call.reported = true
                        CallsLog.log("callkit_ringing", ["callId": ring.callId])
                        self.startPolling()
                    }
                }
                completion()
            }
        }
    }

    static func update(caller: String, video: Bool = false) -> CXCallUpdate {
        let u = CXCallUpdate()
        u.remoteHandle = CXHandle(type: .generic, value: caller)
        u.localizedCallerName = caller
        u.hasVideo = video
        u.supportsHolding = false
        u.supportsGrouping = false
        u.supportsUngrouping = false
        u.supportsDTMF = false
        return u
    }

    // MARK: Ring poll (D18)

    private func startPolling() {
        guard pollTask == nil else { return }
        CallsLog.log("ring_poll_started")
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                self?.pollRings()
                try? await Task.sleep(for: .seconds(RingMachine.pollInterval))
            }
        }
    }

    private func stopPollingIfIdle() {
        guard pollTask != nil, !table.values.contains(where: { $0.ring?.isRinging == true }) else { return }
        pollTask?.cancel()
        pollTask = nil
        CallsLog.log("ring_poll_stopped")
    }

    private func pollRings() {
        for call in table.values where call.ring?.isRinging == true {
            if let ring = call.ring, case let .end(reason) = ring.tick(now: Date()) {
                endRing(call, reason: reason, by: "deadline", state: nil)
                continue
            }
            poll(call)
        }
    }

    private func poll(_ call: Call) {
        guard call.ring?.isRinging == true else { return }
        let api = api
        let server = call.server
        let callId = call.callId
        Task {
            let answer = await api.ring(server: server, callId: callId)
            guard let ring = call.ring else { return }
            let input = answer.machineInput
            if case let .end(reason) = ring.apply(status: input.status, ringState: input.ringState, callStatus: input.callStatus) {
                self.endRing(call, reason: reason, by: "poll", state: input.ringState)
            }
        }
    }

    private func endRing(_ call: Call, reason: RingEndReason, by: String, state: String?) {
        if !bypassCallKit { provider.reportCall(with: call.uuid, endedAt: Date(), reason: Self.cxReason(reason)) }
        CallsLog.log("ring_ended_by_\(by)", ["callId": call.callId, "state": state ?? "", "reason": reason.rawValue])
        drop(call)
        stopPollingIfIdle()
    }

    static func cxReason(_ r: RingEndReason) -> CXCallEndedReason {
        switch r {
        case .answeredElsewhere: return .answeredElsewhere
        case .declinedElsewhere: return .declinedElsewhere
        case .remoteEnded: return .remoteEnded
        case .unanswered: return .unanswered
        case .failed: return .failed
        }
    }

    // MARK: The host's requests

    private var liveCall: Call? {
        table.values.first(where: { $0.snapshot.phase == .connecting || $0.snapshot.phase == .connected })
    }

    /// The LiveKit room of a call (the host's call screen draws its video).
    public func room(callId: String) -> Room? { table.values.first(where: { $0.callId == callId })?.room }

    /// Start (or join the live) call of a thread. `title` names it on the CallKit screen.
    public func startCall(server: String, threadId: String, ring: [String] = [], title: String) async throws {
        if let live = liveCall {
            if live.snapshot.threadId == threadId { return }
            endForNext(live)
        }
        let api = api
        let deviceId = deviceId
        let grant = try await sequence.next {
            try await api.start(server: server, threadId: threadId, deviceId: deviceId, ring: ring)
        }
        beginOutgoing(grant: grant, server: server, title: title)
    }

    /// Answer: the CallKit ring when there is one, else join directly (the host's
    /// "Join" on a call already running).
    public func answer(callId: String, server: String, title: String) async throws {
        if let ringing = table.values.first(where: { $0.callId == callId && $0.ring?.isRinging == true }) {
            requestAction(CXAnswerCallAction(call: ringing.uuid))
            return
        }
        if let live = liveCall, live.callId != callId { endForNext(live) }
        let api = api
        let deviceId = deviceId
        let grant = try await sequence.next { try await api.join(server: server, callId: callId, deviceId: deviceId) }
        beginOutgoing(grant: grant, server: server, title: title)
    }

    /// Waits until every call's close (last chunk, then `/leave`) finished (a sign-out).
    public func awaitClosed() async {
        await sequence.awaitClosed()
    }

    /// Another call takes this one's place: its close starts now, so the next call's
    /// first request waits for it; CallKit's end action follows (a no-op by then).
    private func endForNext(_ call: Call) {
        finish(call, why: "replaced")
        requestAction(CXEndCallAction(call: call.uuid))
    }

    /// Decline a ring, or leave a call (CallKit's end action either way).
    public func end(callId: String) {
        guard let call = table.values.first(where: { $0.callId == callId }) else { return }
        requestAction(CXEndCallAction(call: call.uuid))
    }

    /// Leave a call and wait, at most `timeout`, until it is gone: its last chunk and
    /// `/leave` sent and its room disconnected (before a sign-out revokes the session the
    /// leave needs, or before another call starts).
    public func end(callId: String, waitingUpTo timeout: Duration) async {
        end(callId: callId)
        let deadline = ContinuousClock.now.advanced(by: timeout)
        while table.values.contains(where: { $0.callId == callId }), ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(100))
        }
    }

    public func setMuted(callId: String, _ muted: Bool) {
        guard let call = table.values.first(where: { $0.callId == callId }) else { return }
        if bypassCallKit { applyMute(call, muted); return }
        requestAction(CXSetMutedCallAction(call: call.uuid, muted: muted))
    }

    public func setSpeaker(callId: String, _ on: Bool) {
        guard let call = table.values.first(where: { $0.callId == callId }) else { return }
        do {
            try AVAudioSession.sharedInstance().overrideOutputAudioPort(on ? .speaker : .none)
            call.snapshot.speaker = on
        } catch {
            CallsLog.log("speaker_failed", ["error": "\(error)"])
        }
        publish(call)
    }

    public func setCamera(callId: String, _ on: Bool) {
        guard let call = table.values.first(where: { $0.callId == callId }), let room = call.room else { return }
        Task {
            do {
                try await room.localParticipant.setCamera(enabled: on)
                call.snapshot.cameraEnabled = on
            } catch {
                CallsLog.log("camera_failed", ["error": "\(error)"])
            }
            if !self.bypassCallKit {
                let u = CXCallUpdate()
                u.hasVideo = on
                self.provider.reportCall(with: call.uuid, updated: u)
            }
            self.publish(call)
        }
    }

    /// This phone can present its screen: the app carries the broadcast upload extension
    /// (ReplayKit, the App Group LiveKit's broadcast socket lives in). Without it the
    /// host offers no Share control.
    public static var broadcastAvailable: Bool { ScreenShareCaptureOptions.defaultToBroadcastExtension }

    /// Present this phone's screen (`on`) or stop. Presenting goes through the system
    /// broadcast picker: the person chooses "Start Broadcast" there (the system's own
    /// consent; a request that is cancelled changes nothing). LiveKit publishes the screen
    /// track when the broadcast starts and unpublishes it when it stops, from the picker,
    /// the status bar or here; the snapshot's `presenting` follows the published track.
    public func setScreenShare(callId: String, _ on: Bool) {
        guard let call = table.values.first(where: { $0.callId == callId }), let room = call.room else { return }
        if on {
            guard Self.broadcastAvailable else { return }
            CallsLog.log("screen_share_requested", ["callId": callId])
            BroadcastManager.shared.requestActivation()
        } else {
            CallsLog.log("screen_share_stopped", ["callId": callId])
            Self.stopBroadcast()
            Task {
                try? await room.localParticipant.setScreenShare(enabled: false)
                self.refreshParticipants(room)
            }
        }
    }

    /// Ends this phone's broadcast, if one runs (a call that ends never leaves it running).
    private static func stopBroadcast() {
        if BroadcastManager.shared.isBroadcasting { BroadcastManager.shared.requestStop() }
    }

    /// Transcription went off for this call (someone switched it off; the host saw the
    /// call event, or the room metadata said so) or another device of this person took
    /// the recording over: the recorder stops now, without sending the piece it was
    /// collecting, and `recorder` becomes `reason.rawValue`. `.transcriptionOff` also
    /// clears `transcription`. Leaving the call later still works as usual.
    public func stopTranscription(callId: String, reason: TranscriptionStopReason) {
        guard let call = table.values.first(where: { $0.callId == callId }),
              call.snapshot.applyTranscriptionStop(reason) else { return }
        stopRecorder(call, why: reason.rawValue)
        call.uploads?.abort(reason: reason)
        publish(call)
    }

    /// A video view of `identity`'s camera in this call (the app's call tile), or nil
    /// when the room has no such camera track or it is muted. The app asks again when
    /// that participant's `cameraEnabled` flips, and releases each view with
    /// `releaseVideoView(_:)` when its tile goes.
    ///
    /// `screen`: the participant's shared screen instead of the camera (fitted, not
    /// cropped), for the call stage's screen-share tile.
    public func createVideoView(callId: String, identity: String, screen: Bool = false) -> UIView? {
        guard let room = room(callId: callId) else { return nil }
        let participant: Participant? = room.localParticipant.identity?.stringValue == identity
            ? room.localParticipant
            : room.remoteParticipants.values.first(where: { $0.identity?.stringValue == identity })
        let found = screen ? participant?.firstScreenSharePublication : participant?.firstCameraPublication
        guard let publication = found, !publication.isMuted,
              let track = publication.track as? VideoTrack else { return nil }
        let view = VideoView()
        view.layoutMode = screen ? .fit : .fill
        view.track = track
        return view
    }

    public func releaseVideoView(_ view: UIView) {
        (view as? VideoView)?.track = nil
    }

    private func beginOutgoing(grant: CallsApi.JoinGrant, server: String, title: String) {
        let snapshot = CallSnapshot(callId: grant.call.id, threadId: grant.call.threadId, server: server, title: title,
                                    incoming: false, phase: .connecting, micEnabled: true, cameraEnabled: false,
                                    speaker: false, transcription: grant.call.transcription, recorder: "idle")
        let call = Call(uuid: UUID(), snapshot: snapshot, ring: nil)
        call.grant = grant
        call.answeredAt = Date()
        table[call.uuid] = call
        publish(call)
        if bypassCallKit {
            connect(call)
            bypassActivate()
            return
        }
        let action = CXStartCallAction(call: call.uuid, handle: CXHandle(type: .generic, value: title))
        callController.request(CXTransaction(action: action)) { error in
            guard let error else { return }
            Task { @MainActor in
                CallsLog.log("callkit_start_failed", ["callId": call.callId, "error": "\(error)"])
                call.snapshot.error = "The call could not start on this phone"
                self.finish(call, why: "callkit_start_failed")
            }
        }
    }

    private func requestAction(_ action: CXCallAction) {
        if bypassCallKit {
            if let a = action as? CXAnswerCallAction, let call = table[a.callUUID] {
                answerHere(call)
                bypassActivate()
            } else if let e = action as? CXEndCallAction, let call = table[e.callUUID] {
                endHere(call)
                try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
                deactivateAudio()
            }
            return
        }
        let name = "\(type(of: action))"
        callController.request(CXTransaction(action: action)) { error in
            if let error { CallsLog.log("callkit_request_failed", ["action": name, "error": "\(error)"]) }
        }
    }

    // MARK: Answer / end

    fileprivate func answerHere(_ call: Call) {
        guard call.ring?.answerHere() ?? false else { return }
        call.snapshot.phase = .connecting
        call.answeredAt = Date()
        CallsLog.log("callkit_answer", ["callId": call.callId, "appState": UIApplication.shared.applicationState.rawValue,
                                        "mic": Self.micPermission])
        stopPollingIfIdle()
        publish(call)
        let api = api
        let deviceId = deviceId
        let server = call.server
        let callId = call.callId
        Task {
            do {
                // After any other call's close (CallKit ended it just before this answer).
                let grant = try await self.sequence.next {
                    try await api.join(server: server, callId: callId, deviceId: deviceId)
                }
                call.grant = grant
                // Switched off while joining: the grant's flag is older than that.
                call.snapshot.transcription = grant.call.transcription && !call.snapshot.transcriptStopped
                CallsLog.log("call_joined", ["callId": callId, "msSinceAnswer": CallsLog.ms(since: call.answeredAt)])
                if call.leaving { self.finish(call, why: "left_while_joining") } else { self.connect(call) }
            } catch {
                CallsLog.log("call_join_failed", ["callId": callId, "error": "\(error)"])
                call.snapshot.error = (error as? CallsAPIError)?.userMessage ?? "The call could not connect"
                if !self.bypassCallKit { self.provider.reportCall(with: call.uuid, endedAt: Date(), reason: .failed) }
                self.finish(call, why: "join_failed")
            }
        }
    }

    fileprivate func endHere(_ call: Call) {
        if call.ring?.isRinging == true {
            call.ring?.declineHere()
            CallsLog.log("callkit_decline", ["callId": call.callId])
            let api = api
            let server = call.server
            let callId = call.callId
            Task { try? await api.decline(server: server, callId: callId) }
            drop(call)
            stopPollingIfIdle()
            return
        }
        CallsLog.log("callkit_hangup", ["callId": call.callId])
        finish(call, why: "local_hangup")
    }

    /// Leaves the call once, in order (CallSequence): the writer's last chunk goes up as
    /// the final one (waited for, at most 10 s), then `leave {finalSeq}` to this call's
    /// server, then the room. The next call's join or start waits for all of it.
    func finish(_ call: Call, why: String) {
        guard !call.leaving else { return }
        call.leaving = true
        let bg = UIApplication.shared.beginBackgroundTask(withName: "call-leave")
        call.uploads?.beginLeaving()
        let writer = call.writer
        call.writer = nil
        let joined = call.grant != nil
        let api = api
        let deviceId = deviceId
        let server = call.server
        let callId = call.callId
        closing = true
        sequence.close({
            if let writer {
                await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in writer.stop { done.resume() } }
                // The writer's last chunk reaches the queue on the main actor first.
                await Task.yield()
                CallsLog.log("writer_stopped", ["callId": callId])
            }
            if let uploads = call.uploads {
                uploads.writerStopped(hadOpenChunk: false)
                if await !uploads.settle(timeout: 10) {
                    CallsLog.log("final_chunk_not_sent_before_leave", ["callId": callId])
                }
            }
            let finalSeq = call.uploads?.lastSeq ?? -1
            if joined {
                do {
                    try await api.leave(server: server, callId: callId, deviceId: deviceId, finalSeq: finalSeq)
                    CallsLog.log("call_left", ["callId": callId, "finalSeq": finalSeq, "why": why])
                } catch {
                    CallsLog.log("call_leave_failed", ["callId": callId, "finalSeq": finalSeq, "error": "\(error)"])
                }
            }
            Self.stopBroadcast()
            await call.room?.disconnect()
            CallsLog.log("livekit_disconnected", ["callId": callId, "why": why])
            call.room = nil
            self.drop(call)
        }, done: { [weak self] in
            self?.closing = self?.sequence.isClosing ?? false
            UIApplication.shared.endBackgroundTask(bg)
        })
    }

    private func drop(_ call: Call) {
        call.snapshot.phase = .ended
        call.snapshot.reconnecting = false
        call.snapshot.participants = []
        table[call.uuid] = nil
        publish(call)
    }

    private func publish(_ call: Call) {
        calls = table.values.map(\.snapshot).filter { $0.phase != .ended }.sorted { $0.callId < $1.callId }
        delegate?.callsEngine(self, didChange: call.snapshot)
        if call.snapshot.isLive, !call.handedOff { offerAppCallScreen(returning: false) }
    }

    /// The app's call screen for the live call, when `RoomTiles.handOffToApp` says so and
    /// the app is in front. `returning`: the person came back to the app (every time);
    /// otherwise once per call, as it goes live.
    private func offerAppCallScreen(returning: Bool) {
        guard let screen = appCallScreen, let call = liveCall, returning || !call.handedOff,
              UIApplication.shared.applicationState == .active,
              RoomTiles.handOffToApp(phase: call.snapshot.phase,
                                     deviceLocked: !UIApplication.shared.isProtectedDataAvailable,
                                     appHasScreen: true) else { return }
        call.handedOff = true
        CallsLog.log("app_call_screen", ["callId": call.callId, "returning": returning])
        screen(call.snapshot)
    }

    // MARK: LiveKit

    private func connect(_ call: Call) {
        guard let grant = call.grant else { return }
        let room = Room(delegate: self)
        call.room = room
        let t0 = Date()
        CallsLog.log("livekit_connecting", ["callId": call.callId])
        Task {
            do {
                try await room.connect(url: grant.url, token: grant.token)
                CallsLog.log("livekit_connected", ["callId": call.callId, "ms": CallsLog.ms(since: t0),
                                                   "remotes": room.remoteParticipants.count])
                try await room.localParticipant.setMicrophone(enabled: call.snapshot.micEnabled)
                CallsLog.log("livekit_mic_published", ["callId": call.callId,
                                                       "msSinceAnswer": CallsLog.ms(since: call.answeredAt)])
                call.snapshot.phase = .connected
                call.snapshot.connectedAt = Date()
                if !call.snapshot.incoming, !self.bypassCallKit {
                    self.provider.reportOutgoingCall(with: call.uuid, connectedAt: Date())
                }
                call.snapshot.transcription = grant.call.transcription && !call.snapshot.transcriptStopped
                self.refreshParticipants(room)
                self.publish(call)
                // The room metadata may already say transcription is off (set before we joined).
                if let reason = RoomMetadata.stopReason(room.metadata) {
                    self.stopTranscription(callId: call.callId, reason: reason)
                }
                if call.snapshot.transcription, !call.snapshot.transcriptStopped {
                    self.startTranscript(call, room: room, grant: grant)
                }
            } catch {
                CallsLog.log("livekit_connect_failed", ["callId": call.callId, "error": "\(error)"])
                call.snapshot.error = "The call could not connect"
                if !self.bypassCallKit { self.provider.reportCall(with: call.uuid, endedAt: Date(), reason: .failed) }
                self.finish(call, why: "connect_failed")
            }
        }
    }

    private func startTranscript(_ call: Call, room: Room, grant: CallsApi.JoinGrant) {
        // The offset from the join answer (serverNowMs at arrival, clock.ts's formula without the rtt).
        let offset = grant.serverNowMs - Int64(Date().timeIntervalSince1970 * 1000)
        call.offsetMs = offset
        let api = api
        let deviceId = deviceId
        let server = call.server
        let callId = call.callId
        let uploads = ChunkUploadQueue(sequencer: ChunkSequencer(offsetMs: { offset }), upload: { chunk in
            await api.upload(server: server, callId: callId, deviceId: deviceId, chunk: chunk)
        })
        uploads.log = { event, fields in
            var fields = fields
            fields["callId"] = callId
            CallsLog.log(event, fields)
        }
        uploads.onStop = { [weak self, weak call] reason in
            guard let self, let call else { return }
            CallsLog.log("recorder_stopped_by_server", ["callId": callId, "reason": reason])
            call.snapshot.applyServerStop(reason: reason)
            self.stopRecorder(call, why: reason)
            self.publish(call)
        }
        call.uploads = uploads
        let writer = ChunkWriter(prefix: call.callId, chunkSeconds: configuration.chunkSeconds)
        writer.onEvent = { e, d in
            var d = d
            d["callId"] = callId
            CallsLog.log(e, d)
        }
        writer.onChunk = { chunk in
            Task { @MainActor [weak self] in
                guard self != nil, let uploads = call.uploads,
                      let pending = uploads.add(file: chunk.url, startMs: chunk.startMs, durationMs: chunk.durationMs) else {
                    // Recording stopped (transcription off, another device): never uploaded.
                    try? FileManager.default.removeItem(at: chunk.url)
                    return
                }
                CallsLog.log("chunk_written", ["callId": callId, "seq": pending.seq, "durationMs": chunk.durationMs,
                                               "peak": Double(chunk.peak), "writer": chunk.writer])
            }
        }
        call.writer = writer
        call.snapshot.recorder = "recording"
        if let track = room.localParticipant.localAudioTracks.first?.track as? LocalAudioTrack {
            let renderer = RendererBridge(writer: writer)
            call.renderer = renderer
            track.add(audioRenderer: renderer)
            CallsLog.log("renderer_attached", ["callId": callId])
        } else {
            CallsLog.log("renderer_no_local_track", ["callId": callId])
        }
        publish(call)
    }

    /// The writer stops at once; the chunk it hands over then is dropped by the queue.
    private func stopRecorder(_ call: Call, why: String) {
        if let renderer = call.renderer,
           let track = call.room?.localParticipant.localAudioTracks.first?.track as? LocalAudioTrack {
            track.remove(audioRenderer: renderer)
        }
        call.renderer = nil
        let writer = call.writer
        call.writer = nil
        writer?.stop {}
        CallsLog.log("recorder_stopped", ["callId": call.callId, "reason": why])
    }

    /// The room's people, this device first, then join order.
    private func refreshParticipants(_ room: Room) {
        guard let call = table.values.first(where: { $0.room === room }) else { return }
        func drawable(_ pub: TrackPublication?) -> String? {
            RoomTiles.drawableTrack(sid: pub?.sid.stringValue, hasTrack: pub?.track is VideoTrack, muted: pub?.isMuted ?? true)
        }
        func tile(_ p: Participant, local: Bool) -> CallParticipant {
            CallParticipant(identity: p.identity?.stringValue ?? "", name: p.name ?? "", isLocal: local,
                            speaking: p.isSpeaking, micEnabled: p.isMicrophoneEnabled(),
                            cameraEnabled: p.isCameraEnabled(), quality: RoomTiles.quality("\(p.connectionQuality)"),
                            sharing: p.isScreenShareEnabled(), cameraTrack: drawable(p.firstCameraPublication),
                            screenTrack: drawable(p.firstScreenSharePublication))
        }
        let remotes = Array(room.remoteParticipants.values)
        let order = RoomTiles.joinOrder(remotes.map { (identity: $0.identity?.stringValue ?? "", joinedAt: $0.joinedAt) })
        let byIdentity = Dictionary(remotes.map { ($0.identity?.stringValue ?? "", $0) }, uniquingKeysWith: { a, _ in a })
        let participants = RoomTiles.ordered(local: tile(room.localParticipant, local: true),
                                             remote: order.compactMap { byIdentity[$0] }.map { tile($0, local: false) })
        guard participants != call.snapshot.participants else { return }
        call.snapshot.participants = participants
        publish(call)
    }

    private func setReconnecting(_ room: Room, _ on: Bool) {
        guard let call = table.values.first(where: { $0.room === room }), call.snapshot.reconnecting != on else { return }
        call.snapshot.reconnecting = on
        CallsLog.log(on ? "livekit_reconnecting" : "livekit_reconnected", ["callId": call.callId])
        publish(call)
    }

    /// The server's room metadata changed: transcription off reaches this phone even
    /// when the app's socket sleeps.
    private func roomMetadataChanged(_ room: Room, _ metadata: String?) {
        guard let call = table.values.first(where: { $0.room === room }),
              let reason = RoomMetadata.stopReason(metadata) else { return }
        CallsLog.log("room_metadata_transcription_off", ["callId": call.callId])
        stopTranscription(callId: call.callId, reason: reason)
    }

    fileprivate func applyMute(_ call: Call, _ muted: Bool) {
        call.snapshot.micEnabled = !muted
        let room = call.room
        Task { try? await room?.localParticipant.setMicrophone(enabled: !muted) }
        CallsLog.log("call_mute", ["callId": call.callId, "muted": muted])
        publish(call)
    }

    // MARK: Audio session (D28)

    fileprivate func activateAudio(_ audioSession: AVAudioSession) {
        let call = liveCall
        do {
            try audioSession.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP, .allowBluetoothA2DP])
            try AudioManager.shared.setEngineAvailability(.default)
            CallsLog.log("callkit_audio_activated", ["msSinceAnswer": CallsLog.ms(since: call?.answeredAt),
                                                     "category": audioSession.category.rawValue,
                                                     "mode": audioSession.mode.rawValue,
                                                     "outputs": audioSession.currentRoute.outputs.map { $0.portType.rawValue }])
        } catch {
            // F2: no input device, the microphone refused: this call cannot carry
            // the person's voice. It ends, and the host shows why.
            CallsLog.log("callkit_audio_activate_failed", ["error": "\(error)"])
            if let call {
                call.snapshot.error = Self.micPermission == "denied"
                    ? "Liaison cannot use the microphone. Allow it in Settings."
                    : "The microphone could not start"
                publish(call)
                requestAction(CXEndCallAction(call: call.uuid))
            }
        }
    }

    fileprivate func deactivateAudio() {
        do {
            try AudioManager.shared.setEngineAvailability(.none)
            CallsLog.log("callkit_audio_deactivated")
        } catch {
            CallsLog.log("callkit_audio_deactivate_failed", ["error": "\(error)"])
        }
    }

    /// What CallKit does once an answer or start is fulfilled (bypass only).
    private func bypassActivate() {
        let s = AVAudioSession.sharedInstance()
        do { try s.setActive(true) } catch { CallsLog.log("bypass_session_activate_failed", ["error": "\(error)"]) }
        activateAudio(s)
    }

    // MARK: Permissions and environment

    public static var micPermission: String {
        switch AVAudioApplication.shared.recordPermission {
        case .granted: return "granted"
        case .denied: return "denied"
        default: return "undetermined"
        }
    }

    /// F5: a call answered on the lock screen cannot show the microphone prompt:
    /// the host asks before the first call (onboarding or call settings).
    public static func requestMicrophone() async -> Bool {
        await AVAudioApplication.requestRecordPermission()
    }

    /// The APNs host the VoIP token belongs to, from the provisioning profile.
    public static var apsEnvironment: String {
        #if targetEnvironment(simulator)
        return "sandbox"
        #else
        guard let path = Bundle.main.path(forResource: "embedded", ofType: "mobileprovision"),
              let data = FileManager.default.contents(atPath: path),
              let text = String(data: data, encoding: .isoLatin1),
              let r = text.range(of: "<key>aps-environment</key>") else { return "production" }
        let rest = text[r.upperBound...]
        guard let a = rest.range(of: "<string>"), let b = rest.range(of: "</string>") else { return "production" }
        return String(rest[a.upperBound..<b.lowerBound]) == "development" ? "sandbox" : "production"
        #endif
    }

    #if DEBUG
    /// Simulator only: run a VoIP payload through the PushKit path.
    public func debugReportPush(_ payload: [String: String]) {
        reportIncoming(payload, source: "debug") {}
    }

    /// Simulator only: the CallKit answer, as the person's swipe would.
    public func debugAnswerRinging() {
        guard let call = table.values.first(where: { $0.ring?.isRinging == true }) else {
            CallsLog.log("debug_answer_no_call"); return
        }
        requestAction(CXAnswerCallAction(call: call.uuid))
    }
    #endif
}

/// The renderer holds the writer only; LiveKit calls it on its audio thread.
private final class RendererBridge: NSObject, AudioRenderer, @unchecked Sendable {
    let writer: ChunkWriter
    init(writer: ChunkWriter) { self.writer = writer }
    func render(pcmBuffer: AVAudioPCMBuffer) { writer.append(pcmBuffer) }
}

// MARK: - PushKit (main queue)

extension CallsEngine: PKPushRegistryDelegate {
    public nonisolated func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials,
                                         for type: PKPushType) {
        let token = pushCredentials.token.map { String(format: "%02x", $0) }.joined()
        MainActor.assumeIsolated {
            voipToken = token
            CallsLog.log("voip_token", ["length": token.count, "aps": Self.apsEnvironment])
            delegate?.callsEngine(self, didUpdateVoIPToken: token, environment: Self.apsEnvironment)
        }
    }

    public nonisolated func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        MainActor.assumeIsolated {
            voipToken = nil
            CallsLog.log("voip_token_invalidated")
            delegate?.callsEngineDidInvalidateVoIPToken(self)
        }
    }

    public nonisolated func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload,
                                         for type: PKPushType, completion: @escaping () -> Void) {
        // The ring's keys are strings (apps/api push/sender.ts); `aps` is empty.
        var dictionary: [String: String] = [:]
        for (k, v) in payload.dictionaryPayload {
            if let k = k as? String, let v = v as? String { dictionary[k] = v }
        }
        let fields = dictionary
        // F3: a CallKit that never answers still releases PushKit after 5 s.
        let release = Release(completion)
        MainActor.assumeIsolated {
            CallsLog.log("voip_push_received", ["appState": UIApplication.shared.applicationState.rawValue])
            let before = Set(table.keys)
            DispatchQueue.main.asyncAfter(deadline: .now() + 5) {
                MainActor.assumeIsolated {
                    guard release.fire() else { return }
                    CallsLog.log("pushkit_completion_timeout")
                    for (uuid, call) in self.table where !before.contains(uuid) && !call.reported {
                        self.provider.reportCall(with: uuid, endedAt: Date(), reason: .failed)
                        self.drop(call)
                    }
                }
            }
            reportIncoming(fields, source: "pushkit") { _ = release.fire() }
        }
    }
}

/// PushKit's completion, called once.
private final class Release: @unchecked Sendable {
    private let lock = NSLock()
    private var completion: (() -> Void)?
    init(_ completion: @escaping () -> Void) { self.completion = completion }
    /// True the first time.
    func fire() -> Bool {
        lock.lock()
        let c = completion
        completion = nil
        lock.unlock()
        c?()
        return c != nil
    }
}

// MARK: - CallKit (main queue)

extension CallsEngine: CXProviderDelegate {
    public nonisolated func providerDidReset(_ provider: CXProvider) {
        MainActor.assumeIsolated {
            CallsLog.log("callkit_provider_reset")
            for call in table.values { finish(call, why: "provider_reset") }
            stopPollingIfIdle()
        }
    }

    public nonisolated func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        MainActor.assumeIsolated {
            guard let call = table[action.callUUID], call.ring?.isRinging == true else { action.fail(); return }
            answerHere(call)
            action.fulfill()
        }
    }

    public nonisolated func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
        MainActor.assumeIsolated {
            guard let call = table[action.callUUID] else { action.fail(); return }
            provider.reportOutgoingCall(with: call.uuid, startedConnectingAt: Date())
            connect(call) // signalling only: the engine stays off until didActivate
            action.fulfill()
        }
    }

    public nonisolated func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        MainActor.assumeIsolated {
            if let call = table[action.callUUID] { endHere(call) }
            action.fulfill()
        }
    }

    public nonisolated func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        MainActor.assumeIsolated {
            if let call = table[action.callUUID] { applyMute(call, action.isMuted) }
            action.fulfill()
        }
    }

    public nonisolated func provider(_ provider: CXProvider, timedOutPerforming action: CXAction) {
        CallsLog.log("callkit_action_timeout", ["action": "\(type(of: action))"])
    }

    /// D28 step 2: CallKit activated the session; configure it, then the engine runs.
    public nonisolated func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        MainActor.assumeIsolated { activateAudio(audioSession) }
    }

    /// D28 step 3: the engine off again.
    public nonisolated func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        MainActor.assumeIsolated { deactivateAudio() }
    }
}

// MARK: - LiveKit room events (any thread)

extension CallsEngine: RoomDelegate {
    /// The participant tiles follow the room (on the main actor).
    private nonisolated func refresh(_ room: Room) {
        Task { @MainActor in self.refreshParticipants(room) }
    }

    public nonisolated func roomDidConnect(_ room: Room) { refresh(room) }

    public nonisolated func room(_ room: Room, participantDidConnect participant: RemoteParticipant) {
        CallsLog.log("livekit_participant_joined", ["remotes": room.remoteParticipants.count])
        refresh(room)
    }

    public nonisolated func room(_ room: Room, participantDidDisconnect participant: RemoteParticipant) {
        CallsLog.log("livekit_participant_left", ["remotes": room.remoteParticipants.count])
        refresh(room)
    }

    public nonisolated func room(_ room: Room, participant: RemoteParticipant, didSubscribeTrack publication: RemoteTrackPublication) {
        CallsLog.log("livekit_remote_track_subscribed", ["kind": "\(publication.kind)"])
        refresh(room)
    }

    public nonisolated func room(_ room: Room, participant: RemoteParticipant, didUnsubscribeTrack publication: RemoteTrackPublication) {
        refresh(room)
    }

    public nonisolated func room(_ room: Room, participant: LocalParticipant, didPublishTrack publication: LocalTrackPublication) {
        refresh(room)
    }

    public nonisolated func room(_ room: Room, participant: LocalParticipant, didUnpublishTrack publication: LocalTrackPublication) {
        refresh(room)
    }

    public nonisolated func room(_ room: Room, participant: RemoteParticipant, didPublishTrack publication: RemoteTrackPublication) {
        refresh(room)
    }

    public nonisolated func room(_ room: Room, participant: RemoteParticipant, didUnpublishTrack publication: RemoteTrackPublication) {
        refresh(room)
    }

    public nonisolated func room(_ room: Room, participant: Participant, trackPublication: TrackPublication,
                                 didUpdateIsMuted isMuted: Bool) {
        refresh(room)
    }

    public nonisolated func room(_ room: Room, didUpdateSpeakingParticipants participants: [Participant]) {
        refresh(room)
    }

    public nonisolated func room(_ room: Room, participant: Participant, didUpdateConnectionQuality quality: ConnectionQuality) {
        refresh(room)
    }

    public nonisolated func room(_ room: Room, participant: Participant, didUpdateName name: String) {
        refresh(room)
    }

    public nonisolated func room(_ room: Room, didStartReconnectWithMode reconnectMode: ReconnectMode) {
        Task { @MainActor in
            self.setReconnecting(room, true)
            self.refreshParticipants(room)
        }
    }

    public nonisolated func room(_ room: Room, didCompleteReconnectWithMode reconnectMode: ReconnectMode) {
        Task { @MainActor in
            self.setReconnecting(room, false)
            self.refreshParticipants(room)
        }
    }

    /// The server's `{"v":1,"transcription":…}` (RoomMetadata).
    public nonisolated func room(_ room: Room, didUpdateMetadata metadata: String?) {
        Task { @MainActor in self.roomMetadataChanged(room, metadata) }
    }

    public nonisolated func room(_ room: Room, didDisconnectWithError error: LiveKitError?) {
        CallsLog.log("livekit_room_disconnected", ["error": error.map { "\($0)" } ?? "none"])
        Task { @MainActor in
            guard let call = self.table.values.first(where: { $0.room === room }), !call.leaving else { return }
            if !self.bypassCallKit { self.provider.reportCall(with: call.uuid, endedAt: Date(), reason: .remoteEnded) }
            self.finish(call, why: "room_disconnected")
        }
    }
}
#endif
