// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// Dictation and the magic wand: records only after the tap, no audio left behind, a lost
/// microphone never crashes, the wand never overwrites what the user typed meanwhile.
@MainActor
final class AssistTests: XCTestCase {
    private var workspace: FakeWorkspaceClient!
    private var dir: URL!
    private var capture: FakeAudioCapture!

    override func setUp() async throws {
        workspace = FakeWorkspaceClient()
        capture = FakeAudioCapture()
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("dictation-test-\(UUID().uuidString)")
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: dir)
    }

    private func controller(permission: FakeMicPermission = FakeMicPermission()) -> DictationController {
        let made = DictationController(workspace: workspace, permission: permission, workDir: dir) { [capture] in capture! }
        made.tick = .milliseconds(10)
        made.segmentDuration = .milliseconds(60)
        made.maxDuration = .seconds(10)
        return made
    }

    func testNothingRecordsBeforeTheTapAndPermissionIsAskedAtTheMic() async {
        let permission = FakeMicPermission(granted: nil)
        let d = controller(permission: permission)
        XCTAssertEqual(capture.starts, 0)
        XCTAssertEqual(permission.asked, 0)
        await d.tapMic { _ in }
        XCTAssertEqual(permission.asked, 1)
        XCTAssertEqual(capture.starts, 1)
        d.discard()
    }

    func testADeniedMicrophoneSaysWhereToTurnItOn() async {
        let permission = FakeMicPermission(granted: nil)
        permission.answer = false
        let d = controller(permission: permission)
        await d.tapMic { _ in }
        XCTAssertEqual(d.state, .failed(.permission))
        XCTAssertEqual(capture.starts, 0)
        XCTAssertTrue(DictationError.permission.message.contains("Settings > Liaison > Microphone"))
    }

    func testALongTakeIsTranscribedInSegmentsCleanedOnceAndNoAudioIsLeft() async {
        workspace.transcribeAnswers = [.success(TranscribedText(raw: "first", cleaned: "First.")), .success(TranscribedText(raw: "second", cleaned: "Second."))]
        var inserted: [String] = []
        let d = controller()
        await d.tapMic { inserted.append($0) }
        _ = await eventually { self.capture.starts >= 2 }
        // A few ticks into the second segment, so it holds speech too.
        try? await Task.sleep(for: .milliseconds(40))
        d.stop()
        let done = await eventually { d.state == .idle }
        XCTAssertTrue(done)
        XCTAssertEqual(workspace.uploads.count, 2)
        XCTAssertEqual(workspace.calls.filter { $0.hasPrefix("transcribe") }, ["transcribe:false", "transcribe:false"])
        XCTAssertEqual(workspace.cleaned, ["first second"])
        XCTAssertEqual(inserted, ["first second (cleaned)"])
        XCTAssertTrue(d.leftoverFiles.isEmpty, "every segment deleted after upload")
    }

    func testASilentTakeUploadsNothing() async {
        capture.levelValue = 0
        let d = controller()
        await d.tapMic { _ in XCTFail("nothing to insert") }
        try? await Task.sleep(for: .milliseconds(30))
        d.stop()
        let done = await eventually { d.state == .failed(.noSpeech) }
        XCTAssertTrue(done)
        XCTAssertTrue(workspace.uploads.isEmpty)
        XCTAssertTrue(d.leftoverFiles.isEmpty)
    }

    func testLosingTheMicMidTakeInsertsWhatWasRecordedAndNeverCrashes() async {
        capture.failStartAfter = 1
        var inserted: [String] = []
        let d = controller()
        await d.tapMic { inserted.append($0) }
        let done = await eventually(3) { d.state == .failed(.micLost) }
        XCTAssertTrue(done)
        XCTAssertEqual(inserted, ["Clean."])
        XCTAssertTrue(capture.cancelled, "the microphone is released")
        XCTAssertTrue(d.leftoverFiles.isEmpty)
    }

    func testLosingTheMicBeforeAnySegmentSaysNoMicrophone() async {
        capture.failLevel = true
        let d = controller()
        await d.tapMic { _ in XCTFail("nothing to insert") }
        let done = await eventually { d.state == .failed(.noDevice) }
        XCTAssertTrue(done)
        XCTAssertTrue(d.leftoverFiles.isEmpty)
    }

    func testDiscardWhileTranscribingInsertsNothingAndStopsUploading() async {
        workspace.gated = ["transcribe"]
        var inserted: [String] = []
        let d = controller()
        await d.tapMic { inserted.append($0) }
        _ = await eventually { self.capture.starts >= 2 }
        d.stop()
        _ = await eventually { !self.workspace.uploads.isEmpty }
        d.discard()
        workspace.open("transcribe")
        try? await Task.sleep(for: .milliseconds(80))
        XCTAssertEqual(workspace.uploads.count, 1, "no further segment is uploaded")
        XCTAssertTrue(inserted.isEmpty)
        XCTAssertEqual(d.state, .idle)
        XCTAssertTrue(d.leftoverFiles.isEmpty)
    }

    func testTheTakeStopsItselfAtTheCap() async {
        let d = controller()
        d.maxDuration = .milliseconds(50)
        d.segmentDuration = .seconds(10)
        await d.tapMic { _ in }
        let capped = await eventually { d.capped }
        XCTAssertTrue(capped)
        _ = await eventually { d.state == .idle }
    }

    func testServerRefusalsAreSaidWithoutLinks() {
        let error = WorkspaceError(.rejected(status: 402, code: "CREDITS"), message: "No credits left. Top up at https://example.test/billing")
        XCTAssertEqual(DictationError.of(error), .server("No credits left. Top up at"))
        XCTAssertEqual(DictationError.of(WorkspaceError(.offline)), .network)
        XCTAssertEqual(DictationError.of(WorkspaceError(.rateLimited(retryAfterSeconds: 3))), .rateLimited)
    }

    func testTheTakeLandsAtTheHeldCaretOrTheCurrentOneOnceTheTextChanged() {
        XCTAssertEqual(DictationInsert.into(text: "Hello world", caret: 11, heldText: "Hello world", heldCaret: 5, inserting: "big").0, "Hello big world")
        let moved = DictationInsert.into(text: "Hi there world", caret: 8, heldText: "Hello world", heldCaret: 5, inserting: "big")
        XCTAssertEqual(moved.0, "Hi there big world")
        XCTAssertEqual(moved.1, 12)
    }

    // ---- the wand ----------------------------------------------------------------------

    func testTheWandReplacesExactlyItsRegion() {
        let fix = ProofreadFix(original: "teh cat. a dog", from: 0, to: 8, fixed: "The cat.")
        XCTAssertEqual(fix.apply(to: "teh cat. a dog")?.text, "The cat. a dog")
        XCTAssertEqual(fix.apply(to: "teh cat. a dog!!")?.text, "The cat. a dog!!", "typed after the region is kept")
        let before = ProofreadFix(original: "x teh cat", from: 2, to: 9, fixed: "the cat")
        XCTAssertEqual(before.apply(to: "Hi x teh cat")?.text, "Hi x the cat", "typed before: the region moved")
        XCTAssertNil(fix.apply(to: "teh cow. a dog"), "an edit inside the region refuses the fix")
        XCTAssertNil(fix.apply(to: "teh cats. a dog"), "an edit glued to the region is an edit of it")
    }

    func testTypingWhileTheWandRunsIsNeverLost() async {
        var text = "teh cat"
        workspace.proofreadAnswer = .success("the cat")
        workspace.gated = ["proofread"]
        let assist = ComposerAssist(workspace: workspace, dictation: controller(), getText: { text }, setText: { text = $0 })
        let running = Task { await assist.proofread() }
        _ = await eventually { !self.workspace.proofread.isEmpty }
        text = "teh cat and a dog"
        workspace.open("proofread")
        await running.value
        XCTAssertEqual(text, "the cat and a dog")
        XCTAssertFalse(assist.wandFailed)
    }

    func testAnEditInsideTheRegionKeepsTheUsersTextAndSaysSo() async {
        var text = "teh cat"
        workspace.proofreadAnswer = .success("the cat")
        workspace.gated = ["proofread"]
        let assist = ComposerAssist(workspace: workspace, dictation: controller(), getText: { text }, setText: { text = $0 })
        let running = Task { await assist.proofread() }
        _ = await eventually { !self.workspace.proofread.isEmpty }
        text = "tea cat"
        workspace.open("proofread")
        await running.value
        XCTAssertEqual(text, "tea cat")
        XCTAssertTrue(assist.wandFailed)
    }

    func testTheWandSendsOnlyTheSelection() async {
        var text = "Keep this. Fix teh rest"
        workspace.proofreadAnswer = .success("Fix the rest")
        let assist = ComposerAssist(workspace: workspace, dictation: controller(), getText: { text }, setText: { text = $0 })
        assist.selection = 11..<23
        await assist.proofread()
        XCTAssertEqual(workspace.proofread, ["Fix teh rest"])
        XCTAssertEqual(text, "Keep this. Fix the rest")
        XCTAssertEqual(assist.selection, 11..<23)
    }

    func testAFailedWandLeavesTheTextUnchanged() async {
        var text = "teh cat"
        workspace.proofreadAnswer = .failure(WorkspaceError(.server))
        let assist = ComposerAssist(workspace: workspace, dictation: controller(), getText: { text }, setText: { text = $0 })
        await assist.proofread()
        XCTAssertEqual(text, "teh cat")
        XCTAssertTrue(assist.wandFailed)
    }

    func testTheMicShowsOnlyWhenTheServerOffersDictation() async {
        workspace.capabilities = AssistCapabilities(dictation: false, autoClean: true)
        let assist = ComposerAssist(workspace: workspace, dictation: controller(), getText: { "" }, setText: { _ in })
        await assist.load()
        XCTAssertFalse(assist.dictationAvailable)
    }
}
