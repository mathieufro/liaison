// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// The bug report sends exactly what it showed, once, with this server's logs only.
@MainActor
final class BugReportTests: XCTestCase {
    private var workspace: FakeWorkspaceClient!
    private let device = DeviceDetails(appVersion: "2.0.0", coreVersion: "0.9.0", osVersion: "26.1", deviceModel: "iPhone17,1", serverHost: "acme.example")

    override func setUp() async throws {
        workspace = FakeWorkspaceClient()
        workspace.recentLogLines = ["09:40 INFO GET /api/attention-items 200"]
    }

    private func model() -> BugReportModel {
        let made = BugReportModel(workspace: workspace, device: device)
        made.previewDebounce = .milliseconds(10)
        return made
    }

    func testTheReportCarriesExactlyTheLogsAndDeviceLinesTheSheetShows() async {
        let report = model()
        workspace.recentLogLines.append("a line logged after the sheet opened")
        report.describe("The export drops a row")
        await report.send()
        XCTAssertEqual(workspace.filed.count, 1)
        let sent = workspace.filed[0].input
        XCTAssertEqual(sent.clientLogs, report.clientLogs)
        XCTAssertEqual(sent.clientLogs, ["09:40 INFO GET /api/attention-items 200"])
        XCTAssertEqual(sent.context, device.context)
        XCTAssertNil(workspace.filed[0].preview, "nothing forwarded without the tick")
        XCTAssertEqual(report.outcome, .sent)
    }

    func testADoubleTapSendsOnce() async {
        workspace.gated = ["file"]
        let report = model()
        report.describe("Crash on open")
        async let a: Void = report.send()
        async let b: Void = report.send()
        _ = await eventually { self.workspace.filed.count == 1 }
        workspace.open("file")
        _ = await (a, b)
        XCTAssertEqual(workspace.filed.count, 1)
    }

    func testSendStaysOffWhileThePreviewLoadsAndAfterItFailed() async {
        workspace.gated = ["preview"]
        let report = model()
        await report.open()
        report.describe("Crash")
        report.setForward(true)
        XCTAssertFalse(report.canSend, "the preview it carries is not ready")
        workspace.previewAnswer = .failure(WorkspaceError(.server))
        workspace.open("preview")
        let failed = await eventually { report.previewFailed }
        XCTAssertTrue(failed)
        XCTAssertNil(report.preview, "an old preview never stands in for the new report")
        XCTAssertFalse(report.canSend)
        workspace.previewAnswer = nil
        report.retryPreview()
        let ready = await eventually { report.canSend }
        XCTAssertTrue(ready)
        await report.send()
        XCTAssertEqual(workspace.filed.last?.preview?.digest, report.preview?.digest)
    }

    func testAStaleDigestLoadsAFreshPreviewAndOfflineIsNotQueued() async {
        let report = model()
        report.describe("Crash")
        workspace.fileAnswer = .failure(WorkspaceError(.offline))
        await report.send()
        XCTAssertEqual(report.outcome, .offline)
        XCTAssertEqual(report.description, "Crash", "the typed text stays")
        report.setForward(true)
        _ = await eventually { report.canSend }
        workspace.fileAnswer = .failure(WorkspaceError(.rejected(status: 409, code: "FORWARD_PAYLOAD_CHANGED")))
        let previewsBefore = workspace.previews.count
        await report.send()
        XCTAssertEqual(report.outcome, .changed)
        let refreshed = await eventually { self.workspace.previews.count > previewsBefore }
        XCTAssertTrue(refreshed)
    }

    func testAttachmentLimits() {
        let report = model()
        for i in 0..<5 { report.attach(ReportAttachment(name: "\(i).png", mimeType: "image/png", bytes: Data(count: 10))) }
        report.attach(ReportAttachment(name: "6.png", mimeType: "image/png", bytes: Data(count: 10)))
        XCTAssertEqual(report.refusal, .tooMany)
        report.remove(at: 0)
        report.attach(ReportAttachment(name: "big", mimeType: "image/png", bytes: Data(count: BugReportModel.maxFileBytes + 1)))
        XCTAssertEqual(report.refusal, .fileTooLarge)
        XCTAssertEqual(report.attachments.count, 4)
    }

    func testTeamOnlyAlwaysPreviewsWithTheEmailAndADraftSendsOnce() async {
        workspace.forwarding = BugReportForwarding(available: true, teamOnly: true)
        let content = ForwardContent(description: "Approvals do not refresh", page: "/approvals", userAgent: "web", reporterEmail: "me@example.com",
                                     files: [], logs: ["l1", "l2"], logsTruncated: true)
        workspace.drafts = [AgentBugDraft(draftId: "d1", digest: "dg", content: content, createdAt: nil)]
        workspace.gated = ["draft"]
        let report = model()
        await report.open()
        XCTAssertTrue(report.includeEmail)
        report.setIncludeEmail(false)
        XCTAssertTrue(report.includeEmail, "the email box is ticked and cannot be unticked")
        XCTAssertEqual(report.drafts.first?.content.logs, ["l1", "l2"], "the card holds every field it sends")
        async let a: Void = report.sendDraft(report.drafts[0])
        async let b: Void = report.sendDraft(report.drafts[0])
        _ = await eventually { self.workspace.sentDrafts.count == 1 }
        workspace.open("draft")
        _ = await (a, b)
        XCTAssertEqual(workspace.sentDrafts, ["d1:dg"])
    }

    func testLogsAreKeptPerServerRedactedAndClearedOnSignOut() {
        let logs = RecentLogs()
        logs.log(origin: "https://a.example", level: "INFO", message: "Authorization: Bearer abc.def refresh_token=xyz for me@acme.example GET /x?code=1", traceId: "t1")
        logs.log(origin: "https://b.example", level: "INFO", message: "other server", traceId: nil)
        let a = logs.lines(origin: "https://a.example")
        XCTAssertEqual(a.count, 1)
        XCTAssertFalse(a[0].contains("abc.def") || a[0].contains("xyz") || a[0].contains("me@acme.example") || a[0].contains("code=1"))
        XCTAssertFalse(a.contains { $0.contains("other server") })
        logs.clear(origin: "https://a.example")
        XCTAssertTrue(logs.lines(origin: "https://a.example").isEmpty)
        XCTAssertEqual(logs.lines(origin: "https://b.example").count, 1)
    }

    func testTheUserAgentNamesOnlyTheAppTheOSAndTheModel() {
        XCTAssertEqual(device.userAgent, "Liaison iOS 2.0.0 (core 0.9.0; iOS 26.1; iPhone17,1)")
    }
}
