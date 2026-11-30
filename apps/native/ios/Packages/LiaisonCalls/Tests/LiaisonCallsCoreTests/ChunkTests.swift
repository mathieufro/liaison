// SPDX-License-Identifier: FSL-1.1-ALv2
import AVFoundation
import XCTest
@testable import LiaisonCallsCore

/// LiveKit's renderer hands Float32 48 kHz mono 10 ms buffers on a device
/// (renderer_first_buffer); this feeds the same shape.
func tone(frames: Int, sampleRate: Double = 48_000, amplitude: Float = 0.3, offset: Int = 0) -> AVAudioPCMBuffer {
    let f = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false)!
    let b = AVAudioPCMBuffer(pcmFormat: f, frameCapacity: AVAudioFrameCount(frames))!
    b.frameLength = AVAudioFrameCount(frames)
    let p = b.floatChannelData![0]
    for i in 0..<frames { p[i] = amplitude * sinf(Float(i + offset) * 2 * .pi * 440 / Float(sampleRate)) }
    return b
}

/// What a writer callback collected (its queue writes, the test reads after `stop`).
final class Collected<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var items: [T] = []
    func add(_ item: T) { lock.lock(); items.append(item); lock.unlock() }
    var all: [T] { lock.lock(); defer { lock.unlock() }; return items }
}

final class ChunkWriterTests: XCTestCase {
    var dir: URL!

    override func setUp() {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("liaison-calls-test-\(UUID().uuidString)")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    override func tearDown() { try? FileManager.default.removeItem(at: dir) }

    /// Feeds `seconds` of audio in 10 ms buffers, with an explicit wall clock.
    func feed(_ w: ChunkWriter, seconds: Double, startMs: Int64 = 1_000_000, amplitude: Float = 0.3) {
        let per = 480
        let n = Int(seconds * 100)
        for i in 0..<n {
            w.append(tone(frames: per, amplitude: amplitude, offset: i * per), wallMs: startMs + Int64((i + 1) * 10))
        }
        w.flush()
    }

    func collect(_ w: ChunkWriter, after run: () -> Void) -> [ChunkWriter.Chunk] {
        let chunks = Collected<ChunkWriter.Chunk>()
        w.onChunk = { c in chunks.add(c) }
        run()
        let done = expectation(description: "stopped")
        w.stop { done.fulfill() }
        wait(for: [done], timeout: 30)
        return chunks.all
    }

    func testThirtySecondAacM4AChunksWithOneSecondOverlap() throws {
        let w = ChunkWriter(prefix: "call", chunkSeconds: 30, overlapSeconds: 1, directory: dir)
        let chunks = collect(w) { feed(w, seconds: 65) }
        XCTAssertEqual(chunks.map(\.index), [1, 2, 3])
        XCTAssertEqual(chunks.map(\.writer), ["avassetwriter", "avassetwriter", "avassetwriter"])
        // 30 s (0-30), then 1 s of overlap + 29 s new (29-59), then 1 s of overlap + the 6 s left (58-65).
        XCTAssertEqual(chunks[0].durationMs, 30_000, accuracy: 20)
        XCTAssertEqual(chunks[1].durationMs, 30_000, accuracy: 30)
        XCTAssertEqual(chunks[2].durationMs, 7_000, accuracy: 60)
        // The second chunk starts one second before the first one ended.
        XCTAssertEqual(chunks[0].startMs, 1_000_000, accuracy: 15)
        XCTAssertEqual(chunks[1].startMs, chunks[0].startMs + 29_000, accuracy: 30)
        for c in chunks {
            let file = try AVAudioFile(forReading: c.url)
            XCTAssertEqual(file.fileFormat.sampleRate, 48_000)
            XCTAssertEqual(file.fileFormat.channelCount, 1)
            XCTAssertEqual(file.fileFormat.streamDescription.pointee.mFormatID, kAudioFormatMPEG4AAC)
            let seconds = Double(file.length) / file.fileFormat.sampleRate
            XCTAssertEqual(seconds * 1000, Double(c.durationMs), accuracy: 100, "file length matches the header")
            XCTAssertEqual(c.url.pathExtension, "m4a")
            XCTAssertGreaterThan(c.peak, 0.2)
        }
    }

    func testConvertsOtherRatesTo48kMono() throws {
        let w = ChunkWriter(prefix: "rate", chunkSeconds: 2, overlapSeconds: 0, directory: dir)
        let chunks = collect(w) {
            for i in 0..<300 { w.append(tone(frames: 160, sampleRate: 16_000, offset: i * 160), wallMs: Int64(i * 10)) }
            w.flush()
        }
        XCTAssertEqual(chunks.count, 2)
        XCTAssertEqual(try AVAudioFile(forReading: chunks[0].url).fileFormat.sampleRate, 48_000)
    }

    /// Each chunk's file finishes writing on its own, so a short last chunk can finish
    /// before a longer one before it. `stop` must still hand every chunk over, in order,
    /// before it reports done: a call's last minutes are uploaded from that hand-over.
    func testStopHandsOverEveryChunkInOrder() throws {
        for round in 0..<5 {
            let w = ChunkWriter(prefix: "order\(round)", chunkSeconds: 0.25, overlapSeconds: 0, directory: dir)
            let chunks = collect(w) {
                // 2.1 s at 16 kHz: eight full 0.25 s chunks and a short ninth one.
                for i in 0..<210 { w.append(tone(frames: 160, sampleRate: 16_000, offset: i * 160), wallMs: Int64(i * 10)) }
                w.flush()
            }
            XCTAssertEqual(chunks.map(\.index), Array(1...chunks.count), "round \(round): delivered in order")
            XCTAssertEqual(chunks.count, 9, "round \(round): every chunk handed over before stop's done")
        }
    }

    func testSilenceIsDroppedAndTakesNoFile() {
        let w = ChunkWriter(prefix: "mute", chunkSeconds: 2, overlapSeconds: 0, directory: dir)
        let events = Collected<String>()
        w.onEvent = { e, _ in events.add(e) }
        let chunks = collect(w) { feed(w, seconds: 3, amplitude: 0) }
        XCTAssertEqual(chunks.count, 0)
        XCTAssertTrue(events.all.contains("chunk_silent_dropped"))
    }

    func testStopHandsOverThePartialLastChunk() {
        let w = ChunkWriter(prefix: "end", chunkSeconds: 30, directory: dir)
        let chunks = collect(w) { feed(w, seconds: 4) }
        XCTAssertEqual(chunks.count, 1)
        XCTAssertEqual(chunks[0].durationMs, 4_000, accuracy: 20)
    }
}

final class ChunkSequencerTests: XCTestCase {
    let file = URL(fileURLWithPath: "/tmp/x.m4a")

    func testSeqsFromZeroOnTheServerClock() {
        let s = ChunkSequencer(offsetMs: { 2_500 })
        XCTAssertEqual(s.lastSeq, -1, "finalSeq is -1 before any chunk")
        let a = s.add(file: file, startMs: 10_000, durationMs: 30_000)
        let b = s.add(file: file, startMs: 39_000, durationMs: 30_000)
        XCTAssertEqual([a.seq, b.seq], [0, 1])
        XCTAssertEqual(a.capturedAtServerMs, 12_500)
        XCTAssertEqual(s.lastSeq, 1)
    }

    func testLeaveWithAnOpenChunk_theWritersLastIsFinal() {
        let s = ChunkSequencer(offsetMs: { 0 })
        _ = s.add(file: file, startMs: 0, durationMs: 30_000)
        s.stop(writerHadOpenChunk: true)
        let last = s.add(file: file, startMs: 29_000, durationMs: 4_000, isLast: true)
        XCTAssertEqual(s.next()?.final, false)
        XCTAssertEqual(s.next(), last)
        XCTAssertTrue(last.final)
        XCTAssertEqual(s.lastSeq, 1, "/leave says finalSeq 1")
    }

    func testLeaveWithNothingOpen_theQueuedOneTakesTheFlag() {
        let s = ChunkSequencer(offsetMs: { 0 })
        _ = s.add(file: file, startMs: 0, durationMs: 30_000)
        _ = s.add(file: file, startMs: 29_000, durationMs: 30_000)
        XCTAssertEqual(s.next()?.seq, 0) // on its way
        s.stop(writerHadOpenChunk: false)
        let queued = s.next()
        XCTAssertEqual(queued?.seq, 1)
        XCTAssertEqual(queued?.final, true)
        XCTAssertEqual(s.lastSeq, 1)
    }

    func testLeaveWithNoChunkAtAll() {
        let s = ChunkSequencer(offsetMs: { 0 })
        s.stop(writerHadOpenChunk: false)
        XCTAssertNil(s.next())
        XCTAssertEqual(s.lastSeq, -1)
    }

    func testTheUploadRequestCarriesTheChunkHeaders() {
        let chunk = PendingChunk(file: file, seq: 3, capturedAtServerMs: 1_796_000_000_123, durationMs: 30_000, final: true)
        let r = ChunkUploads.request(server: "https://acme.example.com", callId: "c1", deviceId: "ios-abc", chunk: chunk, bearer: "tok")
        XCTAssertEqual(r.url?.absoluteString, "https://acme.example.com/api/calls/c1/chunks")
        XCTAssertEqual(r.httpMethod, "POST")
        XCTAssertEqual(r.value(forHTTPHeaderField: "Content-Type"), "audio/mp4")
        XCTAssertEqual(r.value(forHTTPHeaderField: "Authorization"), "Bearer tok")
        XCTAssertEqual(r.value(forHTTPHeaderField: "x-call-device"), "ios-abc")
        XCTAssertEqual(r.value(forHTTPHeaderField: "x-call-seq"), "3")
        XCTAssertEqual(r.value(forHTTPHeaderField: "x-call-captured-at"), "1796000000123")
        XCTAssertEqual(r.value(forHTTPHeaderField: "x-call-duration-ms"), "30000")
        XCTAssertEqual(r.value(forHTTPHeaderField: "x-call-final"), "1")
        var notFinal = chunk
        notFinal.final = false
        XCTAssertNil(ChunkUploads.headers(deviceId: "d", chunk: notFinal)["x-call-final"])
    }

    func testOutcomes() {
        func body(_ code: String) -> Data { Data(#"{"error":{"message":"m","code":"\#(code)"}}"#.utf8) }
        XCTAssertEqual(ChunkUploads.outcome(status: 201, body: nil), .sent)
        XCTAssertEqual(ChunkUploads.outcome(status: 200, body: nil), .sent, "a repeat of a stored seq")
        XCTAssertEqual(ChunkUploads.outcome(status: 409, body: body("transcription_off")), .stop(reason: "transcription_off"))
        XCTAssertEqual(ChunkUploads.outcome(status: 409, body: body("transcribing_on_other_device")), .stop(reason: "other_device"))
        XCTAssertEqual(ChunkUploads.outcome(status: 409, body: body("outside_window")), .drop)
        XCTAssertEqual(ChunkUploads.outcome(status: 403, body: body("removed_from_call")), .stop(reason: "removed"))
        XCTAssertEqual(ChunkUploads.outcome(status: 503, body: nil), .retry)
        XCTAssertEqual(ChunkUploads.outcome(status: 0, body: nil), .retry)
        XCTAssertEqual(ChunkUploads.outcome(status: 400, body: body("bad_chunk_headers")), .drop)
    }
}

final class CallsApiTests: XCTestCase {
    let server = "https://acme.example.com"

    func json(_ r: URLRequest) -> [String: Any] {
        (try? JSONSerialization.jsonObject(with: r.httpBody ?? Data()) as? [String: Any]) ?? [:]
    }

    func testDecodesAJoinGrant() throws {
        let body = Data("""
        {"data":{"call":{"id":"c1","threadId":"t1","status":"active","startedBy":"u","startedAt":"2026-11-29T20:00:00.000Z",
        "endedAt":null,"transcription":true,"transcriptionOffAt":null},"token":"lk","url":"wss://rtc.example.com",
        "identity":"u:ios-1","serverNowMs":1796000000000,"leaveToken":"lt"}}
        """.utf8)
        let g = try CallsApi.decode(CallsApi.JoinGrant.self, from: body)
        XCTAssertEqual(g.call.id, "c1")
        XCTAssertTrue(g.call.transcription)
        XCTAssertEqual(g.url, "wss://rtc.example.com")
        XCTAssertEqual(g.serverNowMs, 1_796_000_000_000)
    }

    func testLeaveCarriesFinalSeq() {
        let r = CallsApi.leave(server, callId: "c1", deviceId: "ios-1", finalSeq: 4, bearer: "b")
        XCTAssertEqual(r.url?.path, "/api/calls/c1/leave")
        XCTAssertEqual(json(r)["finalSeq"] as? Int, 4)
        XCTAssertEqual(json(r)["deviceId"] as? String, "ios-1")
        XCTAssertEqual(json(CallsApi.leave(server, callId: "c", deviceId: "d", finalSeq: -7, bearer: "b"))["finalSeq"] as? Int, -1)
    }

    func testJoinStartAndRing() {
        XCTAssertEqual(json(CallsApi.join(server, callId: "c1", deviceId: "ios-1", bearer: "b"))["deviceId"] as? String, "ios-1")
        let s = CallsApi.start(server, threadId: "t1", deviceId: "ios-1", ring: ["u2"], bearer: "b")
        XCTAssertEqual(s.url?.path, "/api/threads/t1/calls")
        XCTAssertEqual(json(s)["ring"] as? [String], ["u2"])
        XCTAssertNil(json(CallsApi.start(server, threadId: "t1", deviceId: "d", ring: [], bearer: "b"))["ring"])
        let g = CallsApi.ring(server, callId: "c1", bearer: "b")
        XCTAssertEqual(g.httpMethod, "GET")
        XCTAssertNil(g.httpBody)
    }

    func testVoipRegistrationIsPairedWithTheAlertRow() {
        let alertRow = UUID(uuidString: "8c0d2b8a-5e8f-4f3b-a2a1-1f6e9d7c5b3a")!.uuidString // upper case
        let r = CallsApi.registerVoip(server, token: "ab12", environment: "production", pairedTokenId: alertRow,
                                      app: "native", bearer: "b")
        let b = json(r!)
        XCTAssertEqual(r?.url?.path, "/api/push/tokens")
        XCTAssertEqual(b["kind"] as? String, "voip")
        XCTAssertEqual(b["platform"] as? String, "ios")
        XCTAssertEqual(b["environment"] as? String, "production")
        XCTAssertEqual(b["pairedTokenId"] as? String, "8c0d2b8a-5e8f-4f3b-a2a1-1f6e9d7c5b3a")
        XCTAssertEqual(b["app"] as? String, "native")
    }

    /// D34 / SK2: the server refuses an unpaired VoIP token (422), so no request is built without a pair.
    func testVoipRegistrationWithoutAPairIsNeverBuilt() {
        XCTAssertNil(CallsApi.registerVoip(server, token: "a", environment: "sandbox", pairedTokenId: "no", bearer: "b"))
        XCTAssertNil(CallsApi.registerVoip(server, token: "a", environment: "sandbox", pairedTokenId: "", bearer: "b"))
    }

    /// The alert token goes first (kind "alert"): its row id is the VoIP token's pair.
    func testAlertRegistration() throws {
        let r = CallsApi.registerAlert(server, token: "cd34", environment: "production", app: "native", bearer: "b")
        let b = json(r)
        XCTAssertEqual(r.httpMethod, "POST")
        XCTAssertEqual(r.url?.path, "/api/push/tokens")
        XCTAssertEqual(b["kind"] as? String, "alert")
        XCTAssertEqual(b["platform"] as? String, "ios")
        XCTAssertEqual(b["token"] as? String, "cd34")
        XCTAssertEqual(b["environment"] as? String, "production")
        XCTAssertEqual(b["app"] as? String, "native")
        XCTAssertNil(b["pairedTokenId"])
        let row = try CallsApi.decode(CallsApi.RegisteredToken.self,
                                      from: Data(#"{"data":{"id":"8c0d2b8a-5e8f-4f3b-a2a1-1f6e9d7c5b3a","receiptCredential":"rc"}}"#.utf8))
        XCTAssertEqual(row.id, "8c0d2b8a-5e8f-4f3b-a2a1-1f6e9d7c5b3a")
    }

    func testDeviceIds() {
        let id = CallsApi.newDeviceId()
        XCTAssertTrue(CallsApi.isValidDeviceId(id))
        XCTAssertEqual(id.count, 28)
        XCTAssertFalse(CallsApi.isValidDeviceId("a b"))
        XCTAssertFalse(CallsApi.isValidDeviceId(String(repeating: "a", count: 65)))
    }

    func testClockOffsetMatchesTheWebFormula() {
        XCTAssertEqual(ClockOffset.offset(sentAtMs: 1_000, receivedAtMs: 1_200, serverNowMs: 5_000), 3_900)
    }

    func testBearerExpiryAndRefreshRequest() {
        func jwt(exp: Double) -> String {
            let payload = try! JSONSerialization.data(withJSONObject: ["exp": exp, "sub": "u"])
            let b64 = payload.base64EncodedString().replacingOccurrences(of: "=", with: "")
                .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            return "eyJhbGciOiJIUzI1NiJ9.\(b64).sig"
        }
        let now = Date(timeIntervalSince1970: 10_000)
        XCTAssertTrue(SessionBearer.isUsable(jwt(exp: 10_100), now: now))
        XCTAssertFalse(SessionBearer.isUsable(jwt(exp: 10_020), now: now), "under 30 s left")
        XCTAssertFalse(SessionBearer.isUsable("garbage", now: now))
        XCTAssertFalse(SessionBearer.isUsable(nil, now: now))
        let r = SessionBearer.refreshRequest(server: server, refreshToken: "rt", userAgent: "Mozilla/5.0 (iPhone)")
        XCTAssertEqual(r.url?.path, "/api/auth/refresh")
        XCTAssertEqual(r.value(forHTTPHeaderField: "X-Liaison-Refresh"), "rt")
        XCTAssertEqual(r.value(forHTTPHeaderField: "Origin"), "capacitor://localhost")
        XCTAssertEqual(r.value(forHTTPHeaderField: "User-Agent"), "Mozilla/5.0 (iPhone)")
        XCTAssertEqual(SessionBearer.parseRefresh(Data(#"{"data":{"accessToken":"a","refreshToken":"r"}}"#.utf8)),
                       .init(accessToken: "a", refreshToken: "r"))
        XCTAssertNil(SessionBearer.parseRefresh(Data(#"{"data":{"accessToken":"a"}}"#.utf8)), "a cookie answer carries no token")
    }
}
