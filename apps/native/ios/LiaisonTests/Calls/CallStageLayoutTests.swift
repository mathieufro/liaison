// SPDX-License-Identifier: FSL-1.1-ALv2
import LiaisonCalls
import XCTest

@testable import Liaison

/// The stage layout's rules (the web's stage-layout.ts, the Android app's CallStageLayoutTest).
@MainActor
final class CallStageLayoutTests: XCTestCase {
    private func people(_ n: Int, sharing: Set<Int> = []) -> [CallParticipant] {
        (0..<n).map { StubCalls.participant($0, local: $0 == 0, sharing: sharing.contains($0)) }
    }

    func testGridFitsOneToTwentyFiveTilesInPortraitAndLandscape() {
        for (w, h) in [(CGFloat(386), CGFloat(640)), (CGFloat(820), CGFloat(360))] {
            let range = CallStageLayout.aspectRange(width: w, height: h)
            for n in 1...25 {
                let d = CallStageLayout.gridDims(count: n, width: w, height: h)
                XCTAssertGreaterThanOrEqual(d.cols * d.rows, n, "\(n) in \(w)x\(h)")
                XCTAssertLessThanOrEqual(CGFloat(d.cols) * d.tileW + CGFloat(d.cols - 1) * 8, w + 0.5, "\(n) width")
                XCTAssertLessThanOrEqual(CGFloat(d.rows) * d.tileH + CGFloat(d.rows - 1) * 8, h + 0.5, "\(n) height")
                XCTAssertGreaterThan(d.tileW, 0, "\(n) tiles have a size")
                let aspect = d.tileW / d.tileH
                XCTAssertTrue(aspect >= range.lowerBound - 0.02 && aspect <= range.upperBound + 0.02,
                              "\(n) in \(w)x\(h): cell aspect \(aspect) outside 4:3..16:9 (or its portrait mirror)")
            }
        }
    }

    /// e798 B1: the grid fills the box (area-scored cells, no rows > cols penalty): six
    /// people in a 1440 x 720 stage are 3 x 2 and fill its height, not a strip in a void.
    func testTheGridFillsTheBox() {
        let six = CallStageLayout.gridDims(count: 6, width: 1424, height: 720)
        XCTAssertEqual([six.cols, six.rows], [3, 2])
        XCTAssertGreaterThan(CGFloat(six.rows) * six.tileH + 8, 700, "the height is used")
        // Four on a phone: 2 x 2 portrait cells using the whole height.
        let four = CallStageLayout.gridDims(count: 4, width: 386, height: 640)
        XCTAssertEqual([four.cols, four.rows], [2, 2])
        XCTAssertGreaterThan(2 * four.tileH + 8, 600)
        XCTAssertGreaterThan(four.tileH, four.tileW, "portrait cells in a portrait box")
        // Two side by side in a landscape box.
        let two = CallStageLayout.gridDims(count: 2, width: 820, height: 360)
        XCTAssertEqual([two.cols, two.rows], [2, 1])
    }

    func testEmptyBoxHasNoGrid() {
        XCTAssertEqual(CallStageLayout.gridDims(count: 0, width: 100, height: 100).cols, 0)
        XCTAssertEqual(CallStageLayout.gridDims(count: 3, width: 0, height: 100).cols, 0)
    }

    /// e798 B3: the stage tile takes the box's largest clamped shape (cropped to fill,
    /// never letterboxed), centred.
    func testTheStageTileFillsItsBoxWithinTheAspectRange() {
        let fits = CallStageLayout.stageFrame(width: 870, height: 652)
        XCTAssertEqual(fits.size, CGSize(width: 870, height: 652), "a 4:3..16:9 box is filled whole")
        let wide = CallStageLayout.stageFrame(width: 1200, height: 400)
        XCTAssertEqual(wide.height, 400)
        XCTAssertEqual(wide.width, (400 * 16 / 9).rounded(.down))
        XCTAssertEqual(wide.midX, 600, accuracy: 1, "centred")
    }

    /// S6: alone, the stage shows the waiting card with this device's own tile.
    func testAloneShowsTheWaitingCard() {
        let l = CallStageLayout.choose(participants: people(1), shareOrder: [], pinned: nil, preference: .auto, stageSpeaker: nil)
        XCTAssertNil(l.stage)
        XCTAssertTrue(l.alone)
        XCTAssertEqual(l.grid.map(\.identity), ["me:phone"])
        XCTAssertNil(l.selfView)
        XCTAssertFalse(CallStageLayout.choose(participants: people(2), shareOrder: [], pinned: nil, preference: .auto,
                                              stageSpeaker: nil).alone)
    }

    /// e798 B2: at 1:1 the self-view floats inside the other person's tile; from three
    /// people on this device is an ordinary grid tile, last (4 = 2 x 2).
    func testTheSelfViewIsInsideTheRemoteAtOneToOneAndATileFromThree() {
        let two = CallStageLayout.choose(participants: people(2), shareOrder: [], pinned: nil, preference: .auto, stageSpeaker: nil)
        XCTAssertEqual(two.grid.map(\.identity), ["u1:device"])
        XCTAssertEqual(two.selfView?.identity, "me:phone")
        for tile in [CGRect(x: 0, y: 0, width: 386, height: 640), CGRect(x: 100, y: 20, width: 1200, height: 675),
                     CGRect(x: 0, y: 0, width: 150, height: 120)] {
            let pip = CallStageLayout.selfViewFrame(in: tile)
            XCTAssertTrue(tile.contains(pip), "\(pip) fully inside \(tile)")
            XCTAssertEqual(tile.maxX - pip.maxX, 16, accuracy: 0.5, "16 pt from the right edge")
            XCTAssertEqual(tile.maxY - pip.maxY, 16, accuracy: 0.5, "16 pt from the bottom edge")
        }
        let four = CallStageLayout.choose(participants: people(4), shareOrder: [], pinned: nil, preference: .auto, stageSpeaker: nil)
        XCTAssertNil(four.selfView)
        XCTAssertEqual(four.grid.count, 4)
        XCTAssertEqual(four.grid.last?.identity, "me:phone")
    }

    /// The grid holds 25 cells at most: past it, 24 people and a "+N".
    func testTheGridIsCappedAtTwentyFiveWithAPlusN() {
        let all = (0..<30).map { StubCalls.participant($0, local: $0 == 0) }
        let l = CallStageLayout.choose(participants: all, shareOrder: [], pinned: nil, preference: .tiled, stageSpeaker: nil)
        XCTAssertEqual(l.grid.count, 24)
        XCTAssertEqual(l.gridOverflow, 6)
        XCTAssertEqual(l.grid.count + 1, CallStageLayout.gridCap)
        let exact = CallStageLayout.choose(participants: Array(all.prefix(25)), shareOrder: [], pinned: nil,
                                           preference: .tiled, stageSpeaker: nil)
        XCTAssertEqual(exact.grid.count, 25)
        XCTAssertEqual(exact.gridOverflow, 0)
    }

    /// S1: the filmstrip shows whole tiles only; past its room the last slot is "+N".
    func testTheFilmstripShowsWholeTilesAndAPlusN() {
        XCTAssertEqual(CallStageLayout.filmCapacity(length: 386, tile: 144), 2)
        XCTAssertEqual(CallStageLayout.filmCapacity(length: 600, tile: 112), 5)
        XCTAssertEqual(CallStageLayout.filmCapacity(length: 50, tile: 144), 1)
        let items = (1...8).map { StageItem(identity: "u\($0)", screen: false) }
        let (shown, overflow) = CallStageLayout.filmItems(items, capacity: 5)
        XCTAssertEqual(shown.count, 4)
        XCTAssertEqual(overflow, 4)
        XCTAssertEqual(CallStageLayout.filmItems(Array(items.prefix(5)), capacity: 5).overflow, 0)
    }

    func testAutoPutsTheSpeakerOnStageFromFivePeople() {
        let l = CallStageLayout.choose(participants: people(5), shareOrder: [], pinned: nil, preference: .auto, stageSpeaker: "u3:device")
        XCTAssertEqual(l.stage?.identity, "u3:device")
        XCTAssertEqual(l.reason, .speaker)
        XCTAssertFalse(l.filmstrip.contains { $0.key == l.stage?.key })
        XCTAssertEqual(l.filmstrip.count, 4)
    }

    func testTiledNeverStagesASpeakerAndSpotlightHasNoFilmstrip() {
        let tiled = CallStageLayout.choose(participants: people(9), shareOrder: [], pinned: nil, preference: .tiled, stageSpeaker: "u1:device")
        XCTAssertNil(tiled.stage)
        let spot = CallStageLayout.choose(participants: people(2), shareOrder: [], pinned: nil, preference: .spotlight, stageSpeaker: nil)
        XCTAssertEqual(spot.stage?.identity, "u1:device")
        XCTAssertTrue(spot.filmstrip.isEmpty)
    }

    func testAShareTakesTheStageWithEveryoneInTheFilmstrip() {
        let p = people(3, sharing: [2])
        let l = CallStageLayout.choose(participants: p, shareOrder: ["u2:device"], pinned: nil, preference: .spotlight, stageSpeaker: nil)
        XCTAssertEqual(l.stage, StageItem(identity: "u2:device", screen: true))
        XCTAssertEqual(l.reason, .share)
        XCTAssertEqual(l.filmstrip.count, 3, "share in spotlight still lists everyone")
        XCTAssertEqual(l.filmstrip.last?.identity, "me:phone", "this device last in the strip")
    }

    func testAPinWinsOverAShareAndAGonePinIsDropped() {
        let p = people(3, sharing: [2])
        let pinned = CallStageLayout.choose(participants: p, shareOrder: ["u2:device"], pinned: "u1:device:person",
                                            preference: .auto, stageSpeaker: nil)
        XCTAssertEqual(pinned.reason, .pinned)
        XCTAssertEqual(pinned.stage?.identity, "u1:device")
        let gone = CallStageLayout.choose(participants: p, shareOrder: ["u2:device"], pinned: "u9:device:person",
                                          preference: .auto, stageSpeaker: nil)
        XCTAssertEqual(gone.reason, .share)
    }

    func testShareOrderAndANewShareClearsThePin() {
        let next = CallStageLayout.nextShareOrder(["a", "b"], sharingNow: ["b", "c"])
        XCTAssertEqual(next, ["b", "c"])
        XCTAssertNil(CallStageLayout.nextPinOnShares("x:person", prevOrder: ["a", "b"], nextOrder: next))
        XCTAssertEqual(CallStageLayout.nextPinOnShares("x:person", prevOrder: ["b"], nextOrder: ["b"]), "x:person")
    }

    func testSpeakingIsDebouncedBothWays() {
        var s = CallStageLayout.stepSpeaking([:], raw: ["a": false], now: 0)
        s = CallStageLayout.stepSpeaking(s, raw: ["a": true], now: 1.0)
        XCTAssertFalse(s["a"]!.shown, "a blip does not light the outline")
        s = CallStageLayout.stepSpeaking(s, raw: ["a": true], now: 1.35)
        XCTAssertTrue(s["a"]!.shown)
        s = CallStageLayout.stepSpeaking(s, raw: ["a": false], now: 1.5)
        XCTAssertTrue(s["a"]!.shown, "the outline stays between words")
        s = CallStageLayout.stepSpeaking(s, raw: ["a": false], now: 2.4)
        XCTAssertFalse(s["a"]!.shown)
    }

    func testTheFirstReadingIsTakenAsItIs() {
        let s = CallStageLayout.stepSpeaking([:], raw: ["a": true], now: 5)
        XCTAssertTrue(s["a"]!.shown)
    }

    func testTheStageSwitchesSpeakerOnlyAfterSustainedSpeech() {
        var s = CallStageLayout.stepSpeaking([:], raw: ["a": true, "b": false], now: 0)
        var speaker = CallStageLayout.stepStageSpeaker(nil, speaking: s, candidates: ["a"], now: 0)
        XCTAssertEqual(speaker, "a")
        s = CallStageLayout.stepSpeaking(s, raw: ["a": true, "b": true], now: 1)
        speaker = CallStageLayout.stepStageSpeaker(speaker, speaking: s, candidates: ["a", "b"], now: 1.5)
        XCTAssertEqual(speaker, "a", "talking over keeps the stage")
        speaker = CallStageLayout.stepStageSpeaker(speaker, speaking: s, candidates: ["a", "b"], now: 2.6)
        XCTAssertEqual(speaker, "b")
        s = CallStageLayout.stepSpeaking(s, raw: ["a": true], now: 3)
        XCTAssertEqual(CallStageLayout.stepStageSpeaker("b", speaking: s, candidates: ["a"], now: 3), "a", "a speaker who left is dropped")
    }
}
