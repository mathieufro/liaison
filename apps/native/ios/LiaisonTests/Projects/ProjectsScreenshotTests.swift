// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import XCTest

@testable import Liaison

/// The projects snapshots: home, the phone board (status picker + lane), the iPad board, the
/// list, the deal board, a task with its checklist, capacity and dated hours, light and dark,
/// default text size and AX5. The stub's dates are fixed, so they render the same anywhere.
/// Each render must not be blank; with LIAISON_KIT_SNAPSHOT_DIR set they are written as PNGs.
@MainActor
final class ProjectsScreenshotTests: XCTestCase {
    nonisolated private static let phone = CGSize(width: 402, height: 874)
    nonisolated private static let pad = CGSize(width: 1180, height: 820)

    private func shots() async -> [(String, AnyView, CGSize)] {
        var out: [(String, AnyView, CGSize)] = []
        let home = ProjectsHomeModel(client: StubProjectsClient())
        await home.start()
        home.stop()
        out.append(("projects-home", AnyView(NavigationStack { ProjectsHomeScreen(model: home) }), Self.phone))

        let board = ProjectModel(client: StubProjectsClient(), projectId: "p-app")
        await board.start()
        board.stop()
        out.append(("project-board-phone", AnyView(NavigationStack { ProjectScreen(model: board) }
            .environment(\.horizontalSizeClass, .compact)), Self.phone))
        out.append(("project-board-ipad", AnyView(NavigationStack { ProjectScreen(model: board) }
            .environment(\.horizontalSizeClass, .regular)), Self.pad))

        let list = ProjectModel(client: StubProjectsClient(), projectId: "p-app")
        await list.start()
        list.stop()
        list.layout = .list
        out.append(("project-list", AnyView(NavigationStack { ProjectScreen(model: list) }), Self.phone))

        let deals = ProjectModel(client: StubProjectsClient(), projectId: "p-sales")
        await deals.start()
        deals.stop()
        out.append(("project-deals", AnyView(NavigationStack { ProjectScreen(model: deals) }
            .environment(\.horizontalSizeClass, .compact)), Self.phone))

        let task = TaskModel(client: StubProjectsClient(), projectId: "p-app", taskId: "t1")
        await task.start()
        task.stop()
        out.append(("task-detail", AnyView(NavigationStack { TaskScreen(model: task) }), Self.phone))

        let capacity = CapacityModel(client: StubProjectsClient())
        await capacity.load()
        out.append(("projects-capacity", AnyView(NavigationStack { CapacityList(model: capacity) }), Self.phone))

        let sheet = TimesheetModel(
            client: StubProjectsClient(), projectId: "p-app", now: Date(timeIntervalSince1970: 1_796_000_000),
            calendar: { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }())
        await sheet.load()
        out.append(("projects-timesheet", AnyView(NavigationStack { TimesheetList(model: sheet) }), Self.phone))
        return out
    }

    func testProjectsSnapshots() async throws {
        let dir = ProcessInfo.processInfo.environment["LIAISON_KIT_SNAPSHOT_DIR"]
        for (name, view, size) in await shots() {
            for config in RenderConfig.all {
                let image = CallScreenshotTests.render(view, config: config, size: size)
                XCTAssertGreaterThan(RenderHarness.distinctColors(image), 8, "\(name) [\(config)] looks blank")
                if let dir {
                    let png = try XCTUnwrap(image.pngData())
                    try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name)-\(config).png"))
                }
            }
        }
    }

    /// A board card is not clipped at AX5 (title and key wrap).
    func testCardsWrapAtAccessibilitySizes() {
        let row = StubProjectsClient().tasksById["t1"]!
        for config in RenderConfig.all {
            guard let result = RenderHarness.render(TaskCard(task: row, showChecklist: true), config: config) else {
                return XCTFail("no render")
            }
            RenderHarness.assertNoClipping(result, "task-card", config)
        }
    }
}
