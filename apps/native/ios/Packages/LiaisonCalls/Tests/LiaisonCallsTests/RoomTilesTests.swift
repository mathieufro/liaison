// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest
@testable import LiaisonCalls

/// The call screen's room view (web room-view.ts) and the hand-off to the app's call screen.
final class RoomTilesTests: XCTestCase {
    private func p(_ identity: String, local: Bool = false) -> CallParticipant {
        CallParticipant(identity: identity, name: "N", isLocal: local, speaking: false, micEnabled: true,
                        cameraEnabled: false, quality: .good)
    }

    /// CALI-2: a tile keys its video by the track it can draw; LiveKit's late subscription
    /// or a replaced track changes the snapshot, so the tile redraws instead of staying blank.
    func testAVideoTrackIsDrawableOnlyOnceSubscribedAndUnmuted() {
        XCTAssertNil(RoomTiles.drawableTrack(sid: "TR_1", hasTrack: false, muted: false), "published, not subscribed yet")
        XCTAssertNil(RoomTiles.drawableTrack(sid: "TR_1", hasTrack: true, muted: true))
        XCTAssertNil(RoomTiles.drawableTrack(sid: nil, hasTrack: true, muted: false))
        XCTAssertEqual(RoomTiles.drawableTrack(sid: "TR_1", hasTrack: true, muted: false), "TR_1")
        var subscribed = p("u1:d")
        subscribed.cameraEnabled = true
        var pending = subscribed
        subscribed.cameraTrack = "TR_1"
        XCTAssertNotEqual(pending, subscribed, "the subscription is a change of the snapshot")
        pending.cameraTrack = "TR_1"
        subscribed.cameraTrack = "TR_2"
        XCTAssertNotEqual(pending, subscribed, "a replaced track too")
    }

    func testAGuestIsTheServersGuestIdentityOnly() {
        XCTAssertTrue(p("guest:link-1").isGuest)
        XCTAssertEqual(p("guest:link-1").userId, "")
        // A member whose name or device id says guest is still a member.
        XCTAssertFalse(p("u-guest:dev-1").isGuest)
        XCTAssertEqual(p("u-guest:dev-1").userId, "u-guest")
        XCTAssertEqual(p("u1").userId, "u1")
        XCTAssertEqual(RoomTiles.userIdOf(":dev"), ":dev")
    }

    func testQualityMapsLiveKitsNamesAndDefaultsToUnknown() {
        XCTAssertEqual(RoomTiles.quality("excellent"), .excellent)
        XCTAssertEqual(RoomTiles.quality("EXCELLENT"), .excellent)
        XCTAssertEqual(RoomTiles.quality("lost"), .lost)
        XCTAssertEqual(RoomTiles.quality("poor"), .poor)
        XCTAssertEqual(RoomTiles.quality("something_new"), .unknown)
        XCTAssertEqual(RoomTiles.quality(nil), .unknown)
        XCTAssertEqual(LinkQuality.good.rawValue, "good")
    }

    func testThisDeviceComesFirstAndOnlyOnce() {
        let me = p("u1:a", local: true)
        let tiles = RoomTiles.ordered(local: me, remote: [p("u2:b"), p("u1:a", local: true), p("guest:g")])
        XCTAssertEqual(tiles.map(\.identity), ["u1:a", "u2:b", "guest:g"])
        XCTAssertEqual(RoomTiles.ordered(local: nil, remote: [p("u2:b")]).map(\.identity), ["u2:b"])
    }

    func testRemotesFollowJoinOrder() {
        let t0 = Date(timeIntervalSince1970: 100)
        let order = RoomTiles.joinOrder([("c", nil), ("b", t0.addingTimeInterval(5)), ("a", t0)])
        XCTAssertEqual(order, ["a", "b", "c"], "earliest join first; unknown join time last")
    }

    func testTheAppScreenTakesOverOnlyALiveCallOnAnUnlockedPhone() {
        XCTAssertTrue(RoomTiles.handOffToApp(phase: .connecting, deviceLocked: false, appHasScreen: true))
        XCTAssertTrue(RoomTiles.handOffToApp(phase: .connected, deviceLocked: false, appHasScreen: true))
        XCTAssertFalse(RoomTiles.handOffToApp(phase: .connected, deviceLocked: true, appHasScreen: true),
                       "locked: the call stays on the system call screen")
        XCTAssertFalse(RoomTiles.handOffToApp(phase: .ringing, deviceLocked: false, appHasScreen: true), "still ringing")
        XCTAssertFalse(RoomTiles.handOffToApp(phase: .ended, deviceLocked: false, appHasScreen: true))
        XCTAssertFalse(RoomTiles.handOffToApp(phase: .connected, deviceLocked: false, appHasScreen: false), "no app screen")
    }
}

/// The snapshot's room and transcription fields.
final class CallSnapshotTests: XCTestCase {
    private func snapshot(_ phase: CallSnapshot.Phase, transcription: Bool = true,
                          recorder: String = "recording") -> CallSnapshot {
        CallSnapshot(callId: "c1", threadId: "t1", server: "https://s", title: "T", incoming: true, phase: phase,
                     micEnabled: true, cameraEnabled: false, speaker: false, transcription: transcription,
                     recorder: recorder)
    }

    func testNewFieldsStartEmpty() {
        let s = snapshot(.connecting)
        XCTAssertFalse(s.reconnecting)
        XCTAssertEqual(s.participants, [])
    }

    func testTranscriptionOffSwitchesTheFlagOffAndStopsTheRecorder() {
        var s = snapshot(.connected)
        XCTAssertTrue(s.applyTranscriptionStop(.transcriptionOff))
        XCTAssertFalse(s.transcription)
        XCTAssertEqual(s.recorder, "transcription_off")
        XCTAssertTrue(s.transcriptStopped)
    }

    func testOtherDeviceKeepsTheCallTranscribed() {
        var s = snapshot(.connected)
        XCTAssertTrue(s.applyTranscriptionStop(.otherDevice))
        XCTAssertTrue(s.transcription, "the call is still transcribed, by the other device")
        XCTAssertEqual(s.recorder, "other_device")
    }

    func testOtherDeviceOnAnUntranscribedCallChangesNothing() {
        var s = snapshot(.connected, transcription: false, recorder: "idle")
        XCTAssertFalse(s.applyTranscriptionStop(.otherDevice))
        XCTAssertEqual(s.recorder, "idle")
    }

    func testOnlyALiveCallStops() {
        var ringing = snapshot(.ringing, recorder: "idle")
        XCTAssertFalse(ringing.applyTranscriptionStop(.transcriptionOff))
        XCTAssertEqual(ringing.recorder, "idle")
        var connecting = snapshot(.connecting, recorder: "idle")
        XCTAssertTrue(connecting.applyTranscriptionStop(.transcriptionOff), "joining counts: the recorder must not start")
        XCTAssertTrue(connecting.transcriptStopped)
    }

    func testTheServersStopOutcomesMapToTheSameStates() {
        var off = snapshot(.connected)
        off.applyServerStop(reason: "transcription_off")
        XCTAssertEqual(off.recorder, "transcription_off")
        XCTAssertFalse(off.transcription)
        var other = snapshot(.connected)
        other.applyServerStop(reason: "other_device")
        XCTAssertEqual(other.recorder, "other_device")
        XCTAssertTrue(other.transcription)
        var removed = snapshot(.connected)
        removed.applyServerStop(reason: "removed")
        XCTAssertEqual(removed.recorder, "removed")
    }
}

/// The room metadata the server sets when transcription goes off (reaches a locked phone too).
final class RoomMetadataTests: XCTestCase {
    func testTranscriptionFlagIsReadFromVersionOne() {
        XCTAssertEqual(RoomMetadata.transcription(#"{"v":1,"transcription":false,"transcriptionOffAt":"2026-11-30T10:00:00Z"}"#), false)
        XCTAssertEqual(RoomMetadata.transcription(#"{"v":1,"transcription":true,"transcriptionOffAt":null}"#), true)
    }

    func testAnythingElseIsIgnored() {
        XCTAssertNil(RoomMetadata.transcription(nil))
        XCTAssertNil(RoomMetadata.transcription(""))
        XCTAssertNil(RoomMetadata.transcription("not json"))
        XCTAssertNil(RoomMetadata.transcription(#"{"v":2,"transcription":false}"#), "unknown version")
        XCTAssertNil(RoomMetadata.transcription(#"{"transcription":false}"#), "no version")
        XCTAssertNil(RoomMetadata.transcription(#"{"v":1,"transcription":"false"}"#), "not a boolean")
        XCTAssertNil(RoomMetadata.transcription(#"{"v":1}"#))
        XCTAssertNil(RoomMetadata.transcription(#"[1]"#))
    }

    func testOnlyAnOffFlagStopsTheRecorder() {
        XCTAssertEqual(RoomMetadata.stopReason(#"{"v":1,"transcription":false,"transcriptionOffAt":"x"}"#), .transcriptionOff)
        XCTAssertNil(RoomMetadata.stopReason(#"{"v":1,"transcription":true,"transcriptionOffAt":null}"#))
        XCTAssertNil(RoomMetadata.stopReason("garbage"))
    }

    func testASharerIsMarkedAndNobodyIsByDefault() {
        XCTAssertFalse(CallParticipant(identity: "u1:d", name: "N", isLocal: false, speaking: false, micEnabled: true,
                                       cameraEnabled: false, quality: .good).sharing)
        let sharer = CallParticipant(identity: "u2:d", name: "N", isLocal: false, speaking: false, micEnabled: true,
                                     cameraEnabled: false, quality: .good, sharing: true)
        XCTAssertTrue(sharer.sharing)
    }

    func testTheHostCanBuildASnapshot() {
        let s = CallSnapshot(callId: "c", threadId: "t", server: "https://s", title: "T", incoming: false, phase: .connected,
                             micEnabled: true, cameraEnabled: false, speaker: false, transcription: true, recorder: "recording",
                             participants: [CallParticipant(identity: "me:d", name: "N", isLocal: true, speaking: false,
                                                             micEnabled: true, cameraEnabled: false, quality: .good)])
        XCTAssertTrue(s.isLive)
        XCTAssertEqual(s.participants.count, 1)
        XCTAssertNil(s.connectedAt)
    }
}
