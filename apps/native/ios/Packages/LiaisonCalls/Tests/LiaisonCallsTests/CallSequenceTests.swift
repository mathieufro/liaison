// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import XCTest
@testable import LiaisonCalls
import LiaisonCallsCore

/// A call's close (its last chunk, then /leave) goes to ITS server and finishes before the
/// next call's first request, whichever server the next call is on.
@MainActor final class CallSequenceTests: XCTestCase {
    private var log: [String] = []

    /// One server's calls API: every request is logged with the server's name.
    private struct Server {
        let name: String
        let latencyMs: Int
        let record: @MainActor (String) -> Void

        func hit(_ what: String) async {
            try? await Task.sleep(for: .milliseconds(latencyMs))
            await record("\(name):\(what)")
        }
    }

    private func server(_ name: String, latencyMs: Int) -> Server {
        Server(name: name, latencyMs: latencyMs, record: { [weak self] in self?.log.append($0) })
    }

    func testAnsweringACallOnAnotherServerClosesTheOldOneThereFirst() async {
        let a = server("a", latencyMs: 300)
        let b = server("b", latencyMs: 5)
        let seq = CallSequence()
        var closed = false
        // In a call on A; a ring from B is answered: the engine closes A, then joins B.
        seq.close({
            await a.hit("chunk call-a seq=3 final=true")
            await a.hit("leave call-a final=3")
        }, done: { closed = true })
        XCTAssertTrue(seq.isClosing)
        await seq.next { await b.hit("join call-b") }
        XCTAssertEqual(log, ["a:chunk call-a seq=3 final=true", "a:leave call-a final=3", "b:join call-b"])
        XCTAssertTrue(closed)
        XCTAssertFalse(seq.isClosing)
    }

    func testClosesRunInOrderAndAWaiterWaitsForAllOfThem() async {
        let a = server("a", latencyMs: 200)
        let b = server("b", latencyMs: 5)
        let seq = CallSequence()
        seq.close({ await a.hit("leave call-1 final=-1") })
        seq.close({ await b.hit("leave call-2 final=0") })
        await seq.awaitClosed()
        log.append("signed out")
        XCTAssertEqual(log, ["a:leave call-1 final=-1", "b:leave call-2 final=0", "signed out"])
        XCTAssertFalse(seq.isClosing)
    }

    func testAStartWithNoCloseBeforeGoesAtOnce() async throws {
        let b = server("b", latencyMs: 5)
        let seq = CallSequence()
        XCTAssertFalse(seq.isClosing)
        let value = try await seq.next { () async throws -> Int in
            await b.hit("start")
            return 7
        }
        XCTAssertEqual(value, 7)
        XCTAssertEqual(log, ["b:start"])
    }

    func testAFailedNextRequestStillLeavesTheSequenceUsable() async {
        let seq = CallSequence()
        struct Refused: Error {}
        do {
            try await seq.next { () async throws -> Void in throw Refused() }
            XCTFail("the error goes to the caller")
        } catch {}
        seq.close({ self.log.append("leave") })
        await seq.awaitClosed()
        XCTAssertEqual(log, ["leave"])
    }
}

/// The leave waits for the last chunk (bounded), so /leave never overtakes it.
@MainActor final class ChunkUploadQueueSettleTests: XCTestCase {
    func testSettleWithATimeoutReturnsWhetherTheQueueIsIdle() async {
        let q = ChunkUploadQueue(sequencer: ChunkSequencer(offsetMs: { 0 }), retryDelays: [],
                                 upload: { _ in try? await Task.sleep(for: .seconds(5)); return .sent })
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("settle-\(UUID().uuidString)")
        FileManager.default.createFile(atPath: file.path, contents: Data([1]))
        q.add(file: file, startMs: 0, durationMs: 100)
        let idle = await q.settle(timeout: 0.1)
        XCTAssertFalse(idle, "a stuck upload does not hold the next call for ever")
        let empty = ChunkUploadQueue(sequencer: ChunkSequencer(offsetMs: { 0 }), upload: { _ in .sent })
        let emptyIdle = await empty.settle(timeout: 0.1)
        XCTAssertTrue(emptyIdle)
        try? FileManager.default.removeItem(at: file)
    }
}
