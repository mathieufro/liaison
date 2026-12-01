// SPDX-License-Identifier: FSL-1.1-ALv2
import LiaisonCalls
import XCTest

@testable import Liaison

/// The call screen's per-call state: pin and unpin, a new share taking the stage, the
/// controls hiding and coming back (the revealing tap does nothing else), never while a
/// sheet is open or VoiceOver explores.
@MainActor
final class CallStageModelTests: XCTestCase {
    func testTapATileToPinItAndAgainToUnpin() {
        let m = CallStageModel()
        m.update(participants: StubCalls.call(people: 4).participants, now: 0)
        m.pin("u2:device:person")
        XCTAssertEqual(m.layout.stage?.identity, "u2:device")
        XCTAssertEqual(m.layout.reason, .pinned)
        m.pin("u2:device:person")
        XCTAssertNil(m.layout.stage)
    }

    func testANewShareClearsThePinAndTakesTheStage() {
        let m = CallStageModel()
        m.update(participants: StubCalls.call(people: 4).participants, now: 0)
        m.pin("u1:device:person")
        m.update(participants: StubCalls.call(people: 4, sharing: true).participants, now: 1)
        XCTAssertEqual(m.layout.stage, StageItem(identity: "u2:device", screen: true))
        XCTAssertNil(m.pinned)
    }

    func testTheControlsHideAndTheRevealingTapPinsNothing() {
        let m = CallStageModel()
        m.update(participants: StubCalls.call(people: 4).participants, now: 0)
        m.hideControls(voiceOver: false)
        XCTAssertFalse(m.controlsVisible)
        m.pin("u1:device:person")
        XCTAssertTrue(m.controlsVisible)
        XCTAssertNil(m.pinned, "the tap that brought the controls back did nothing else")
        m.tapStage()
        XCTAssertFalse(m.controlsVisible, "a tap on the stage hides them again")
        m.tapStage()
        XCTAssertTrue(m.controlsVisible)
    }

    func testTheControlsStayWhileASheetIsOpenOrVoiceOverExplores() {
        let m = CallStageModel()
        m.moreOpen = true
        m.hideControls(voiceOver: false)
        XCTAssertTrue(m.controlsVisible)
        m.moreOpen = false
        m.togglePanel(.people)
        m.hideControls(voiceOver: false)
        XCTAssertTrue(m.controlsVisible)
        m.togglePanel(.people)
        XCTAssertNil(m.panel)
        m.hideControls(voiceOver: true)
        XCTAssertTrue(m.controlsVisible)
    }

    func testEveryControlUseRestartsTheHideTimer() {
        let m = CallStageModel()
        let before = m.touches
        m.touched()
        XCTAssertEqual(m.touches, before + 1)
    }
}
