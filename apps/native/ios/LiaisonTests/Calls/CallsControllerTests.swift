// SPDX-License-Identifier: FSL-1.1-ALv2
import LiaisonCalls
import XCTest

@testable import Liaison

/// The app's calls controller over a stand-in engine and server: entry, hand-off, the
/// minimised strip, the call's own server for the call screen's requests (CAL-2), and the
/// refused transcription switch-off that can be retried.
@MainActor
final class CallsControllerTests: XCTestCase {
    private var engine: StubCallEngine!
    private var server: StubCallServer!
    private var calls: CallsController!

    override func setUp() async throws {
        engine = StubCallEngine()
        server = StubCallServer()
        calls = CallsController(engine: engine, server: server)
        calls.requestMicrophone = { true }
        calls.microphoneAllowed = { true }
        engine.onChange = { [weak calls] in calls?.engineChanged() }
    }

    private let context = CallContext(title: "Design review", group: true, ringable: [])

    func testCallStartsOnTheConversationsServerAndShowsTheStage() async {
        await calls.call(threadId: "t1", server: "https://a.example", context: context)
        XCTAssertEqual(engine.log, ["start https://a.example t1"])
        XCTAssertEqual(calls.call?.threadId, "t1")
        XCTAssertTrue(calls.screenShown)
        XCTAssertFalse(calls.minimised)
        XCTAssertEqual(calls.context?.title, "Design review")
    }

    func testCallingTheThreadOfTheLiveCallGoesBackToItsScreen() async {
        await calls.call(threadId: "t1", server: "https://a.example", context: context)
        calls.minimise()
        XCTAssertTrue(calls.minimised)
        await calls.call(threadId: "t1", server: "https://a.example", context: context)
        XCTAssertTrue(calls.screenShown)
        XCTAssertEqual(engine.log.count, 1, "no second start")
    }

    func testAFailedStartSaysSoAndShowsNoScreen() async {
        engine.startError = CallsAPIError(status: 0, code: nil, message: nil)
        await calls.call(threadId: "t1", server: "https://a.example", context: context)
        XCTAssertNil(calls.call)
        XCTAssertFalse(calls.screenShown)
        XCTAssertEqual(calls.toast?.text, String(localized: "native.calls.noConnection"))
    }

    func testARefusedMicrophoneStillJoinsAndTheStageSaysSo() async {
        calls.requestMicrophone = { false }
        await calls.call(threadId: "t1", server: "https://a.example", context: context)
        XCTAssertNotNil(calls.call)
        XCTAssertFalse(calls.micGranted)
    }

    func testTheEnginesHandOffShowsTheAnsweredCall() {
        engine.calls = [StubCalls.call(people: 2)]
        calls.handOff(engine.calls[0])
        XCTAssertTrue(calls.screenShown)
        XCTAssertEqual(calls.context?.title, "Design review", "a call answered from a ring is named by its CallKit title")
    }

    func testLeavingEndsTheCallAndTakesTheScreenAndStripAway() async {
        await calls.call(threadId: "t1", server: "https://a.example", context: context)
        calls.minimise()
        calls.leave()
        XCTAssertNil(calls.call)
        XCTAssertFalse(calls.screenShown)
        XCTAssertFalse(calls.minimised)
    }

    func testControlsReachTheEngine() async {
        await calls.call(threadId: "t1", server: "https://a.example", context: context)
        calls.setMuted(true)
        calls.setCamera(true)
        XCTAssertEqual(calls.call?.micEnabled, false)
        XCTAssertEqual(calls.call?.cameraEnabled, true)
        XCTAssertEqual(Array(engine.log.suffix(2)), ["mute true", "camera true"])
    }

    func testTheCallScreensRequestsGoToTheCallsServerNotTheOneShown() async {
        engine.calls = [StubCalls.call(people: 3, server: "https://b.example")]
        calls.engineChanged()
        await calls.ring(["u7"])
        await calls.invite("guest@example.com")
        await calls.invite("guest@example.com", emailAfterCall: true)
        await calls.stopTranscription()
        XCTAssertEqual(server.log, [
            "ring https://b.example u7", "invite https://b.example guest@example.com", "guests https://b.example call-1",
            "invite https://b.example guest@example.com email-after", "guests https://b.example call-1",
            "stop https://b.example call-1",
        ], "the summary e-mail option is off unless asked for; the guest list follows each invite")
        XCTAssertEqual(calls.inviteOutcome, .sent(email: "guest@example.com"))
    }

    /// CALI-6: this phone stops recording on the press, before the server answers; a
    /// refusal leaves it stopped here and the switch usable again to retry for everyone.
    func testTheSwitchOffStopsThisPhoneOnThePressAndARefusalCanBeRetried() async {
        engine.calls = [StubCalls.call(people: 2)]
        calls.engineChanged()
        server.stopAnswers = [false, true]
        var recorderAtRequest: String?
        server.onStop = { [unowned self] in recorderAtRequest = self.engine.calls.first?.recorder }
        await calls.stopTranscription()
        XCTAssertEqual(recorderAtRequest, TranscriptionStopReason.transcriptionOff.rawValue,
                       "stopped before the round trip, not after it")
        XCTAssertTrue(calls.stopFailed)
        XCTAssertFalse(calls.stopping, "the switch is usable again")
        XCTAssertEqual(calls.call?.recorder, TranscriptionStopReason.transcriptionOff.rawValue, "it stays off here")
        await calls.stopTranscription()
        XCTAssertFalse(calls.stopFailed)
        XCTAssertEqual(server.log.filter { $0.hasPrefix("stop") }.count, 2)
    }

    func testANewCallStartsWithAFreshStage() async {
        engine.calls = [StubCalls.call(people: 4)]
        calls.engineChanged()
        calls.stage.pin("u1:device:person")
        calls.stage.preference = .spotlight
        engine.calls = []
        calls.engineChanged()
        engine.calls = [StubCalls.call(people: 4, threadId: "t2")]
        engine.calls[0] = CallSnapshot(callId: "call-2", threadId: "t2", server: "https://s", title: "Other", incoming: false,
                                       phase: .connected, micEnabled: true, cameraEnabled: false, speaker: false,
                                       transcription: true, recorder: "recording")
        calls.engineChanged()
        XCTAssertEqual(calls.stage.preference, .auto)
        XCTAssertNil(calls.stage.layout.stage)
    }

    // ---- review batch 1 (CALI-1, -3, -7, -9, -10) -----------------------------------------

    /// CALI-1: a sign-out of the call's server leaves the call first (bounded), so its leave
    /// and last chunk still go; a call on another server is left alone.
    func testSigningOutOfTheCallsServerLeavesTheCallFirst() async {
        engine.calls = [StubCalls.call(people: 2, server: "https://a.example")]
        calls.engineChanged()
        await calls.endCall(onServer: "https://b.example")
        XCTAssertNotNil(calls.call, "another server's sign-out keeps the call")
        await calls.endCall(onServer: "https://a.example")
        XCTAssertEqual(engine.log, ["endWait call-1"])
        XCTAssertNil(calls.call)
        XCTAssertFalse(calls.screenShown)
    }

    /// CALI-1: the core ended the session: the call there is left at once (its room).
    func testASessionTheCoreEndedLeavesItsCall() {
        engine.calls = [StubCalls.call(people: 2, server: "https://a.example")]
        calls.engineChanged()
        calls.sessionEnded(onServer: "https://a.example")
        XCTAssertEqual(engine.log, ["end call-1"])
        XCTAssertNil(calls.call)
    }

    /// CALI-7: Call in another conversation asks first; yes leaves the live call (awaited)
    /// and then starts the new one; no keeps the live call.
    func testCallingElsewhereAsksThenLeavesBeforeStarting() async {
        await calls.call(threadId: "t1", server: "https://a.example", context: context)
        let other = CallContext(title: "Launch", group: false, ringable: [])
        await calls.call(threadId: "t2", server: "https://a.example", context: other)
        XCTAssertEqual(calls.pendingSwitch?.threadId, "t2")
        XCTAssertEqual(calls.pendingSwitch?.liveTitle, "Design review")
        XCTAssertEqual(engine.log, ["start https://a.example t1"], "nothing ended before the answer")
        calls.cancelSwitch()
        XCTAssertNil(calls.pendingSwitch)
        XCTAssertEqual(calls.call?.threadId, "t1")
        await calls.call(threadId: "t2", server: "https://a.example", context: other)
        await calls.confirmSwitch()
        XCTAssertEqual(engine.log, ["start https://a.example t1", "endWait call-1", "start https://a.example t2"])
        XCTAssertEqual(calls.call?.threadId, "t2")
    }

    /// CALI-9: a refused start says why in the person's language, never the engine's English.
    func testARefusedStartSaysWhyInTheAppsWords() async {
        for (status, key) in [(401, "native.calls.signInAgain"), (403, "native.calls.callsOff"),
                              (409, "native.calls.couldNotConnect"), (0, "native.calls.noConnection")] {
            engine.startError = CallsAPIError(status: status, code: nil, message: "server words")
            await calls.call(threadId: "t\(status)", server: "https://a.example", context: context)
            XCTAssertEqual(calls.toast?.text, NSLocalizedString(key, comment: ""), "\(status)")
        }
    }

    /// CALI-9: a call that ends on a failure says why (the screen closes with it).
    func testACallThatEndsOnAFailureSaysWhy() {
        var ended = StubCalls.call(people: 2)
        ended.phase = .ended
        calls.callFailed(ended)
        XCTAssertNil(calls.toast, "an ordinary end says nothing")
        ended.error = "The call could not connect"
        calls.callFailed(ended)
        XCTAssertEqual(calls.toast?.text, String(localized: "native.calls.couldNotConnect"))
        calls.microphoneAllowed = { false }
        calls.callFailed(ended)
        XCTAssertEqual(calls.toast?.text, String(localized: "native.calls.micOff"))
    }

    /// CALI-10: a call answered from CallKit reads the microphone permission too.
    func testACallAnsweredFromCallKitShowsTheMicrophoneWarning() {
        calls.microphoneAllowed = { false }
        engine.calls = [StubCalls.call(people: 2)]
        calls.handOff(engine.calls[0])
        XCTAssertFalse(calls.micGranted)
    }

    /// CALI-3: Ring… never offers someone already in the call.
    func testRingOffersOnlyPeopleNotInTheCall() {
        let inCall = StubCalls.call(people: 3).participants // me, u1, u2
        let people = ["u1", "u2", "u5"].map { ChatParticipant(id: $0, name: $0, isAgent: false) }
        XCTAssertEqual(CallLogic.ringable(people, inCall: inCall).map(\.id), ["u5"])
    }

    /// CALI-2: a tile's video is keyed by its track, and there is none to draw until LiveKit
    /// subscribed it (the avatar shows, then a new view when the track arrives or changes).
    func testTheTilesVideoFollowsTheTrack() {
        var p = StubCalls.participant(1)
        p.cameraEnabled = true
        XCTAssertNil(CallLogic.videoKey(p, screen: false), "camera on, track not subscribed yet: the avatar")
        p.cameraTrack = "TR_a"
        let first = CallLogic.videoKey(p, screen: false)
        XCTAssertNotNil(first)
        p.cameraTrack = "TR_b"
        XCTAssertNotEqual(CallLogic.videoKey(p, screen: false), first, "a replaced track makes a new view")
        p.cameraEnabled = false
        XCTAssertNil(CallLogic.videoKey(p, screen: false))
        p.sharing = true
        XCTAssertNil(CallLogic.videoKey(p, screen: true))
        p.screenTrack = "TR_s"
        XCTAssertNotNil(CallLogic.videoKey(p, screen: true))
    }

    /// CALI-12: the PiP window's content key changes with the speaker, a camera and a leave.
    func testPictureInPictureRefillsWhenItsPersonChanges() {
        var people = StubCalls.call(people: 2).participants
        let layout = { CallStageLayout.choose(participants: people, shareOrder: [], pinned: nil, preference: .auto,
                                              stageSpeaker: nil) }
        let base = CallPictureInPicture.focusKey(layout(), participants: people)
        people[1].cameraEnabled = true
        people[1].cameraTrack = "TR_1"
        let camera = CallPictureInPicture.focusKey(layout(), participants: people)
        XCTAssertNotEqual(camera, base, "a camera turned on")
        people.removeLast()
        XCTAssertNotEqual(CallPictureInPicture.focusKey(layout(), participants: people), camera, "the person left")
    }

    /// CALI-11: a VoIP token PushKit invalidated is deleted from the servers.
    func testAnInvalidatedVoIPTokenIsDeletedFromTheServers() {
        let bridge = CallsEngineBridge()
        var registered: [String] = []
        var deleted: [String] = []
        bridge.registerToken = { token, _ in registered.append(token) }
        bridge.unregisterToken = { deleted.append($0) }
        bridge.tokenUpdated("ab12", sandbox: true)
        bridge.tokenInvalidated()
        XCTAssertEqual(registered, ["ab12"])
        XCTAssertEqual(deleted, ["ab12"])
        bridge.registerVoIP()
        XCTAssertEqual(registered, ["ab12"], "a dead token is not posted again")
    }

    func testTheCallControlAppearsOnlyWhereACallCanBeHeld() {
        let me = ChatParticipant(id: "me", name: "Me", isAgent: false)
        let ana = ChatParticipant(id: "a", name: "Amina Cherif", isAgent: false)
        let bot = ChatParticipant(id: "g", name: "Support", isAgent: true)
        XCTAssertTrue(CallLogic.canCall(type: "thread", people: [me, ana], me: "me"))
        XCTAssertFalse(CallLogic.canCall(type: "thread", people: [me, bot], me: "me"), "an agent alone cannot be called")
        XCTAssertFalse(CallLogic.canCall(type: "channel", people: [me, ana], me: "me"))
        XCTAssertFalse(CallLogic.isGroup(people: [me, ana, bot], me: "me"))
        XCTAssertTrue(CallLogic.isGroup(people: [me, ana, ChatParticipant(id: "b", name: "Lucas", isAgent: false)], me: "me"))
    }

    func testBadgeAndDuration() {
        XCTAssertEqual(CallLogic.badge(transcription: true, recorder: "recording"), .on)
        XCTAssertEqual(CallLogic.badge(transcription: true, recorder: "other_device"), .otherDevice)
        XCTAssertEqual(CallLogic.badge(transcription: false, recorder: "recording"), .off)
        XCTAssertEqual(CallLogic.badge(transcription: true, recorder: "recording", micGranted: false), .off)
        XCTAssertEqual(CallLogic.duration(247), "4:07")
        XCTAssertEqual(CallLogic.duration(3729), "1:02:09")
        XCTAssertEqual(CallLogic.guestTyped("Jo (guest)"), "Jo")
    }

    // ---- T3.4c: screen share, ring cancel, guests -------------------------------------

    func testShareGoesToTheEngineAndPresentingFollowsThisDevicesTile() async {
        await calls.call(threadId: "t1", server: "https://a.example", context: context)
        XCTAssertTrue(calls.canShareScreen)
        calls.setScreenShare(true)
        XCTAssertTrue(calls.call?.presenting ?? false)
        calls.setScreenShare(false)
        XCTAssertFalse(calls.call?.presenting ?? true)
        XCTAssertEqual(engine.log.suffix(2), ["share true", "share false"])
        engine.screenShareAvailable = false
        XCTAssertFalse(calls.canShareScreen, "a build without the extension offers no Share")
    }

    func testTheSocketsRingCancelReachesTheEngine() {
        calls.ringCancelled(callId: "call-9")
        XCTAssertEqual(engine.log, ["ringChanged call-9"])
    }

    func testRingCancelFramesAreReadFromTheSocket() {
        XCTAssertEqual(CallFrames.ringCancelled(raw: #"{"type":"call_ring_cancel","callId":"c1","reason":"answered"}"#), "c1")
        XCTAssertNil(CallFrames.ringCancelled(raw: #"{"type":"call_ring","callId":"c1"}"#))
        XCTAssertNil(CallFrames.ringCancelled(raw: #"{"type":"call_ring_cancel"}"#))
        XCTAssertNil(CallFrames.ringCancelled(raw: "not json"))
    }

    func testTheGuestListLoadsOnTheCallsServerAndWithdrawMarksTheGuest() async {
        await calls.call(threadId: "t1", server: "https://a.example", context: context)
        await calls.loadGuests()
        XCTAssertEqual(calls.guests.map(\.id), ["link-a", "link-b"])
        XCTAssertEqual(calls.guests.first?.stateText, String(localized: "calls.guest.state.in_call"))
        XCTAssertEqual(calls.guests.last?.label, "ines.morel@example.com", "no name: the address")
        await calls.withdrawGuest("link-a")
        XCTAssertEqual(calls.guests.first?.state, .withdrawn)
        XCTAssertTrue(server.log.contains("withdraw https://a.example link-a"))
        server.withdrawAnswers = [false]
        await calls.withdrawGuest("link-b")
        XCTAssertEqual(calls.guests.last?.state, .invited, "refused: unchanged")
        XCTAssertEqual(calls.toast?.text, String(localized: "native.calls.noConnection"))
    }

    func testAnInviteRefreshesTheGuestListAndAnUnreachableListIsKept() async {
        await calls.call(threadId: "t1", server: "https://a.example", context: context)
        await calls.invite("new@example.com")
        XCTAssertEqual(calls.guests.count, 3)
        server.guestsReachable = false
        await calls.loadGuests()
        XCTAssertEqual(calls.guests.count, 3)
    }

    func testAGuestStateFromTheServerMapsAndAnUnknownOneReadsInvited() {
        XCTAssertEqual(CallGuest.State(rawValue: "in_call"), .inCall)
        XCTAssertNil(CallGuest.State(rawValue: "later"))
    }
}
