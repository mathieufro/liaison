// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import LiaisonCalls
import UIKit

/// A stand-in call engine: the calls the stub launches, the UI tests and the screenshots
/// show, with no CallKit, no media and no server. It keeps what the controls set.
@MainActor
final class StubCallEngine: CallEngineDriving {
    var calls: [CallSnapshot]
    private(set) var log: [String] = []
    var startError: Error?
    var onChange: () -> Void = {}
    /// Called as a bounded leave begins (tests check what has not happened yet).
    var onEndWait: () -> Void = {}

    init(calls: [CallSnapshot] = []) {
        self.calls = calls
    }

    private func edit(_ callId: String, _ change: (inout CallSnapshot) -> Void) {
        guard let i = calls.firstIndex(where: { $0.callId == callId }) else { return }
        change(&calls[i])
        onChange()
    }

    func startCall(server: String, threadId: String, ring: [String], title: String) async throws {
        log.append("start \(server) \(threadId)")
        if let startError { throw startError }
        calls = [StubCalls.call(people: 2, threadId: threadId, server: server, title: title)]
        onChange()
    }

    func answer(callId: String, server: String, title: String) async throws { log.append("answer \(callId)") }

    func end(callId: String) {
        log.append("end \(callId)")
        calls.removeAll { $0.callId == callId }
        onChange()
    }

    func end(callId: String, waitingUpTo timeout: Duration) async {
        log.append("endWait \(callId)")
        onEndWait()
        calls.removeAll { $0.callId == callId }
        onChange()
    }

    func setMuted(callId: String, _ muted: Bool) {
        log.append("mute \(muted)")
        edit(callId) { $0.micEnabled = !muted }
    }

    func setSpeaker(callId: String, _ on: Bool) { edit(callId) { $0.speaker = on } }

    func setCamera(callId: String, _ on: Bool) {
        log.append("camera \(on)")
        edit(callId) { $0.cameraEnabled = on }
    }

    func stopTranscription(callId: String, reason: TranscriptionStopReason) {
        log.append("stopTranscription \(reason.rawValue)")
        edit(callId) { _ = $0.applyTranscriptionStop(reason) }
    }

    func createVideoView(callId: String, identity: String, screen: Bool) -> UIView? { nil }
    func releaseVideoView(_ view: UIView) {}

    var screenShareAvailable = true

    /// The broadcast picker's yes, at once: this device's tile shares its screen (or stops).
    func setScreenShare(callId: String, _ on: Bool) {
        log.append("share \(on)")
        edit(callId) { call in
            if let i = call.participants.firstIndex(where: \.isLocal) { call.participants[i].sharing = on }
        }
    }

    func ringChanged(callId: String) { log.append("ringChanged \(callId)") }
}

/// The stand-in server of the call screen's requests.
@MainActor
final class StubCallServer: CallServerActions {
    var available = true
    var stopAnswers: [Bool] = []
    /// Called as the switch-off request goes out.
    var onStop: () -> Void = {}
    private(set) var log: [String] = []

    func callsAvailable(server: String) async -> Bool { available }

    func stopTranscription(server: String, callId: String) async -> Bool {
        log.append("stop \(server) \(callId)")
        onStop()
        return stopAnswers.isEmpty ? true : stopAnswers.removeFirst()
    }

    func ring(server: String, callId: String, userIds: [String]) async -> Bool {
        log.append("ring \(server) \(userIds.joined(separator: ","))")
        return true
    }

    func invite(server: String, callId: String, query: String, emailAfterCall: Bool) async -> InviteOutcome {
        log.append("invite \(server) \(query)" + (emailAfterCall ? " email-after" : ""))
        guestList.append(CallGuest(id: "link-\(guestList.count + 1)", name: "", email: query, state: .invited))
        return .sent(email: query)
    }

    /// The call's guests (a stub call starts with two: one in the call, one invited).
    var guestList: [CallGuest] = [
        CallGuest(id: "link-a", name: "Paul Durand", email: "paul.durand@example.com", state: .inCall),
        CallGuest(id: "link-b", name: "", email: "ines.morel@example.com", state: .invited),
    ]
    var guestsReachable = true
    var withdrawAnswers: [Bool] = []

    func guests(server: String, callId: String) async -> [CallGuest]? {
        log.append("guests \(server) \(callId)")
        return guestsReachable ? guestList : nil
    }

    func withdrawGuest(server: String, callId: String, linkId: String) async -> Bool {
        log.append("withdraw \(server) \(linkId)")
        let ok = withdrawAnswers.isEmpty ? true : withdrawAnswers.removeFirst()
        if ok, let i = guestList.firstIndex(where: { $0.id == linkId }) { guestList[i].state = .withdrawn }
        return ok
    }
}

/// Sample calls: names from the seed's fictional company.
enum StubCalls {
    static let names = [
        "Amina Cherif", "Lucas Pereira", "Tobias Braun", "Margot Dufour", "Elodie Vasseur", "Jonas Weber",
        "Claire Martin", "Nadia Haddad", "Tomas Novak",
    ]

    static func participant(_ i: Int, local: Bool = false, speaking: Bool = false, sharing: Bool = false,
                            muted: Bool = false, guest: Bool = false) -> CallParticipant {
        let identity = local ? "me:phone" : guest ? "guest:link\(i)" : "u\(i):device"
        return CallParticipant(
            identity: identity, name: local ? "Elodie Vasseur" : names[i % names.count], isLocal: local,
            speaking: speaking, micEnabled: !muted, cameraEnabled: false, quality: i == 3 ? .poor : .good,
            sharing: sharing)
    }

    /// A connected call with `people` participants (this device first), started 4:07 ago.
    static func call(people: Int, sharing: Bool = false, presenting: Bool = false, threadId: String = "thread-design",
                     server: String = "https://stub.liaison.test", title: String = "Design review",
                     now: Date = Date()) -> CallSnapshot {
        var s = CallSnapshot(callId: "call-1", threadId: threadId, server: server, title: title, incoming: false,
                             phase: .connected, micEnabled: true, cameraEnabled: false, speaker: false,
                             transcription: true, recorder: "recording", error: nil,
                             connectedAt: now.addingTimeInterval(-247))
        var list = [participant(0, local: true, sharing: presenting)]
        for i in 1..<max(people, 1) {
            list.append(participant(i, speaking: i == 1, sharing: sharing && i == 2, muted: i == 2, guest: i == 4))
        }
        s.participants = list
        return s
    }

    #if DEBUG
    /// `-LiaisonStubCall <n>`: the app opens on a live call with n people (UI tests).
    @MainActor
    static func makeController(_ args: [String]) -> CallsController? {
        guard let i = args.firstIndex(of: "-LiaisonStubCall") else { return nil }
        let people = i + 1 < args.count ? Int(args[i + 1]) ?? 4 : 4
        let engine = StubCallEngine(calls: [call(people: people)])
        let controller = CallsController(engine: engine, server: StubCallServer())
        controller.requestMicrophone = { true }
        controller.openSettings = {}
        engine.onChange = { [weak controller] in controller?.engineChanged() }
        let ringable = (5..<8).map { ChatParticipant(id: "u\($0)", name: names[$0], isAgent: false) }
        controller.remember(CallContext(title: "Design review", group: true, ringable: ringable), threadId: "thread-design")
        controller.engineChanged()
        controller.screenShown = true
        return controller
    }
    #endif
}
