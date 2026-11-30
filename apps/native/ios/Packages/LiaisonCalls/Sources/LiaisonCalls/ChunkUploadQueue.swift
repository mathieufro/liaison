// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import LiaisonCallsCore

/// THE TRANSCRIPT CHUNKS' WAY UP, one call: seqs from the `ChunkSequencer`, one
/// upload at a time in order, retries after `retryDelays`, the final flag on leave,
/// and the two ways recording stops before the call ends:
/// - `abort(reason:)`: the host's stop (transcription switched off, another device
///   of this person records). At once: the queue is dropped, the piece the writer
///   was collecting is dropped when it arrives (never uploaded), and a retry in
///   flight re-checks before its next attempt and stops.
/// - the server's STOP answer to a chunk (`ChunkOutcome.stop`): the same, then `onStop`.
///
/// Leaving (`beginLeaving`, then `writerStopped`) is the normal end: the writer's
/// last chunk goes up with `x-call-final: 1`.
@MainActor
final class ChunkUploadQueue {
    typealias Upload = @Sendable (PendingChunk) async -> ChunkOutcome
    typealias Sleep = @Sendable (TimeInterval) async -> Void

    let sequencer: ChunkSequencer
    private let retryDelays: [TimeInterval]
    private let upload: Upload
    private let sleep: Sleep
    /// The server stopped recording (`ChunkOutcome.stop`), with its reason.
    var onStop: (@MainActor (String) -> Void)?
    /// Log lines (`CallsLog` in the engine).
    var log: (@MainActor (String, [String: any Sendable]) -> Void)?

    /// Why recording stopped (an abort's reason or the server's), nil while it runs.
    private(set) var stopReason: String?
    private var leaving = false
    private var writerDone = false
    private var pumpTask: Task<Void, Never>?

    init(sequencer: ChunkSequencer, retryDelays: [TimeInterval] = ChunkUploads.retryDelays,
         upload: @escaping Upload,
         sleep: @escaping Sleep = { try? await Task.sleep(for: .seconds($0)) }) {
        self.sequencer = sequencer
        self.retryDelays = retryDelays
        self.upload = upload
        self.sleep = sleep
    }

    /// The last seq given out, -1 when none (`leave {finalSeq}`).
    var lastSeq: Int { sequencer.lastSeq }
    /// Nothing queued and nothing on its way.
    var isIdle: Bool { pumpTask == nil && sequencer.pending == 0 }

    /// A finished file from the writer (`startMs` on this phone's clock). Nil, and the
    /// file removed, once recording stopped.
    @discardableResult
    func add(file: URL, startMs: Int64, durationMs: Int) -> PendingChunk? {
        guard stopReason == nil else {
            try? FileManager.default.removeItem(at: file)
            log?("chunk_dropped_stopped", ["reason": stopReason ?? ""])
            return nil
        }
        let chunk = sequencer.add(file: file, startMs: startMs, durationMs: durationMs)
        pump()
        return chunk
    }

    /// Leaving: chunks wait for the writer's last one, which takes the final flag.
    func beginLeaving() { leaving = true }

    /// The writer handed over its last chunk.
    func writerStopped(hadOpenChunk: Bool) {
        writerDone = true
        sequencer.stop(writerHadOpenChunk: hadOpenChunk)
        pump()
    }

    /// Stops at once, sending nothing more (see the type's comment).
    func abort(reason: TranscriptionStopReason) {
        guard stopReason == nil else { return }
        stop(reason: reason.rawValue)
    }

    /// Waits until the queue is idle (tests, and the leave's background task).
    func settle() async {
        while let task = pumpTask { await task.value }
    }

    /// `settle()` for at most `timeout` seconds: true when the queue is idle (the leave
    /// waits for the last chunk this long, then goes anyway; finalSeq covers the rest).
    func settle(timeout: TimeInterval) async -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while !isIdle, Date() < deadline {
            try? await Task.sleep(for: .milliseconds(50))
        }
        return isIdle
    }

    private func stop(reason: String) {
        stopReason = reason
        for dropped in sequencer.drain() { try? FileManager.default.removeItem(at: dropped.file) }
    }

    private func pump() {
        guard pumpTask == nil, canSend, sequencer.pending > 0 else { return }
        pumpTask = Task { [weak self] in
            await self?.drain()
        }
    }

    private var canSend: Bool { stopReason == nil && (!leaving || writerDone) }

    private func drain() async {
        while canSend, let chunk = sequencer.next() {
            await send(chunk)
        }
        pumpTask = nil
    }

    private func send(_ chunk: PendingChunk) async {
        var outcome = ChunkOutcome.retry
        for attempt in 0...retryDelays.count {
            // Aborted (transcription off, another device): nothing more goes up.
            guard stopReason == nil else { break }
            outcome = await upload(chunk)
            log?("chunk_uploaded", ["seq": chunk.seq, "outcome": "\(outcome)", "final": chunk.final, "attempt": attempt])
            guard outcome == .retry, attempt < retryDelays.count else { break }
            await sleep(retryDelays[attempt])
        }
        try? FileManager.default.removeItem(at: chunk.file)
        if case let .stop(reason) = outcome, stopReason == nil {
            stop(reason: reason)
            onStop?(reason)
        }
    }
}
