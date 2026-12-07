// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// Home over realistic attention rows (the server's urgency 0-100, `decide_approval`
/// actions, run groups): sections, Mark all as read that never reads a decision, the 8 s
/// Undo, and realtime refetch.
@MainActor
final class HomeModelTests: XCTestCase {
    private var workspace: FakeWorkspaceClient!
    private var feedRefreshes = 0
    private var failures: [CoreFailure] = []

    override func setUp() async throws {
        workspace = FakeWorkspaceClient()
        feedRefreshes = 0
        failures = []
    }

    private func model() -> HomeModel {
        let made = HomeModel(
            workspace: workspace, refreshFeed: { [weak self] in self?.feedRefreshes += 1 },
            onFailure: { [weak self] in self?.failures.append($0) })
        made.undoWindow = .milliseconds(200)
        made.refreshDebounce = .milliseconds(20)
        return made
    }

    /// The feed as GET /api/attention-items answers it (mapped like LiveServerClient).
    private let feed: [AttentionRow] = [
        AttentionRow(id: "ap", summary: "Send the quote", app: "kernel", kind: "approval_pending", occurredAt: nil, urgency: 95,
                     link: nil, entity: "approval_request", entityId: "a1", approvalId: "a1",
                     runGroup: RunGroup(key: "run-1", count: 2, basis: "run", label: "Amina's agent", toolName: nil)),
        AttentionRow(id: "ap2", summary: "Send the invoice", app: "kernel", kind: "approval_pending", occurredAt: nil, urgency: 94,
                     link: nil, entity: "approval_request", entityId: "a2", approvalId: "a2",
                     runGroup: RunGroup(key: "run-1", count: 2, basis: "run", label: "Amina's agent", toolName: nil)),
        AttentionRow(id: "sr", summary: "Access to payments", app: "kernel", kind: "scope_request", occurredAt: nil, urgency: 90,
                     link: nil, entity: "scope_request", entityId: "s1"),
        AttentionRow(id: "sla", summary: "Ticket 1077 breached", app: "tickets", kind: "sla_breach", occurredAt: nil, urgency: 80,
                     link: nil, entity: "ticket", entityId: "1077"),
        AttentionRow(id: "m", summary: "Lucas mentioned you", app: "kernel", kind: "mention", occurredAt: nil, urgency: 60,
                     link: "liaison://thread/t2", entity: "thread", entityId: "t2"),
        AttentionRow(id: "t", summary: "Ticket 1042", app: "tickets", kind: "assigned", occurredAt: nil, urgency: 50,
                     link: nil, entity: "ticket", entityId: "1042"),
        AttentionRow(id: "p", summary: "Checklist", app: "projects", kind: "shared", occurredAt: nil, urgency: 30,
                     link: nil, entity: "task", entityId: "77"),
        AttentionRow(id: "r", summary: "Brief done", app: "kernel", kind: "routine_notification", occurredAt: nil, urgency: 20,
                     link: nil, entity: "routine_run", entityId: "rr1"),
    ]

    func testSectionsFollowTheWebsRules() {
        let s = HomeSections(feed)
        XCTAssertEqual(s.decisions.map(\.id), ["ap", "ap2", "sr"])
        XCTAssertEqual(s.alerts.map(\.id), ["sla"])
        XCTAssertEqual(s.mentions.map(\.id), ["m"])
        XCTAssertEqual(s.queues.map(\.app), ["tickets", "projects"])
        XCTAssertEqual(s.agents.map(\.id), ["r"])
        XCTAssertEqual(s.needsCount, 4)
        let runs = s.decisionRuns()
        XCTAssertEqual(runs.count, 2)
        XCTAssertEqual(runs[0].group?.key, "run-1")
        XCTAssertEqual(runs[0].rows.map(\.id), ["ap", "ap2"])
        XCTAssertNil(runs[1].group)
    }

    func testMarkAllAsReadNeverReadsADecisionAndSaysWhatStillNeedsTheUser() async {
        let home = model()
        await home.markAllRead(feed)
        let sent = workspace.markedBulk.first?.map(\.entityId) ?? []
        XCTAssertEqual(Set(sent), ["1077", "t2", "1042", "77", "rr1"])
        XCTAssertFalse(sent.contains("a1") || sent.contains("a2") || sent.contains("s1"))
        XCTAssertEqual(workspace.markedBulk.count, 1, "one request for the slice")
        XCTAssertEqual(home.notice?.kind, .marked)
        XCTAssertEqual(home.notice?.decisionsLeft, 3)
        XCTAssertTrue(home.notice?.canUndo == true)
        // The read rows leave the feed at once; the decisions stay.
        XCTAssertEqual(Set(home.sections(feed).rows(nil).map(\.id)), ["ap", "ap2", "sr"])
    }

    /// The decision queue holds the approvals and access requests: their rows leave Needs you
    /// (not listed twice) yet still count, and the Needs you chip stays.
    func testRowsHeldByTheDecisionQueueStillCount() {
        let home = model()
        let rows = feed.filter { !HomeSections.isHeldByQueue($0) }
        XCTAssertEqual(Set(feed.filter(HomeSections.isHeldByQueue).map(\.id)), ["ap", "ap2", "sr"])
        let s = home.sections(rows, held: 3)
        XCTAssertTrue(s.decisions.isEmpty)
        XCTAssertEqual(s.needsCount, home.sections(feed).needsCount)
        XCTAssertTrue(s.has(.needsYou))
        XCTAssertFalse(home.sections([], held: 1).isEmpty)
        XCTAssertTrue(home.sections([], held: 0).isEmpty)
    }

    func testMarkAllIsScopedToTheSelectedChip() async {
        let home = model()
        home.select(.mentions)
        await home.markAllRead(feed)
        XCTAssertEqual(workspace.markedBulk.first?.map(\.entityId), ["t2"])
        home.select(.mentions)
        XCTAssertNil(home.slice, "the lit chip turns back to the overview")
    }

    func testNeedsYouSliceWithOnlyDecisionsReadsNothing() async {
        let home = model()
        let decisions = Array(feed.prefix(3))
        await home.markAllRead(decisions)
        XCTAssertTrue(workspace.markedBulk.isEmpty)
        XCTAssertEqual(home.notice?.kind, .noneLeft)
        XCTAssertEqual(home.notice?.decisionsLeft, 3)
    }

    func testUndoSendsTheServersEventIdsAndBringsBackOnlyItsRows() async {
        let home = model()
        home.undoWindow = .seconds(5)
        await home.markRead(feed[4])
        await home.markRead(feed[5])
        // The second mark inside the window joins the first: one Undo undoes both.
        XCTAssertEqual(home.notice?.count, 2)
        XCTAssertEqual(home.notice?.undoEventIds, ["ev-t2", "ev-1042"])
        await home.undo()
        XCTAssertEqual(workspace.unreadIds, [["ev-t2", "ev-1042"]])
        XCTAssertTrue(home.hidden.isEmpty)
        XCTAssertNil(home.notice)
    }

    func testADecisionRowIsNeverMarkedReadByOpeningOrSwiping() async {
        let home = model()
        await home.opened(feed[0])
        await home.markRead(feed[2])
        XCTAssertTrue(workspace.markedOne.isEmpty)
        XCTAssertTrue(workspace.markedBulk.isEmpty)
        await home.opened(feed[4])
        XCTAssertEqual(workspace.markedOne.map(\.entityId), ["t2"])
        XCTAssertEqual(feedRefreshes, 1, "the feed (and the badge) follow")
    }

    func testAFailedMarkBringsTheRowsBackAndSaysSo() async {
        workspace.markResult = .failure(WorkspaceError(.server))
        let home = model()
        await home.markAllRead(feed)
        XCTAssertTrue(home.hidden.isEmpty)
        XCTAssertEqual(home.notice?.kind, .markFailed)
        XCTAssertEqual(failures, [.server])
    }

    func testTheUndoWindowEndsAfterItsTime() async {
        let home = model()
        await home.markRead(feed[4])
        XCTAssertNotNil(home.notice)
        let ended = await eventually(2) { home.notice == nil }
        XCTAssertTrue(ended)
        XCTAssertTrue(home.hidden.isEmpty)
    }

    func testAttentionFramesRefetchTheFeedDebounced() async {
        let home = model()
        home.listen()
        workspace.emit(.attentionChanged)
        workspace.emit(.attentionChanged)
        workspace.emit(.sessionChanged(sessionId: "s", row: true))
        let refreshed = await eventually(1) { self.feedRefreshes == 1 }
        XCTAssertTrue(refreshed)
        try? await Task.sleep(for: .milliseconds(80))
        XCTAssertEqual(feedRefreshes, 1)
        home.stop()
    }

    func testFramesThatTouchHome() {
        XCTAssertEqual(WorkspaceFrame.event(app: "kernel", entity: "attention_item", entityId: nil, sessionId: nil), .attentionChanged)
        XCTAssertEqual(WorkspaceFrame.event(app: "kernel", entity: "approval_request", entityId: "a", sessionId: nil), .attentionChanged)
        XCTAssertEqual(WorkspaceFrame.event(app: "kernel", entity: "read_state", entityId: "t", sessionId: nil), .attentionChanged)
        XCTAssertEqual(WorkspaceFrame.event(app: "kernel", entity: "node_session_event", entityId: "e", sessionId: "s1"),
                       .sessionChanged(sessionId: "s1", row: false))
        XCTAssertEqual(WorkspaceFrame.event(app: "kernel", entity: "node_session", entityId: "s2", sessionId: nil),
                       .sessionChanged(sessionId: "s2", row: true))
        XCTAssertNil(WorkspaceFrame.event(app: "tickets", entity: "ticket", entityId: "1", sessionId: nil))
    }

    func testBriefFailureKeepsTheCardOut() async {
        workspace.brief = .failure(WorkspaceError(.server))
        let home = model()
        await home.refresh()
        XCTAssertEqual(home.brief, .unknown)
        XCTAssertNotNil(home.updatedAt)
        XCTAssertEqual(feedRefreshes, 1)
    }

    func testGreetingFollowsTheHourInTheGivenZone() {
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(identifier: "UTC")!
        let morning = utc.date(from: DateComponents(year: 2026, month: 11, day: 30, hour: 9, minute: 41))!
        let evening = utc.date(from: DateComponents(year: 2026, month: 11, day: 30, hour: 20))!
        XCTAssertEqual(HomeModel.greeting(firstName: "Elodie", now: morning, calendar: utc), "Good morning, Elodie")
        XCTAssertEqual(HomeModel.greeting(firstName: nil, now: evening, calendar: utc), "Good evening, there")
    }

    func testALongGreetingDoesNotFitAPhoneLargeTitle() {
        // The Embodme walk: "Good afternoon, Mathieu" was cut to "Mathi..." on a 402 pt phone (370 pt row).
        let row = CGFloat(402 - 32)
        XCTAssertFalse(HomeModel.fitsLargeTitle("Good afternoon, Mathieu", width: row))
        XCTAssertTrue(HomeModel.fitsLargeTitle("Good morning, Elodie", width: row))
    }
}
