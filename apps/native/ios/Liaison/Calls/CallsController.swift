// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import LiaisonCalls
import Observation
import UIKit

/// What the app asks of the call engine (CallsEngine; a fake in tests).
@MainActor
protocol CallEngineDriving: AnyObject {
    var calls: [CallSnapshot] { get }
    func startCall(server: String, threadId: String, ring: [String], title: String) async throws
    func answer(callId: String, server: String, title: String) async throws
    func end(callId: String)
    /// Leave and wait (bounded) until the call is gone: last chunk, `/leave`, room disconnected.
    func end(callId: String, waitingUpTo timeout: Duration) async
    func setMuted(callId: String, _ muted: Bool)
    func setSpeaker(callId: String, _ on: Bool)
    func setCamera(callId: String, _ on: Bool)
    func stopTranscription(callId: String, reason: TranscriptionStopReason)
    func createVideoView(callId: String, identity: String, screen: Bool) -> UIView?
    func releaseVideoView(_ view: UIView)
    /// This phone can present its screen (the broadcast upload extension is in the app).
    var screenShareAvailable: Bool { get }
    /// Present this phone's screen (the system broadcast picker) or stop.
    func setScreenShare(callId: String, _ on: Bool)
    /// The app's socket saw `call_ring_cancel` for this call: the ring is checked now
    /// (answered elsewhere, declined, cancelled), faster than the 2 s poll.
    func ringChanged(callId: String)
}

extension CallsEngine: CallEngineDriving {
    var screenShareAvailable: Bool { CallsEngine.broadcastAvailable }
}

/// The call screen's own requests, always to the CALL's server (CAL-2), never the one shown.
@MainActor
protocol CallServerActions: AnyObject {
    /// Whether calls are available on `server` (`GET /api/calls/capability`).
    func callsAvailable(server: String) async -> Bool
    /// Switch transcription off for everyone; false when refused or unreachable.
    func stopTranscription(server: String, callId: String) async -> Bool
    /// Ring members of the conversation into the live call; false when refused or unreachable.
    func ring(server: String, callId: String, userIds: [String]) async -> Bool
    /// Invite an outside person by name or address.
    func invite(server: String, callId: String, query: String, emailAfterCall: Bool) async -> InviteOutcome
    /// The call's guests (invited, admitted, in the call, left, withdrawn); nil when unreachable.
    func guests(server: String, callId: String) async -> [CallGuest]?
    /// Withdraw a guest's link (they leave the call and cannot rejoin); false when refused.
    func withdrawGuest(server: String, callId: String, linkId: String) async -> Bool
}

/// One outside person invited into the call (GET /api/calls/:id/guests). The app never
/// sees, shows or shares the join link itself: the server mails it.
struct CallGuest: Equatable, Sendable, Identifiable {
    enum State: String, Sendable { case invited, admitted, inCall = "in_call", left, withdrawn }
    let id: String
    let name: String
    let email: String
    var state: State

    var label: String { name.isEmpty ? email : name }
    var stateText: String {
        switch state {
        case .invited: String(localized: "calls.guest.state.invited")
        case .admitted: String(localized: "calls.guest.state.admitted")
        case .inCall: String(localized: "calls.guest.state.in_call")
        case .left: String(localized: "calls.guest.state.left")
        case .withdrawn: String(localized: "calls.guest.state.withdrawn")
        }
    }
}

enum InviteOutcome: Equatable, Sendable {
    case sent(email: String)
    case already(email: String)
    case refused(message: String?)

    var text: String {
        switch self {
        case .sent(let email): String(format: String(localized: "calls.guest.inviteSent"), email)
        case .already(let email): String(format: String(localized: "calls.guest.inviteAlready"), email)
        case .refused(let message): message ?? String(localized: "native.calls.noConnection")
        }
    }
}

/// A call asked for in another conversation while one is live: it waits for the person's yes.
struct PendingCallSwitch: Equatable, Sendable {
    var threadId: String
    var server: String
    var context: CallContext
    /// The live call's conversation, named in the question.
    var liveTitle: String
}

/// What the call screen knows of the conversation a call belongs to.
struct CallContext: Equatable, Sendable {
    var title: String
    /// Three or more humans: Ring… is offered.
    var group: Bool
    /// The conversation's people a Ring… can pick (members, not agents, not me).
    var ringable: [ChatParticipant]
}

/// THE APP'S CALLS: owns the engine's host side. Starts and joins calls from a conversation
/// on the conversation's server, shows the immersive call screen when a call goes live (the
/// engine's hand-off, CallKit answered or started here), keeps the minimised strip while the
/// person is elsewhere in the app, and sends the call screen's own requests to the call's
/// server. Incoming rings are the engine's (PushKit to CallKit): nothing to draw for them.
@Observable
@MainActor
final class CallsController {
    let engine: CallEngineDriving
    let server: CallServerActions
    /// The live call (connecting or connected), nil when none.
    private(set) var call: CallSnapshot?
    /// The full-screen stage shows (false: minimised to the strip).
    var screenShown = false
    /// The call screen's per-call state (layout, pin, controls), new for each call.
    private(set) var stage = CallStageModel()
    private(set) var contexts: [String: CallContext] = [:]
    /// The microphone is allowed for the app (false: the stage says so, with Settings).
    var micGranted = true
    /// A switch-off is on its way; the switch is disabled meanwhile.
    private(set) var stopping = false
    /// The last switch-off was refused or unreachable: the switch is usable again and says why.
    private(set) var stopFailed = false
    /// A calm note (a start that failed, a ring that did not go out).
    var toast: ToastMessage?
    private(set) var inviteOutcome: InviteOutcome?
    private(set) var inviting = false
    /// The live call's guests (the invite sheet's list), refreshed on open and after an invite.
    private(set) var guests: [CallGuest] = []
    /// Guests whose withdrawal is on its way (their button is disabled meanwhile).
    private(set) var withdrawing: Set<String> = []
    /// Servers on which calls are available (capability answers), by origin.
    private(set) var available: [String: Bool] = [:]
    /// Asks the microphone permission (CallsEngine.requestMicrophone; tests script it).
    var requestMicrophone: () async -> Bool = { await CallsEngine.requestMicrophone() }
    /// Whether the microphone is allowed now, without asking (a call answered from CallKit).
    var microphoneAllowed: () -> Bool = { CallsEngine.micPermission != "denied" }
    /// A call asked for elsewhere while one is live: the question shows until answered.
    private(set) var pendingSwitch: PendingCallSwitch?
    /// How long a leave may take before a sign-out or the next call goes ahead anyway.
    var leaveWait: Duration = .seconds(5)
    /// Opens the system settings (the microphone warning, More > Settings).
    var openSettings: () -> Void = {
        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
    }

    init(engine: CallEngineDriving, server: CallServerActions) {
        self.engine = engine
        self.server = server
    }

    var context: CallContext? { call.flatMap { contexts[$0.threadId] } }

    /// The strip shows: a live call while its screen is not shown.
    var minimised: Bool { call != nil && !screenShown }

    /// What the call screen knows of a conversation (its title, group, the people to ring).
    func remember(_ context: CallContext, threadId: String) { contexts[threadId] = context }

    // ---- capability and entry -----------------------------------------------------------

    func refreshCapability(server origin: String) async {
        available[origin] = await server.callsAvailable(server: origin)
    }

    /// The conversation's Call control: start a call (a 1:1 rings the other person, a group
    /// rings nobody) or join the one running there, on the conversation's server.
    func call(threadId: String, server origin: String, context: CallContext) async {
        contexts[threadId] = context
        if let call, call.threadId == threadId {
            screenShown = true
            return
        }
        if let call {
            // Calling here ends the live call: ask first (CALI-7).
            pendingSwitch = PendingCallSwitch(threadId: threadId, server: origin, context: context,
                                              liveTitle: contexts[call.threadId]?.title ?? call.title)
            return
        }
        await start(threadId: threadId, server: origin, context: context)
    }

    /// "Leave and call": the live call is left (its last chunk and `/leave` first, bounded),
    /// then the new one starts.
    func confirmSwitch() async {
        guard let pending = pendingSwitch else { return }
        pendingSwitch = nil
        if let call {
            await engine.end(callId: call.callId, waitingUpTo: leaveWait)
            engineChanged()
        }
        await start(threadId: pending.threadId, server: pending.server, context: pending.context)
    }

    func cancelSwitch() { pendingSwitch = nil }

    private func start(threadId: String, server origin: String, context: CallContext) async {
        let granted = await requestMicrophone()
        do {
            try await engine.startCall(server: origin, threadId: threadId, ring: [], title: context.title)
            screenShown = true
            engineChanged()
            micGranted = granted
        } catch let error as CallsAPIError {
            toast = ToastMessage(text: Self.message(for: error))
        } catch {
            toast = ToastMessage(text: String(localized: "native.calls.noConnection"))
        }
    }

    /// A refused call in the person's language (the engine's own words are English).
    static func message(for error: CallsAPIError) -> String {
        switch error.status {
        case 0: String(localized: "native.calls.noConnection")
        case 401: String(localized: "native.calls.signInAgain")
        case 403: String(localized: "native.calls.callsOff")
        default: String(localized: "native.calls.couldNotConnect")
        }
    }

    /// A call that ended on a failure (it could not connect, the microphone could not
    /// start): the screen closes, and this says why.
    func callFailed(_ snapshot: CallSnapshot) {
        guard snapshot.phase == .ended, snapshot.error != nil else { return }
        toast = ToastMessage(text: microphoneAllowed()
            ? String(localized: "native.calls.couldNotConnect") : String(localized: "native.calls.micOff"))
    }

    /// The session of `origin` is about to end (sign-out): a call on that server is left
    /// first, while its `/leave` and last chunk can still be sent (bounded wait).
    func endCall(onServer origin: String) async {
        guard let call, call.server == origin else { return }
        await engine.end(callId: call.callId, waitingUpTo: leaveWait)
        engineChanged()
    }

    /// The session of `origin` already ended (the core ended it): the call there is left
    /// at once, so its room disconnects (the leave itself can no longer be sent).
    func sessionEnded(onServer origin: String) {
        guard let call, call.server == origin else { return }
        engine.end(callId: call.callId)
        engineChanged()
    }

    /// The engine's hand-off: an answered or started call went live with the app in front.
    func handOff(_ snapshot: CallSnapshot) {
        engineChanged()
        if call?.callId == snapshot.callId { screenShown = true }
    }

    /// The engine's calls changed: follow the live one; a call that ended takes its screen,
    /// its strip and its per-call state with it.
    func engineChanged() {
        let live = engine.calls.first(where: \.isLive)
        if live?.callId != call?.callId {
            stage = CallStageModel()
            stopping = false
            stopFailed = false
            inviteOutcome = nil
            guests = []
            withdrawing = []
            if live == nil { screenShown = false }
            // A call answered from CallKit was never asked here: read the permission (CALI-10).
            if live != nil { micGranted = microphoneAllowed() }
            if let live, contexts[live.threadId] == nil {
                contexts[live.threadId] = CallContext(title: live.title, group: false, ringable: [])
            }
        }
        call = live
        if let live { stage.update(participants: live.participants, now: Date().timeIntervalSince1970) }
    }

    // ---- the call screen's controls ------------------------------------------------------

    func minimise() { screenShown = false }
    func backToCall() { if call != nil { screenShown = true } }

    func setMuted(_ muted: Bool) {
        guard let call else { return }
        engine.setMuted(callId: call.callId, muted)
    }

    func setCamera(_ on: Bool) {
        guard let call else { return }
        engine.setCamera(callId: call.callId, on)
    }

    func setSpeaker(_ on: Bool) {
        guard let call else { return }
        engine.setSpeaker(callId: call.callId, on)
    }

    func leave() {
        guard let call else { return }
        engine.end(callId: call.callId)
    }

    /// Transcription off for everyone, on the call's server. This device stops recording on
    /// the press (nothing more is captured during the round trip); the room metadata tells
    /// the others. Refused or offline: it stays off on this device (the recorder cannot
    /// start again), the switch is usable again and says so.
    func stopTranscription() async {
        guard let call, !stopping else { return }
        stopping = true
        stopFailed = false
        engine.stopTranscription(callId: call.callId, reason: .transcriptionOff)
        engineChanged()
        let ok = await server.stopTranscription(server: call.server, callId: call.callId)
        stopping = false
        stopFailed = !ok
    }

    func ring(_ userIds: [String]) async {
        guard let call, !userIds.isEmpty else { return }
        if !(await server.ring(server: call.server, callId: call.callId, userIds: userIds)) {
            toast = ToastMessage(text: String(localized: "native.calls.noConnection"))
        }
    }

    func invite(_ query: String, emailAfterCall: Bool = false) async {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let call, !q.isEmpty, !inviting else { return }
        inviting = true
        inviteOutcome = await server.invite(server: call.server, callId: call.callId, query: q, emailAfterCall: emailAfterCall)
        inviting = false
        await loadGuests()
    }

    /// The guest list of the live call (the invite sheet opens on it). Unreachable: the
    /// list shown stays as it was.
    func loadGuests() async {
        guard let call else { return }
        if let list = await server.guests(server: call.server, callId: call.callId), self.call?.callId == call.callId {
            guests = list
        }
    }

    /// Withdraw a guest: they leave the call and their link stops working.
    func withdrawGuest(_ linkId: String) async {
        guard let call, !withdrawing.contains(linkId) else { return }
        withdrawing.insert(linkId)
        let ok = await server.withdrawGuest(server: call.server, callId: call.callId, linkId: linkId)
        withdrawing.remove(linkId)
        if ok, let i = guests.firstIndex(where: { $0.id == linkId }) {
            guests[i].state = .withdrawn
        } else if !ok {
            toast = ToastMessage(text: String(localized: "native.calls.noConnection"))
        }
    }

    // ---- screen share and rings ---------------------------------------------------------

    /// This phone can present its screen.
    var canShareScreen: Bool { engine.screenShareAvailable }

    /// Present this phone's screen (the system picker asks) or stop presenting.
    func setScreenShare(_ on: Bool) {
        guard let call else { return }
        engine.setScreenShare(callId: call.callId, on)
    }

    /// The socket's `call_ring_cancel`: the ring of that call is checked at once, so it stops
    /// on this phone within the socket's delay when answered or declined elsewhere.
    func ringCancelled(callId: String) {
        engine.ringChanged(callId: callId)
    }

    func videoView(identity: String, screen: Bool) -> UIView? {
        guard let call else { return nil }
        return engine.createVideoView(callId: call.callId, identity: identity, screen: screen)
    }

    func releaseVideoView(_ view: UIView) { engine.releaseVideoView(view) }
}
