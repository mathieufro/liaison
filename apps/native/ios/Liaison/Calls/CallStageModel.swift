// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import LiaisonCalls
import Observation

/// The stage's side panel: the people in the call or the conversation's chat.
enum CallPanel: String, Sendable { case people, chat }

/// The call screen's own state for one call: the layout preference, the pin, the share
/// order, the debounced speaking highlight, the speaker the stage follows, and whether the
/// controls show. Pure state and rules: the view draws it, the tests drive it.
@Observable
@MainActor
final class CallStageModel {
    var preference: StagePreference = .auto
    private(set) var pinned: String?
    private(set) var shareOrder: [String] = []
    private(set) var speaking: [String: CallStageLayout.SpeakerTrack] = [:]
    private(set) var stageSpeaker: String?
    private(set) var participants: [CallParticipant] = []
    /// The controls (top bar and control bar) show; they hide after a few seconds untouched.
    private(set) var controlsVisible = true
    /// Bumped on every touch: the hide timer restarts from it.
    private(set) var touches = 0
    var panel: CallPanel?
    var moreOpen = false
    var ringOpen = false
    var inviteOpen = false

    /// A sheet or panel is open: the controls stay.
    var sheetOpen: Bool { moreOpen || ringOpen || inviteOpen || panel != nil }

    var layout: StageLayout {
        CallStageLayout.choose(participants: participants, shareOrder: shareOrder, pinned: pinned,
                               preference: preference, stageSpeaker: stageSpeaker)
    }

    func isSpeaking(_ identity: String) -> Bool { speaking[identity]?.shown == true }

    /// A new reading of the room: shares in the order they started (a new one clears the pin
    /// so it takes the stage), then the speaking state folded in.
    func update(participants: [CallParticipant], now: TimeInterval) {
        self.participants = participants
        let sharers = participants.filter(\.sharing).map(\.identity)
        let next = CallStageLayout.nextShareOrder(shareOrder, sharingNow: sharers)
        pinned = CallStageLayout.nextPinOnShares(pinned, prevOrder: shareOrder, nextOrder: next)
        shareOrder = next
        tick(now: now)
    }

    /// The debounce's clock (the view ticks it while the call shows).
    func tick(now: TimeInterval) {
        speaking = CallStageLayout.stepSpeaking(
            speaking, raw: Dictionary(participants.map { ($0.identity, $0.speaking) }, uniquingKeysWith: { a, _ in a }),
            now: now)
        stageSpeaker = CallStageLayout.stepStageSpeaker(
            stageSpeaker, speaking: speaking, candidates: participants.filter { !$0.isLocal && $0.speaking }.map(\.identity),
            now: now)
    }

    /// A control was used: the hide timer starts again.
    func touched() { touches += 1 }

    /// A tap on the stage: hides the controls, or brings them back (and does nothing else).
    func tapStage() {
        if controlsVisible {
            controlsVisible = false
        } else {
            controlsVisible = true
            touches += 1
        }
    }

    /// The hide timer ran out (never while a sheet is open or VoiceOver explores).
    func hideControls(voiceOver: Bool) {
        guard !sheetOpen, !voiceOver else { return }
        controlsVisible = false
    }

    /// Tap a tile: pin it to the stage, tap again to unpin. With the controls hidden, the
    /// tap brings them back and pins nothing.
    func pin(_ key: String) {
        guard controlsVisible else {
            tapStage()
            return
        }
        touches += 1
        pinned = pinned == key ? nil : key
    }

    func togglePanel(_ which: CallPanel) { panel = panel == which ? nil : which }
}
