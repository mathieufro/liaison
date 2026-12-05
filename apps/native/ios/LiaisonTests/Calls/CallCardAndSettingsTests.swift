// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// ui:call-card and settings:kernel:calls on iOS: the card as drawn in a thread, and Workspace >
/// Calls over the stand-in server (the switches show only what the server confirmed).
@MainActor
final class CallCardAndSettingsTests: XCTestCase {
    private static let phone = CGSize(width: 402, height: 874)

    override func setUp() {
        RenderHarness.enableAccessibilityTree()
    }

    private func nodes(_ view: some View) -> [(id: String, label: String)] {
        let host = UIHostingController(rootView: AnyView(NavigationStack { view }))
        let frame = CGRect(origin: .zero, size: Self.phone)
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        let window = scene.map { UIWindow(windowScene: $0) } ?? UIWindow(frame: frame)
        window.frame = frame
        window.rootViewController = host
        window.isHidden = false
        host.view.frame = frame
        host.view.layoutIfNeeded()
        RenderHarness.settle(1)
        let found = RenderHarness.accessibilityNodes(window)
        window.isHidden = true
        return found
    }

    private func card(status: String = "ended", participants: [String] = ["me", "u2"], summary: String? = "doc-summary") -> CallCardMeta {
        let json = #"{"type":"call","callId":"c1","status":"\#(status)","durationSec":247,"participantIds":[\#(participants.map { "\"\($0)\"" }.joined(separator: ","))],"inCallIds":[],"hasSummary":true,"transcript":"available","transcriptDocumentId":"doc-transcript","summaryDocumentId":\#(summary.map { "\"\($0)\"" } ?? "null")}"#
        return CallCards.shared.cardOfJson(metadataJson: json)!
    }

    private func row(_ meta: CallCardMeta, me: String) -> some View {
        CallCardRow(meta: meta, me: me) { id in ["me": "Ada Lovelace", "u2": "Claire Martin"][id] ?? "" }
    }

    func testAMemberSeesTranscriptAndSummaryOnceTheCallIsOver() {
        let ids = nodes(row(card(), me: "me")).map(\.id)
        XCTAssertTrue(ids.contains("call.card"))
        XCTAssertTrue(ids.contains("call.card.transcript"))
        XCTAssertTrue(ids.contains("call.card.summary"))
        XCTAssertFalse(ids.contains("call.card.membersOnly"))
        XCTAssertTrue(ids.contains("call.card.person.u2"))
    }

    func testSomeoneNotInTheCallSeesTheMembersOnlyLineAndNoLinks() {
        let ids = nodes(row(card(), me: "u9")).map(\.id)
        XCTAssertTrue(ids.contains("call.card.membersOnly"))
        XCTAssertFalse(ids.contains("call.card.transcript"))
        XCTAssertFalse(ids.contains("call.card.summary"))
    }

    func testALiveCallShowsNoDocuments() {
        let ids = nodes(row(card(status: "active"), me: "me")).map(\.id)
        XCTAssertFalse(ids.contains("call.card.transcript"))
        XCTAssertFalse(ids.contains("call.card.membersOnly"))
    }

    func testTheStatusLineReadsLikeTheWeb() {
        let view = CallCards.shared.view(meta: card(), me: "me")
        XCTAssertEqual(CallCardRow.status(view), String(format: String(localized: "calls.ui.cardDuration"), "4:07"))
        XCTAssertEqual(CallCardRow.status(CallCards.shared.view(meta: card(status: "missed"), me: "me")), String(localized: "calls.ui.cardMissed"))
        XCTAssertNotNil(CallCardRow.time("2026-11-28T09:02:00.000Z"))
        XCTAssertNil(CallCardRow.time("nope"))
    }

    func testCallSettingsShowTheServersStateAndRevertARefusedChange() async {
        let service = StubAdminService()
        let model = CallSettingsModel(service: service)
        await model.load()
        XCTAssertEqual(model.settings?.settings.enabled, true)
        await model.setEnabled(false)
        XCTAssertEqual(model.settings?.settings.enabled, false)
        XCTAssertEqual(model.settings.map(CallSettingsModel.health), String(localized: "calls.settings.healthDisabled"))
        service.failNext = .http(500)
        await model.setTranscriptionDefault(false)
        XCTAssertTrue(model.saveFailed)
        XCTAssertEqual(model.settings?.settings.transcriptionDefault, true, "the switch shows the server's state again")
    }

    func testAFailedLoadIsNotAnEmptyScreen() async {
        let service = StubAdminService()
        service.failNext = .http(500)
        let model = CallSettingsModel(service: service)
        await model.load()
        XCTAssertTrue(model.failed)
        XCTAssertNil(model.settings)
    }

    func testTheSettingsScreenNamesPhonesThatWillNotRing() async {
        let service = StubAdminService()
        service.callsRinging = (apns: false, fcm: false)
        let model = CallSettingsModel(service: service)
        await model.load()
        let ids = nodes(CallSettingsScreen(model: model)).map(\.id)
        XCTAssertTrue(ids.contains("settings.calls.enabled"))
        XCTAssertTrue(ids.contains("settings.calls.health"))
        XCTAssertTrue(ids.contains("settings.calls.noRing"))
        XCTAssertFalse(ids.contains("settings.calls.docs"))
    }
}
