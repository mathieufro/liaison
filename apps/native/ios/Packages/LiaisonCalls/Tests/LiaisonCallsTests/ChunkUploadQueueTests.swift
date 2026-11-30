// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import XCTest
@testable import LiaisonCalls
import LiaisonCallsCore

/// A fake server for the chunk queue: records every upload, answers from a script.
@MainActor final class FakeUploader {
    var answers: [ChunkOutcome] = []
    private(set) var sent: [PendingChunk] = []
    /// Runs inside the retry wait (the moment a retry is "in flight").
    var duringRetryWait: (@MainActor () -> Void)?

    func upload(_ chunk: PendingChunk) -> ChunkOutcome {
        sent.append(chunk)
        return answers.isEmpty ? .sent : answers.removeFirst()
    }
}

@MainActor final class ChunkUploadQueueTests: XCTestCase {
    private var dir: URL!

    override func setUp() async throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("chunk-queue-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: dir)
    }

    private func file(_ name: String) -> URL {
        let url = dir.appendingPathComponent(name)
        FileManager.default.createFile(atPath: url.path, contents: Data([1, 2, 3]))
        return url
    }

    private func queue(_ fake: FakeUploader, stops: Box<[String]>) -> ChunkUploadQueue {
        let q = ChunkUploadQueue(sequencer: ChunkSequencer(offsetMs: { 0 }), retryDelays: [0.01, 0.01],
                                 upload: { chunk in await fake.upload(chunk) },
                                 sleep: { _ in await MainActor.run { fake.duringRetryWait?() } })
        q.onStop = { stops.value.append($0) }
        return q
    }

    func testChunksGoUpInOrder() async {
        let fake = FakeUploader()
        let stops = Box<[String]>([])
        let q = queue(fake, stops: stops)
        q.add(file: file("a"), startMs: 0, durationMs: 1000)
        q.add(file: file("b"), startMs: 1000, durationMs: 1000)
        await q.settle()
        XCTAssertEqual(fake.sent.map(\.seq), [0, 1])
        XCTAssertTrue(q.isIdle)
        XCTAssertNil(q.stopReason)
        XCTAssertFalse(FileManager.default.fileExists(atPath: dir.appendingPathComponent("a").path), "sent files are removed")
    }

    func testTheLastChunkOnLeaveStillGoesUpAsFinal() async {
        let fake = FakeUploader()
        let stops = Box<[String]>([])
        let q = queue(fake, stops: stops)
        q.beginLeaving()
        // The writer's last pieces arrive while leaving: they wait for the final flag.
        q.add(file: file("a"), startMs: 0, durationMs: 1000)
        q.add(file: file("b"), startMs: 1000, durationMs: 400)
        await q.settle()
        XCTAssertEqual(fake.sent.count, 0, "held until the writer stopped")
        q.writerStopped(hadOpenChunk: false)
        await q.settle()
        XCTAssertEqual(fake.sent.map(\.seq), [0, 1])
        XCTAssertEqual(fake.sent.map(\.final), [false, true])
        XCTAssertEqual(q.lastSeq, 1)
        XCTAssertTrue(q.isIdle)
    }

    func testAbortDropsTheQueueAndThePieceBeingCollected() async {
        let fake = FakeUploader()
        let stops = Box<[String]>([])
        let q = queue(fake, stops: stops)
        q.beginLeaving() // hold the queue so chunks wait
        q.add(file: file("a"), startMs: 0, durationMs: 1000)
        q.abort(reason: .otherDevice)
        XCTAssertEqual(q.stopReason, "other_device", "the abort records its own reason")
        // The writer then hands over the piece it was collecting: dropped, never uploaded.
        let late = file("late")
        XCTAssertNil(q.add(file: late, startMs: 1000, durationMs: 300))
        q.writerStopped(hadOpenChunk: false)
        await q.settle()
        XCTAssertEqual(fake.sent.count, 0)
        XCTAssertFalse(FileManager.default.fileExists(atPath: late.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: dir.appendingPathComponent("a").path))
        XCTAssertEqual(stops.value, [], "an abort is the host's, not the server's: no stop callback")
    }

    func testARetryInFlightRechecksAndStops() async {
        let fake = FakeUploader()
        fake.answers = [.retry, .retry, .retry]
        let stops = Box<[String]>([])
        let q = queue(fake, stops: stops)
        fake.duringRetryWait = { q.abort(reason: .transcriptionOff) }
        q.add(file: file("a"), startMs: 0, durationMs: 1000)
        q.add(file: file("b"), startMs: 1000, durationMs: 1000)
        await q.settle()
        XCTAssertEqual(fake.sent.count, 1, "no retry and no next chunk once aborted")
        XCTAssertEqual(q.stopReason, "transcription_off")
        XCTAssertTrue(q.isIdle)
        XCTAssertFalse(FileManager.default.fileExists(atPath: dir.appendingPathComponent("b").path))
    }

    func testTheServersStopEndsRecordingWithItsReason() async {
        let fake = FakeUploader()
        fake.answers = [.stop(reason: "other_device")]
        let stops = Box<[String]>([])
        let q = queue(fake, stops: stops)
        q.add(file: file("a"), startMs: 0, durationMs: 1000)
        q.add(file: file("b"), startMs: 1000, durationMs: 1000)
        await q.settle()
        XCTAssertEqual(fake.sent.count, 1)
        XCTAssertEqual(q.stopReason, "other_device")
        XCTAssertEqual(stops.value, ["other_device"])
        XCTAssertNil(q.add(file: file("c"), startMs: 2000, durationMs: 1000))
    }
}

@MainActor final class Box<T> {
    var value: T
    init(_ value: T) { self.value = value }
}
