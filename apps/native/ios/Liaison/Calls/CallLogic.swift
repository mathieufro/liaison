// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import LiaisonCalls

/// The transcription state this device shows while in the call (web call-status.ts).
enum TranscriptionBadge: Equatable, Sendable { case on, off, otherDevice }

/// The calls rules of the app's screens, as pure functions (the Android app's CallLogic).
enum CallLogic {
    private static let callableTypes: Set<String> = ["thread", "agent_chat"]

    /// The other human members of a thread (the people a call can ring).
    static func otherHumans(_ people: [ChatParticipant], me: String) -> [ChatParticipant] {
        people.filter { !$0.isAgent && $0.id != me }
    }

    /// The thread can hold a call (the server's rule, api calls service `othersToCall`): a
    /// conversation (`thread` or `agent_chat`) with another human. The server re-checks.
    static func canCall(type: String, people: [ChatParticipant], me: String) -> Bool {
        callableTypes.contains(type) && !otherHumans(people, me: me).isEmpty
    }

    /// Three or more humans: Call rings nobody, Ring… picks.
    static func isGroup(people: [ChatParticipant], me: String) -> Bool { otherHumans(people, me: me).count >= 2 }

    /// Ring…'s people: the conversation's members not already in the call (a member in the
    /// call rung again would get a VoIP push for the call they are in).
    static func ringable(_ people: [ChatParticipant], inCall: [CallParticipant]) -> [ChatParticipant] {
        let present = Set(inCall.map(\.userId).filter { !$0.isEmpty })
        return people.filter { !present.contains($0.id) }
    }

    /// The key of a tile's video view: the track it draws (a subscription or a replaced
    /// track makes a new view), nil while there is nothing to draw (the avatar shows).
    static func videoKey(_ p: CallParticipant, screen: Bool) -> String? {
        if screen { return p.screenTrack.map { "\(p.identity):screen:\($0)" } }
        guard p.cameraEnabled, let track = p.cameraTrack else { return nil }
        return "\(p.identity):camera:\(track)"
    }

    /// "4:07", "1:02:09" (web formatCallDuration).
    static func duration(_ totalSeconds: Int) -> String {
        let s = max(0, totalSeconds)
        let h = s / 3600, m = (s % 3600) / 60, sec = s % 60
        return h > 0 ? String(format: "%d:%02d:%02d", h, m, sec) : String(format: "%d:%02d", m, sec)
    }

    /// The badge (web `transcriptionBadge`) from the engine's flag and recorder state: Off
    /// too when this device's recorder stopped or the microphone is not allowed, since
    /// nothing of this device is transcribed then.
    static func badge(transcription: Bool, recorder: String, micGranted: Bool = true) -> TranscriptionBadge {
        if recorder == TranscriptionStopReason.otherDevice.rawValue { return .otherDevice }
        if !transcription || recorder == TranscriptionStopReason.transcriptionOff.rawValue || recorder == "stopped"
            || recorder == "removed" || !micGranted
        {
            return .off
        }
        return .on
    }

    /// The server's own guest mark on a name (minted in English).
    static func guestTyped(_ name: String) -> String {
        var typed = name
        if typed.hasSuffix(" (guest)") { typed.removeLast(" (guest)".count) }
        typed = typed.trimmingCharacters(in: .whitespaces)
        return typed.isEmpty ? "?" : typed
    }

    /// How a tile names a person: You, a guest always marked as one (an outside person who
    /// types a colleague's name is never shown as that colleague), else the name.
    static func tileName(_ p: CallParticipant) -> String {
        if p.isLocal { return String(localized: "calls.ui.you") }
        if p.isGuest { return String(format: String(localized: "calls.ui.guestTileName"), guestTyped(p.name)) }
        return p.name.isEmpty ? "?" : p.name
    }

    /// The name the avatar's initials come from.
    static func avatarName(_ p: CallParticipant) -> String {
        p.isGuest ? guestTyped(p.name) : (p.name.isEmpty ? tileName(p) : p.name)
    }

    /// The status line under the call's title: Connecting, Reconnecting, else the duration.
    static func status(phase: CallSnapshot.Phase, reconnecting: Bool, connectedAt: Date?, now: Date) -> String {
        if reconnecting { return String(localized: "calls.ui.reconnecting") }
        guard phase == .connected, let connectedAt else { return String(localized: "calls.ui.connecting") }
        return duration(Int(now.timeIntervalSince(connectedAt)))
    }

    static func badgeText(_ badge: TranscriptionBadge) -> String {
        switch badge {
        case .on: String(localized: "calls.ui.transcribing")
        case .off: String(localized: "calls.ui.transcriptionOff")
        case .otherDevice: String(localized: "calls.ui.transcribingOtherDevice")
        }
    }

    static func qualityLabel(_ q: LinkQuality) -> String {
        switch q {
        case .excellent: String(localized: "calls.ui.qualityExcellent")
        case .good: String(localized: "calls.ui.qualityGood")
        case .poor: String(localized: "calls.ui.qualityPoor")
        case .lost: String(localized: "calls.ui.qualityLost")
        case .unknown: String(localized: "calls.ui.qualityUnknown")
        }
    }
}
