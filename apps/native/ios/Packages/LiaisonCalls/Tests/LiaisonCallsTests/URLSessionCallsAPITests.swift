// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import XCTest
@testable import LiaisonCalls
import LiaisonCallsCore

/// A scripted server: each request is recorded and answered from `answers` in order.
final class StubServer: URLProtocol, @unchecked Sendable {
    struct Seen: Sendable {
        let method: String
        let path: String
        let headers: [String: String]
        let body: Data
    }

    nonisolated(unsafe) static var answers: [(Int, String)] = []
    nonisolated(unsafe) static var seen: [Seen] = []
    static let lock = NSLock()

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        var body = request.httpBody ?? Data()
        if body.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            var buf = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let n = stream.read(&buf, maxLength: buf.count)
                if n <= 0 { break }
                body.append(buf, count: n)
            }
            stream.close()
        }
        Self.lock.lock()
        Self.seen.append(Seen(method: request.httpMethod ?? "", path: request.url?.path ?? "",
                              headers: request.allHTTPHeaderFields ?? [:], body: body))
        let (status, json) = Self.answers.isEmpty ? (500, "{}") : Self.answers.removeFirst()
        Self.lock.unlock()
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(json.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    static func reset(_ answers: [(Int, String)]) {
        lock.lock()
        self.answers = answers
        seen = []
        lock.unlock()
    }
}

/// Hands out "b1", then "b2" after a forced refresh.
actor CountingSession: CallsSessionProvider {
    private(set) var refreshes = 0
    func bearer(for server: String, forceRefresh: Bool) async throws -> String {
        if forceRefresh { refreshes += 1 }
        return refreshes == 0 ? "b1" : "b2"
    }
}

final class URLSessionCallsAPITests: XCTestCase {
    let server = "https://acme.example.com"
    let grant = #"""
    {"data":{"call":{"id":"c1","threadId":"t1","status":"active","startedBy":"u","startedAt":null,"endedAt":null,
    "transcription":true,"transcriptionOffAt":null},"token":"lk","url":"wss://rtc.example.com","identity":"u:ios-1",
    "serverNowMs":1796000000000,"leaveToken":"lt"}}
    """#

    func api(_ session: any CallsSessionProvider = CountingSession()) -> URLSessionCallsAPI {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StubServer.self]
        return URLSessionCallsAPI(session: session, urlSession: URLSession(configuration: config))
    }

    func json(_ data: Data) -> [String: Any] { (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:] }

    func testJoinSendsTheDeviceAndDecodesTheGrant() async throws {
        StubServer.reset([(200, grant)])
        let g = try await api().join(server: server, callId: "c1", deviceId: "ios-1")
        XCTAssertEqual(g.call.id, "c1")
        XCTAssertEqual(g.url, "wss://rtc.example.com")
        let seen = try XCTUnwrap(StubServer.seen.first)
        XCTAssertEqual(seen.path, "/api/calls/c1/join")
        XCTAssertEqual(seen.headers["Authorization"], "Bearer b1")
        XCTAssertEqual(json(seen.body)["deviceId"] as? String, "ios-1")
    }

    func testA401IsRetriedOnceWithAFreshBearer() async throws {
        let session = CountingSession()
        StubServer.reset([(401, #"{"error":{"message":"expired"}}"#), (200, grant)])
        _ = try await api(session).start(server: server, threadId: "t1", deviceId: "ios-1", ring: ["u2"])
        XCTAssertEqual(StubServer.seen.map { $0.headers["Authorization"] ?? "" }, ["Bearer b1", "Bearer b2"])
        let refreshes = await session.refreshes
        XCTAssertEqual(refreshes, 1)
        XCTAssertEqual(json(StubServer.seen[1].body)["ring"] as? [String], ["u2"])
    }

    func testARefusalCarriesTheServersWords() async {
        StubServer.reset([(403, #"{"error":{"message":"You are not in this conversation","code":"not_member"}}"#)])
        do {
            _ = try await api().join(server: server, callId: "c1", deviceId: "ios-1")
            XCTFail("no throw")
        } catch let e as CallsAPIError {
            XCTAssertEqual(e, CallsAPIError(status: 403, code: "not_member", message: "You are not in this conversation"))
            XCTAssertEqual(e.userMessage, "You are not in this conversation")
        } catch {
            XCTFail("\(error)")
        }
    }

    func testRingPollAnswers() async {
        let a = api()
        StubServer.reset([(200, #"{"data":{"state":"answered","expiresAt":"2026-11-29T20:15:45.000Z","callStatus":"active"}}"#)])
        let answered = await a.ring(server: server, callId: "c1")
        XCTAssertEqual(answered, .state(ring: "answered", call: "active"))
        StubServer.reset([(404, #"{"error":{"message":"You were not rung for this call","code":"ring_not_found"}}"#)])
        let gone = await a.ring(server: server, callId: "c1")
        XCTAssertEqual(gone, .refused(status: 404))
        StubServer.reset([(503, "{}")])
        let down = await a.ring(server: server, callId: "c1")
        XCTAssertEqual(down, .unreachable)
        XCTAssertEqual(StubServer.seen.first?.method, "GET")
    }

    func testLeaveSendsFinalSeq() async throws {
        StubServer.reset([(200, #"{"data":{"left":true,"callEnded":false}}"#)])
        try await api().leave(server: server, callId: "c1", deviceId: "ios-1", finalSeq: 3)
        let body = json(StubServer.seen[0].body)
        XCTAssertEqual(StubServer.seen[0].path, "/api/calls/c1/leave")
        XCTAssertEqual(body["finalSeq"] as? Int, 3)
        XCTAssertEqual(body["deviceId"] as? String, "ios-1")
    }

    func testChunkUploadCarriesHeadersAndTheFile() async throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("chunk-\(UUID().uuidString).m4a")
        try Data([1, 2, 3, 4]).write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        let chunk = PendingChunk(file: file, seq: 2, capturedAtServerMs: 1_796_000_000_123, durationMs: 30_000, final: true)
        StubServer.reset([(201, #"{"data":{"seq":2,"stored":true}}"#)])
        let outcome = await api().upload(server: server, callId: "c1", deviceId: "ios-1", chunk: chunk)
        XCTAssertEqual(outcome, .sent)
        let seen = StubServer.seen[0]
        XCTAssertEqual(seen.path, "/api/calls/c1/chunks")
        XCTAssertEqual(seen.headers["Content-Type"], "audio/mp4")
        XCTAssertEqual(seen.headers["x-call-device"], "ios-1")
        XCTAssertEqual(seen.headers["x-call-seq"], "2")
        XCTAssertEqual(seen.headers["x-call-captured-at"], "1796000000123")
        XCTAssertEqual(seen.headers["x-call-duration-ms"], "30000")
        XCTAssertEqual(seen.headers["x-call-final"], "1")
        XCTAssertEqual(seen.body, Data([1, 2, 3, 4]))
        StubServer.reset([(409, #"{"error":{"message":"off","code":"transcription_off"}}"#)])
        let off = await api().upload(server: server, callId: "c1", deviceId: "ios-1", chunk: chunk)
        XCTAssertEqual(off, .stop(reason: "transcription_off"))
    }

    func testVoipRegistrationBody() async throws {
        StubServer.reset([(201, #"{"data":{"id":"x","receiptCredential":null}}"#)])
        let alertRow = UUID().uuidString.lowercased()
        try await api().registerVoIP(server: server, token: "ab12", environment: "production", pairedTokenId: alertRow)
        let body = json(StubServer.seen[0].body)
        XCTAssertEqual(StubServer.seen[0].path, "/api/push/tokens")
        XCTAssertEqual(body["kind"] as? String, "voip")
        XCTAssertEqual(body["app"] as? String, "native")
        XCTAssertEqual(body["pairedTokenId"] as? String, alertRow)
    }

    /// Alert first, then VoIP paired with the alert row's id (D34): the order the server needs.
    func testAlertThenPairedVoip() async throws {
        let alertRow = UUID().uuidString.lowercased()
        StubServer.reset([(201, #"{"data":{"id":"\#(alertRow)","receiptCredential":"rc"}}"#),
                          (201, #"{"data":{"id":"v","receiptCredential":null}}"#)])
        let id = try await api().registerAlert(server: server, token: "cd34", environment: "production")
        XCTAssertEqual(id, alertRow)
        try await api().registerVoIP(server: server, token: "ab12", environment: "production", pairedTokenId: id)
        XCTAssertEqual(StubServer.seen.count, 2)
        XCTAssertEqual(json(StubServer.seen[0].body)["kind"] as? String, "alert")
        XCTAssertEqual(json(StubServer.seen[0].body)["app"] as? String, "native")
        XCTAssertEqual(json(StubServer.seen[1].body)["kind"] as? String, "voip")
        XCTAssertEqual(json(StubServer.seen[1].body)["pairedTokenId"] as? String, alertRow)
    }

    /// SK2: a VoIP registration without a valid pair is refused here and never sent.
    func testUnpairedVoipIsNeverSent() async {
        StubServer.reset([(201, #"{"data":{"id":"v","receiptCredential":null}}"#)])
        do {
            try await api().registerVoIP(server: server, token: "ab12", environment: "production", pairedTokenId: "not-a-uuid")
            XCTFail("an unpaired VoIP registration must throw")
        } catch let e as CallsAPIError {
            XCTAssertEqual(e.code, "voip_unpaired")
        } catch {
            XCTFail("\(error)")
        }
        XCTAssertTrue(StubServer.seen.isEmpty)
    }
}
