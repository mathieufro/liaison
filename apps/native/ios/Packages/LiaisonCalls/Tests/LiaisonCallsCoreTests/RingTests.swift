// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest
@testable import LiaisonCallsCore

/// The VoIP payload exactly as apps/api push/sender.ts `apnsRingBody` builds it.
func serverPayload(_ overrides: [String: Any] = [:]) -> [AnyHashable: Any] {
    var p: [AnyHashable: Any] = [
        "aps": [String: Any](),
        "type": "call_ring",
        "callId": "0B9F6C1E-2D4A-4C7B-9E1F-3A5B7C9D1E2F",
        "threadId": "8c0d2b8a-5e8f-4f3b-a2a1-1f6e9d7c5b3a",
        "callerName": "Amina Cherif",
        "expiresAt": "2026-11-29T20:15:45.123Z",
        "server": "https://acme.liaison.sh"
    ]
    for (k, v) in overrides { p[k] = v }
    return p
}

final class RingPayloadTests: XCTestCase {
    func testParsesTheServersPayload() {
        guard case let .ring(r) = RingPayload.parse(serverPayload()) else { return XCTFail("not parsed") }
        XCTAssertEqual(r.callId, "0b9f6c1e-2d4a-4c7b-9e1f-3a5b7c9d1e2f")
        XCTAssertEqual(r.threadId, "8c0d2b8a-5e8f-4f3b-a2a1-1f6e9d7c5b3a")
        XCTAssertEqual(r.callerName, "Amina Cherif")
        XCTAssertEqual(r.server, "https://acme.liaison.sh")
        XCTAssertEqual(r.expiresAt.timeIntervalSince1970, 1_795_983_345.123, accuracy: 0.001)
    }

    func testAcceptsExpiryWithoutFraction() {
        guard case .ring = RingPayload.parse(serverPayload(["expiresAt": "2026-11-29T20:15:45Z"])) else { return XCTFail() }
    }

    func testServerOriginDropsPathAndKeepsPort() {
        XCTAssertEqual(RingPayload.serverOrigin("https://Acme.example.com:8443/app/"), "https://acme.example.com:8443")
        XCTAssertEqual(RingPayload.serverOrigin("http://127.0.0.1:3000"), "http://127.0.0.1:3000")
        XCTAssertNil(RingPayload.serverOrigin("http://acme.example.com"), "plain http only on a local host")
        XCTAssertNil(RingPayload.serverOrigin("ftp://acme.example.com"))
    }

    func testUnusablePayloadsStillCarryACallerToReport() {
        XCTAssertEqual(RingPayload.parse(serverPayload(["type": "badge"])), .unusable(reason: "not_a_ring", callerName: "Amina Cherif"))
        XCTAssertEqual(RingPayload.parse(serverPayload(["callId": "nope"])), .unusable(reason: "bad_call_id", callerName: "Amina Cherif"))
        XCTAssertEqual(RingPayload.parse(serverPayload(["threadId": 4])), .unusable(reason: "bad_thread_id", callerName: "Amina Cherif"))
        XCTAssertEqual(RingPayload.parse(serverPayload(["expiresAt": "tomorrow"])), .unusable(reason: "bad_expiry", callerName: "Amina Cherif"))
        XCTAssertEqual(RingPayload.parse(serverPayload(["server": "http://evil.example"])), .unusable(reason: "bad_server", callerName: "Amina Cherif"))
        XCTAssertEqual(RingPayload.parse(["aps": [:]]), .unusable(reason: "not_a_ring", callerName: "Liaison"))
    }
}

final class RingMachineTests: XCTestCase {
    let deadline = Date(timeIntervalSince1970: 1_000)
    func machine() -> RingMachine { RingMachine(callId: "c", expiresAt: deadline) }

    func testAnsweredElsewhereEndsTheRingOnce() {
        let m = machine()
        XCTAssertEqual(m.apply(status: 200, ringState: "ringing", callStatus: "ringing"), .keepRinging)
        XCTAssertEqual(m.apply(status: 200, ringState: "answered", callStatus: "active"), .end(.answeredElsewhere))
        XCTAssertEqual(m.state, .ended(.answeredElsewhere))
        // A late poll changes nothing, and the phone can no longer answer.
        XCTAssertEqual(m.apply(status: 200, ringState: "answered", callStatus: "active"), .keepRinging)
        XCTAssertFalse(m.answerHere())
    }

    func testCallerCancelEndsAsRemoteEnded() {
        let m = machine()
        XCTAssertEqual(m.apply(status: 200, ringState: "cancelled", callStatus: "missed"), .end(.remoteEnded))
    }

    func testRingRowStillRingingButCallOverEnds() {
        XCTAssertEqual(machine().apply(status: 200, ringState: "ringing", callStatus: "ended"), .end(.remoteEnded))
    }

    func testDeclinedElsewhere() {
        XCTAssertEqual(machine().apply(status: 200, ringState: "declined", callStatus: "declined"), .end(.declinedElsewhere))
    }

    func testServerExpiry() {
        XCTAssertEqual(machine().apply(status: 200, ringState: "expired", callStatus: "missed"), .end(.unanswered))
    }

    func testLocalDeadlineEndsARingNoPollReached() {
        let m = machine()
        XCTAssertEqual(m.apply(status: 0, ringState: nil, callStatus: nil), .keepRinging, "network failure keeps ringing")
        XCTAssertEqual(m.apply(status: 503, ringState: nil, callStatus: nil), .keepRinging)
        XCTAssertEqual(m.tick(now: deadline.addingTimeInterval(2)), .keepRinging, "inside the grace")
        XCTAssertEqual(m.tick(now: deadline.addingTimeInterval(4)), .end(.unanswered))
        XCTAssertEqual(m.tick(now: deadline.addingTimeInterval(9)), .keepRinging, "ends once")
    }

    func testNotRungOrGoneFails() {
        XCTAssertEqual(machine().apply(status: 404, ringState: nil, callStatus: nil), .end(.failed))
        XCTAssertEqual(machine().apply(status: 403, ringState: nil, callStatus: nil), .end(.failed))
    }

    func testAnswerHereStopsPolling() {
        let m = machine()
        XCTAssertTrue(m.answerHere())
        XCTAssertFalse(m.isRinging)
        // Our own answer comes back as "answered": not "answered elsewhere".
        XCTAssertEqual(m.apply(status: 200, ringState: "answered", callStatus: "active"), .keepRinging)
        XCTAssertEqual(m.state, .answeredHere)
        XCTAssertEqual(m.tick(now: deadline.addingTimeInterval(60)), .keepRinging)
    }

    func testDeclineHere() {
        let m = machine()
        XCTAssertTrue(m.declineHere())
        XCTAssertFalse(m.answerHere())
        XCTAssertEqual(m.apply(status: 200, ringState: "declined", callStatus: "declined"), .keepRinging)
    }

    func testDecodesTheRingRoute() throws {
        let body = Data(#"{"data":{"state":"answered","expiresAt":"2026-11-29T20:15:45.000Z","callStatus":"active"}}"#.utf8)
        let r = try CallsApi.decode(CallsApi.RingState.self, from: body)
        XCTAssertEqual(r, .init(state: "answered", expiresAt: "2026-11-29T20:15:45.000Z", callStatus: "active"))
    }
}

final class DuplicateRingTests: XCTestCase {
    /// CALI-3: a VoIP push for a call already held is still reported to CallKit.
    func testADuplicateVoIPPushIsReportedAndAHostRingIsNot() {
        XCTAssertTrue(DuplicateRing.mustReport(source: "pushkit"))
        XCTAssertFalse(DuplicateRing.mustReport(source: "host"))
    }
}
