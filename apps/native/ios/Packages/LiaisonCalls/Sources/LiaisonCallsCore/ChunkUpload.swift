// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// One chunk ready to go up: what `POST /api/calls/:id/chunks` needs
/// (apps/api calls/chunk-routes.ts).
public struct PendingChunk: Equatable, Sendable {
    public let file: URL
    /// From 0, per identity (this user on this device), no gaps.
    public let seq: Int
    /// Capture start, SERVER clock ms.
    public let capturedAtServerMs: Int64
    public let durationMs: Int
    public var final: Bool

    public init(file: URL, seq: Int, capturedAtServerMs: Int64, durationMs: Int, final: Bool) {
        self.file = file
        self.seq = seq
        self.capturedAtServerMs = capturedAtServerMs
        self.durationMs = durationMs
        self.final = final
    }
}

/// SEQS AND THE FINAL FLAG (S27, D17). Every chunk the writer hands over takes
/// the next seq; the last one before leaving goes with `x-call-final: 1`, and
/// `/leave` carries `finalSeq`, the last seq given out (-1 when none), so the
/// server knows when this device's transcript is complete.
///
/// `stop()` is called before the writer's last chunk arrives: that chunk is
/// then the final one. When the writer had nothing open, the chunk still
/// waiting in the queue takes the flag; one already on its way goes without
/// it (finalSeq covers it).
public final class ChunkSequencer {
    public private(set) var nextSeq = 0
    public private(set) var stopping = false
    private var queue: [PendingChunk] = []
    private let offsetMs: () -> Int64

    /// `offsetMs`: add to this phone's clock to read the server's (`ClockOffset`).
    public init(offsetMs: @escaping () -> Int64) {
        self.offsetMs = offsetMs
    }

    /// The last seq given out, -1 when none.
    public var lastSeq: Int { nextSeq - 1 }

    /// A finished file from the writer, `startMs` on this phone's clock.
    @discardableResult
    public func add(file: URL, startMs: Int64, durationMs: Int, isLast: Bool = false) -> PendingChunk {
        let chunk = PendingChunk(file: file, seq: nextSeq, capturedAtServerMs: startMs + offsetMs(),
                                 durationMs: max(1, durationMs), final: isLast)
        nextSeq += 1
        queue.append(chunk)
        return chunk
    }

    /// Leaving: no more chunks after the writer's last. When the writer had
    /// nothing open (`writerHadOpenChunk` false), the newest queued chunk is
    /// marked final now.
    public func stop(writerHadOpenChunk: Bool) {
        stopping = true
        if !writerHadOpenChunk, !queue.isEmpty { queue[queue.count - 1].final = true }
    }

    /// The next chunk to send, in order.
    public func next() -> PendingChunk? { queue.isEmpty ? nil : queue.removeFirst() }

    public var pending: Int { queue.count }

    /// Drop everything still queued (transcription off, removed from the call).
    public func drain() -> [PendingChunk] {
        let all = queue
        queue = []
        return all
    }
}

/// What to do with a chunk after the server answered.
public enum ChunkOutcome: Equatable, Sendable {
    case sent
    /// Network, rate limit, 5xx: try again (up to `ChunkUploads.retryDelays`).
    case retry
    /// Refused for its own sake (outside the window, malformed): dropped, recording goes on.
    case drop
    /// Recording stops for good: transcription off, another device of this
    /// person transcribes (D32), removed from the call.
    case stop(reason: String)
}

public enum ChunkUploads {
    /// One send and two retries, then the chunk is dropped (as the web recorder).
    public static let retryDelays: [TimeInterval] = [1, 4]

    /// The request for one chunk. The body is the file (`audio/mp4`).
    public static func request(server: String, callId: String, deviceId: String, chunk: PendingChunk,
                               bearer: String) -> URLRequest {
        var r = URLRequest(url: URL(string: "\(server)/api/calls/\(callId)/chunks")!)
        r.httpMethod = "POST"
        r.timeoutInterval = 60
        r.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
        r.setValue("audio/mp4", forHTTPHeaderField: "Content-Type")
        for (k, v) in headers(deviceId: deviceId, chunk: chunk) { r.setValue(v, forHTTPHeaderField: k) }
        return r
    }

    public static func headers(deviceId: String, chunk: PendingChunk) -> [String: String] {
        var h = [
            "x-call-device": deviceId,
            "x-call-seq": String(chunk.seq),
            "x-call-captured-at": String(chunk.capturedAtServerMs),
            "x-call-duration-ms": String(chunk.durationMs)
        ]
        if chunk.final { h["x-call-final"] = "1" }
        return h
    }

    /// The server's answer (`{error:{code}}` on refusal, chunks.ts).
    public static func outcome(status: Int, body: Data?) -> ChunkOutcome {
        if (200..<300).contains(status) { return .sent }
        let code = ApiErrorBody.code(body)
        switch (status, code) {
        case (409, "transcribing_on_other_device"): return .stop(reason: "other_device")
        case (409, "transcription_off"): return .stop(reason: "transcription_off")
        case (403, _), (404, _): return .stop(reason: "removed")
        case (0, _), (408, _), (429, _), (500...599, _): return .retry
        // 401 is retried once the bearer is refreshed (the client does that).
        case (401, _): return .retry
        default: return .drop
        }
    }
}

/// `{error:{message, code}}` (the API's error envelope).
public enum ApiErrorBody {
    public static func code(_ body: Data?) -> String? {
        guard let body, let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any] else { return nil }
        if let e = obj["error"] as? [String: Any], let c = e["code"] as? String { return c }
        return obj["code"] as? String
    }

    public static func message(_ body: Data?) -> String? {
        guard let body, let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any] else { return nil }
        if let e = obj["error"] as? [String: Any], let m = e["message"] as? String { return m }
        return obj["message"] as? String
    }
}
