// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest
@preconcurrency import LiaisonCore
@testable import Liaison

/// The statuses page's model over the stand-in (routes and order: core ProjectSettingsTest).
@MainActor
final class ProjectStatusesModelTests: XCTestCase {
    func testAddRenameDoneAndMoveKeepTheBoardOrder() async {
        let service = StubProjectSettingsService()
        let model = ProjectStatusesModel(service: service, projectId: "p1") { false }
        await model.load()
        XCTAssertEqual(model.statuses.map(\.id), ["todo", "doing", "done"])
        let added = await model.add("  Review ")
        XCTAssertTrue(added)
        XCTAssertEqual(model.statuses.last?.label, "Review")
        await model.relabel(model.statuses[1], "In progress")
        XCTAssertEqual(model.statuses[1].label, "In progress")
        await model.setTerminal(model.statuses[1], true)
        XCTAssertTrue(model.statuses[1].terminal)
        await model.move(model.statuses[0], by: -1)
        XCTAssertFalse(service.calls.contains("move"), "the first status cannot move up: nothing is sent")
        await model.move(model.statuses[0], by: 1)
        XCTAssertEqual(model.statuses.map(\.id).prefix(2), ["doing", "todo"])
    }

    func testAStatusStillInUseMovesItsTasksThenGoes() async {
        let service = StubProjectSettingsService()
        let model = ProjectStatusesModel(service: service, projectId: "p1") { false }
        await model.load()
        await model.delete(model.statuses[1])
        XCTAssertEqual(model.inUse?.targets.map(\.id), ["todo", "done"])
        await model.moveTasksAndDelete(to: model.inUse!.targets[1])
        XCTAssertNil(model.inUse)
        XCTAssertEqual(model.statuses.map(\.id), ["todo", "done"])
    }

    func testOfflineRefusesWrites() async {
        let service = StubProjectSettingsService()
        let model = ProjectStatusesModel(service: service, projectId: "p1") { true }
        await model.load()
        let added = await model.add("Review")
        XCTAssertFalse(added)
        XCTAssertNotNil(model.error)
        XCTAssertFalse(service.calls.contains("add"))
    }
}
