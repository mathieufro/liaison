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
