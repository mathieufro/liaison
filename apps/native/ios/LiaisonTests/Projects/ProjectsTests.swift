// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import XCTest

@testable import Liaison

/// The projects models on the stand-in client: home (failure never empty, filters), the board
/// (lanes, optimistic move and its refusal said), deals (Undo), the task (offline writes
/// refused, one write at a time, 404 never cached), checklist (Fail needs its note), capacity
/// (move with Undo), dated hours (partial asks first), and core links to app destinations.
@MainActor
final class ProjectsTests: XCTestCase {
    /// A stored icon name never shows as text (the walk showed "handshake", "globe" in the tiles):
    /// picker names map to a symbol whatever their case, other names to the default glyph, emoji stay.
    func testProjectIconNamesShowAGlyphNeverTheName() {
        XCTAssertEqual(ProjectIcon.glyph("Globe"), .symbol("globe"))
        XCTAssertEqual(ProjectIcon.glyph("globe"), .symbol("globe"))
        XCTAssertEqual(ProjectIcon.glyph("list-checks"), .symbol("checklist"))
        XCTAssertEqual(ProjectIcon.glyph("handshake"), .symbol("folder"))
        XCTAssertEqual(ProjectIcon.glyph("🚀"), .emoji("🚀"))
        XCTAssertNil(ProjectIcon.glyph(nil))
        XCTAssertNil(ProjectIcon.glyph(""))
    }

    /// Seeded columns are stored as tokens: the board reads them as words (P8 walk showed
    /// "in_progress"); a column someone named is only tidied.
    func testStatusesReadAsWords() {
        XCTAssertEqual(ProjectStatusText.display("in_progress"), "In progress")
        XCTAssertEqual(ProjectStatusText.display("backlog"), "Backlog")
        XCTAssertEqual(ProjectStatusText.display("needs_review"), "Needs review")
        XCTAssertEqual(ProjectStatusText.display("Qualified"), "Qualified")
    }

    private func stub() -> StubProjectsClient { StubProjectsClient() }

    // ---- home ----------------------------------------------------------------------

    func testHomeListsActiveProjectsNewestFirstAndFailureIsNeverTheEmptyState() async {
        let client = stub()
        let model = ProjectsHomeModel(client: client)
        await model.start()
        XCTAssertEqual(model.projects.map(\.key), ["APP", "SAL"], "active only, newest edit first")
        XCTAssertNil(model.failure)
        model.stop()

        let failing = stub()
        failing.offline = true
        failing.empty = false
        let broken = ProjectsHomeModel(client: failing)
        // Offline with a cached directory: the cache shows, under the offline banner.
        await broken.start()
        XCTAssertEqual(broken.failure, .offline)
        XCTAssertFalse(broken.projects.isEmpty, "cached rows stay offline")
        broken.stop()
    }

    func testFiltersTurnTheHomeIntoTheCrossProjectList() async {
        let model = ProjectsHomeModel(client: stub())
        await model.start()
        model.filter = ProjectsFilter(involved: false, release: "2.0")
        await model.loadFiltered()
        XCTAssertEqual(Set(model.filtered.map(\.id)), ["t1", "t2"])
        model.clearFilters()
        await model.loadFiltered()
        XCTAssertTrue(model.filtered.isEmpty)
        model.stop()
    }

    // ---- board ---------------------------------------------------------------------

    /// The phone board opens on the first lane holding work (a walk opened a 10-task project on an
    /// empty first status: "No task"); a lane the person picked, or the iPad's columns, stay as they are.
    func testPhoneBoardOpensOnTheFirstLaneWithWork() async {
        let model = ProjectModel(client: stub(), projectId: "p-app")
        await model.start()
        var lanes = model.lanes
        lanes[0].tasks = []
        let busy = lanes.first { !$0.tasks.isEmpty }?.id
        XCTAssertNotNil(busy)
        XCTAssertEqual(BoardView.openingLane(lanes, wide: false, shown: nil), busy)
        XCTAssertEqual(BoardView.openingLane(lanes, wide: false, shown: lanes[0].id), lanes[0].id, "a picked lane stays")
        XCTAssertNil(BoardView.openingLane(lanes, wide: true, shown: nil), "iPad shows every column")
        XCTAssertNil(BoardView.openingLane(model.lanes.filter { !$0.tasks.isEmpty }, wide: false, shown: nil), "a first lane with work: left as is")
        model.stop()
    }

    func testLanesFollowStatusOrderAndKeepSubtasksOffTheBoard() async {
        let model = ProjectModel(client: stub(), projectId: "p-app")
        await model.start()
        XCTAssertEqual(model.lanes.map(\.status.label), ["Todo", "In progress", "In review", "Done"])
        XCTAssertEqual(model.lanes[1].tasks.map(\.id), ["t1"], "the subtask t6 is not a card")
        XCTAssertEqual(model.treeRows.map(\.id).prefix(3), ["t2", "t3", "t1"])
        XCTAssertEqual(model.treeRows.first { $0.id == "t6" }?.depth, 1)
        model.stop()
    }

    func testAMoveShowsAtOnceAndARefusalPutsTheCardBackWithAMessage() async {
        let client = stub()
        let model = ProjectModel(client: client, projectId: "p-app")
        await model.start()
        await model.move("t2", to: "s-doing")
        XCTAssertEqual(model.tasks.first { $0.id == "t2" }?.statusId, "s-doing")

        client.failNext = .rejected(status: 409, code: "conflict")
        await model.move("t2", to: "s-done")
        XCTAssertEqual(model.tasks.first { $0.id == "t2" }?.statusId, "s-doing", "the card goes back")
        XCTAssertNotNil(model.toast, "the refusal is said (never silent)")
        model.stop()
    }

    func testARefusedMovePutsBackOnlyItsCardAndKeepsNewerTasks() async {
        let client = stub()
        let model = ProjectModel(client: client, projectId: "p-app")
        await model.start()
        let before = model.tasks.first { $0.id == "t2" }
        // A colleague's task arrives by a realtime reload while the move is in flight.
        var fresh = client.tasksById["t3"]!
        fresh = TaskRow(
            id: "t-new", projectId: "p-app", key: "APP-99", title: "Colleague's task", statusId: fresh.statusId,
            parentTaskId: nil, depth: 0, childCount: 0, position: 99, assignee: nil, dueDate: nil, priority: .normal,
            release: nil, blocked: false, labels: [], checklist: nil, threadId: nil, updatedAt: nil)
        client.duringMove = { [weak model] in
            client.tasksById["t-new"] = fresh
            await model?.reload()
        }
        client.failNext = .rejected(status: 409, code: "conflict")
        await model.move("t2", to: "s-done")
        XCTAssertEqual(model.tasks.first { $0.id == "t2" }?.statusId, before?.statusId, "the card goes back")
        XCTAssertTrue(model.tasks.contains { $0.id == "t-new" }, "the colleague's task stays")
        model.stop()
    }

    func testAProjectThatBecomesGoneShowsItCannotBeOpened() async {
        let client = stub()
        let model = ProjectModel(client: client, projectId: "p-app")
        await model.start()
        XCTAssertNotNil(model.project)
        client.projectsById["p-app"] = nil
        await model.reload()
        XCTAssertNil(model.project, "the last board is not shown any more")
        XCTAssertTrue(model.tasks.isEmpty)
        XCTAssertEqual(model.failure, .rejected(status: 404, code: "not_found"))
        model.stop()
    }

    func testAnArchivedProjectOffersNoEdits() async {
        let model = ProjectModel(client: stub(), projectId: "p-old")
        await model.start()
        XCTAssertFalse(model.canEdit)
        XCTAssertNotNil(model.project?.archived == true ? model.project : nil)
        model.stop()
    }

    func testADealMoveOffersUndoAndALostStageAsksTheReasonFirst() async {
        let client = stub()
        let model = ProjectModel(client: client, projectId: "p-sales")
        await model.start()
        XCTAssertNotNil(model.deals)
        model.requestDealMove("d1", to: "d-lost")
        XCTAssertEqual(model.askLostReason?.taskId, "d1", "lost asks why first")
        await model.moveDeal("d1", to: "d-lost", lostReason: "Budget")
        XCTAssertTrue(client.writes.contains("setLostReason"))
        XCTAssertNotNil(model.lastDealMove)
        await model.undoDealMove()
        XCTAssertEqual(client.tasksById["d1"]?.statusId, "d-lead", "Undo puts it back")
        model.stop()
    }

    func testDealUndoExpiresAndEndsOnceSomeoneElseMovesTheDeal() async {
        let client = stub()
        let model = ProjectModel(client: client, projectId: "p-sales")
        model.undoWindow = .milliseconds(100)
        await model.start()
        await model.moveDeal("d1", to: "d-proposal", lostReason: nil)
        XCTAssertNotNil(model.lastDealMove)
        try? await Task.sleep(for: .milliseconds(400))
        XCTAssertNil(model.lastDealMove, "Undo lasts as long as its message")

        model.undoWindow = .seconds(60)
        await model.moveDeal("d1", to: "d-lead", lostReason: nil)
        XCTAssertNotNil(model.lastDealMove)
        // A colleague moves it to Won: Undo must not move the won deal back.
        client.tasksById["d1"]?.statusId = "d-won"
        await model.loadDeals()
        XCTAssertNil(model.lastDealMove)
        model.stop()
    }

    func testALostReasonTheServerDidNotKeepIsNeverSaidSaved() async {
        let client = stub()
        client.lostReasonAnswer = .notSaved
        let model = ProjectModel(client: client, projectId: "p-sales")
        await model.start()
        await model.moveDeal("d1", to: "d-lost", lostReason: "Went with a cheaper competitor")
        XCTAssertEqual(model.toast?.text, String(localized: "projects.deals.lostReasonFailed"))
        model.stop()
    }

    // ---- task ----------------------------------------------------------------------

    func testOfflineWritesAreRefusedWithAMessageAndNothingIsSent() async {
        let client = stub()
        let model = TaskModel(client: client, projectId: "p-app", taskId: "t1")
        await model.start()
        model.isOffline = true
        await model.update(TaskPatch(blocked: true))
        XCTAssertTrue(client.writes.isEmpty, "nothing queued or sent")
        XCTAssertNotNil(model.toast)
        model.stop()
    }

    func testALinkFindsTheTasksProjectAndANotFoundIsSaid() async {
        let model = TaskModel(client: stub(), projectId: nil, taskId: "t4")
        await model.start()
        XCTAssertEqual(model.projectId, "p-app")
        XCTAssertEqual(model.task?.createdByAgent, "Elodie Vasseur's agent")
        model.stop()

        let missing = TaskModel(client: stub(), projectId: "p-app", taskId: "nope")
        await missing.start()
        XCTAssertTrue(missing.isNotFound)
        missing.stop()
    }

    func testFailNeedsItsNoteAndOtherStatesSaveAtOnce() async {
        let client = stub()
        let model = TaskModel(client: client, projectId: "p-app", taskId: "t1")
        await model.start()
        await model.set("c3", level: "l-qa", state: .fail, note: "  ")
        XCTAssertFalse(client.writes.contains("setValidation"), "Fail without a note is not sent")
        await model.set("c3", level: "l-qa", state: .fail, note: "Crashes on build 412")
        XCTAssertEqual(model.checklist?.items.first { $0.id == "c3" }?.validations["l-qa"]?.state, .fail)
        XCTAssertEqual(model.checklist?.summary.failing, 2)
        model.stop()
    }

    func testTheNewItemAndTheFailNoteAreKeptUntilTheServerTookThem() async {
        let client = stub()
        let model = TaskModel(client: client, projectId: "p-app", taskId: "t1")
        await model.start()
        client.failNext = .server
        let refused = await model.addItem("Check the invoice VAT")
        XCTAssertFalse(refused, "a refusal keeps the text")
        let added = await model.addItem("Check the invoice VAT")
        XCTAssertTrue(added)
        client.failNext = .offline
        let failRefused = await model.set("c3", level: "l-qa", state: .fail, note: "Wrong rate on line 3")
        XCTAssertFalse(failRefused, "the Fail note stays open")
        model.stop()
    }

    func testAgentAuthoredHistoryReadsAsTheAgentNeverTheHuman() {
        let line = TransitionActor.agent(name: "Amina Cherif's agent").display
        XCTAssertNotEqual(line, "Amina Cherif")
        XCTAssertTrue(line.contains("Amina Cherif"))
        XCTAssertEqual(TransitionActor.routine.display, String(localized: "projects.statusHistory.byRoutine"))
    }

    // ---- capacity, dated hours ---------------------------------------------------------

    func testACapacityMoveSaysWhoWasToldAndUndoesBack() async {
        let client = stub()
        let model = CapacityModel(client: client)
        await model.load()
        let task = model.week!.people[0].tasks[0]
        await model.move(task, to: CapacityCandidate(id: "u-tobias", name: "Tobias Braun", freeMinutes: 600))
        XCTAssertTrue(model.toast?.text.contains("Tobias Braun") ?? false)
        XCTAssertEqual(client.capacityOwner[task.id], "u-tobias")
        await model.undo()
        XCTAssertEqual(client.capacityOwner[task.id], "u-amina")
    }

    func testCapacityWithNoProjectUsingTimeAndBudgetsIsTheOffStateNotAFailure() async {
        let client = stub()
        client.capacityFailure = .rejected(status: 409, code: "feature_off")
        let model = CapacityModel(client: client)
        await model.load()
        XCTAssertTrue(model.off)
        XCTAssertNil(model.failure)
        XCTAssertNotEqual(String(localized: "projects.capacity.offTitle"), "projects.capacity.offTitle")
        client.capacityFailure = .server
        await model.load()
        XCTAssertFalse(model.off)
        XCTAssertEqual(model.failure, .server)
    }

    func testMonthKeysAreGregorianWhateverTheDeviceCalendar() {
        var buddhist = Calendar(identifier: .buddhist)
        buddhist.timeZone = TimeZone(identifier: "UTC")!
        let now = ISO8601DateFormatter().date(from: "2026-12-15T12:00:00Z")!
        let model = TimesheetModel(client: stub(), projectId: "p-app", now: now, calendar: buddhist)
        XCTAssertEqual(model.monthKey, "2026-12", "never the Buddhist year 2569")
        var japanese = Calendar(identifier: .japanese)
        japanese.timeZone = TimeZone(identifier: "UTC")!
        XCTAssertEqual(TimesheetModel(client: stub(), projectId: "p-app", now: now, calendar: japanese).monthKey, "2026-12")
    }

    /// A refused sheet says why, in words (the P8 walk: a workspace with time and budgets off read
    /// "Could not load the dated sheet"); a plain failure keeps Retry.
    func testARefusedSheetSaysWhy() {
        XCTAssertEqual(TimesheetModel.noSheetKey(.rejected(status: 409, code: "feature_off")), "projects.timesheet.planningOff")
        XCTAssertEqual(TimesheetModel.noSheetKey(.rejected(status: 409, code: "planning_off")), "projects.timesheet.planningOff")
        XCTAssertEqual(TimesheetModel.noSheetKey(.rejected(status: 409, code: "dated_hours_off")), "projects.timesheet.datedOff")
        XCTAssertEqual(TimesheetModel.noSheetKey(.rejected(status: 403, code: "not_allowed")), "projects.timesheet.noAccess")
        XCTAssertNil(TimesheetModel.noSheetKey(.rejected(status: 500, code: nil)))
        XCTAssertNil(TimesheetModel.noSheetKey(nil))
    }

    func testAPartialMonthAsksBeforeExporting() async {
        let model = TimesheetModel(client: stub(), projectId: "p-app")
        await model.load()
        await model.export(.csv)
        XCTAssertEqual(model.askPartial, .csv)
        XCTAssertNil(model.exported)
        await model.export(.csv, confirmed: true)
        XCTAssertNotNil(model.exported)
    }

    // ---- links ---------------------------------------------------------------------

    func testProjectLinksOpenUnderWorkWithTheHomeUnderneath() {
        let route = CoreRouting.route(link: "liaison://attention/projects/task/t1", current: nil, signedIn: [])
        guard case .open(_, let tab, let path, _) = route else { return XCTFail("\(route)") }
        XCTAssertEqual(tab, .work)
        XCTAssertEqual(path, [.projects, .task(projectId: nil, taskId: "t1")])
    }
}
