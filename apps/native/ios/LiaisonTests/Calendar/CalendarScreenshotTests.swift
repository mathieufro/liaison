// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import XCTest

@testable import Liaison

/// The calendar's snapshots: the phone agenda, the iPad month and week grids, an event, the
/// editor, the accounts screen and Home's Today, light and dark, default text size and AX5.
/// The zone and the clock are pinned (Europe/Paris, Tuesday 20 October 2026 10:00), so they
/// render the same on any machine. Each render must not be blank; with
/// LIAISON_KIT_SNAPSHOT_DIR set (TEST_RUNNER_LIAISON_KIT_SNAPSHOT_DIR on the xcodebuild line)
/// they are written as PNGs for review.
@MainActor
final class CalendarScreenshotTests: XCTestCase {
    nonisolated private static let phone = CGSize(width: 402, height: 874)
    nonisolated private static let pad = CGSize(width: 1180, height: 820)

    private func stub() -> StubCalendarClient {
        StubCalendarClient(calendar: CalendarModelTests.paris, anchor: CalendarModelTests.now)
    }

    private func home(_ mode: CalendarMode, _ client: StubCalendarClient? = nil) async -> some View {
        let model = CalendarModel(
            client: client ?? stub(), mode: mode, isOffline: false, calendar: CalendarModelTests.paris, now: { CalendarModelTests.now })
        await model.load()
        return NavigationStack { CalendarHomeScreen(model: model) }
            .environment(\.horizontalSizeClass, mode == .agenda ? .compact : .regular)
    }

    private func shots() async -> [(String, AnyView, CGSize)] {
        var out: [(String, AnyView, CGSize)] = []
        out.append(("calendar-agenda", AnyView(await home(.agenda)), Self.phone))
        let empty = stub()
        empty.empty = true
        out.append(("calendar-agenda-empty", AnyView(await home(.agenda, empty)), Self.phone))
        let none = stub()
        none.noAccount = true
        out.append(("calendar-connect", AnyView(await home(.agenda, none)), Self.phone))
        out.append(("calendar-month-ipad", AnyView(await home(.month)), Self.pad))
        out.append(("calendar-week-ipad", AnyView(await home(.week)), Self.pad))

        let series = EventModel(
            client: stub(), linkId: "ev-standup~20261020T073000Z", isOffline: false, calendar: CalendarModelTests.paris)
        await series.load()
        out.append(("calendar-event-series", AnyView(NavigationStack { EventScreen(model: series) }), Self.phone))
        let invite = EventModel(client: stub(), linkId: "ev-invite", isOffline: false, calendar: CalendarModelTests.paris)
        await invite.load()
        out.append(("calendar-event-invite", AnyView(NavigationStack { EventScreen(model: invite) }), Self.phone))

        let editor = EventEditorModel(
            client: stub(), linkId: nil, isOffline: false, calendar: CalendarModelTests.paris, now: { CalendarModelTests.now })
        editor.title = "Supplier call"
        editor.repeatRule = RepeatDraft(freq: .weekly, interval: 1, byDay: ["TU"], end: .count(6))
        editor.addAttendees("amina@resonantaudiolabs.example")
        out.append(("calendar-editor-new", AnyView(NavigationStack { EventEditorScreen(model: editor) }), Self.phone))

        let settings = CalendarSettingsModel(client: stub(), isOffline: false)
        await settings.load()
        out.append(("calendar-settings", AnyView(NavigationStack { CalendarSettingsScreen(model: settings) }), Self.phone))

        let today = HomeTodayModel(client: stub(), calendar: CalendarModelTests.paris, now: { CalendarModelTests.now })
        await today.load()
        out.append(("home-today", AnyView(List { HomeTodaySection(model: today) }.listStyle(.insetGrouped)), Self.phone))
        return out
    }

    func testCalendarSnapshots() async throws {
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

    /// The agenda's rows and headers are not clipped at AX5 (titles wrap, nothing cut).
    func testAgendaRowsWrapAtAccessibilitySizes() async {
        let model = CalendarModel(
            client: stub(), mode: .agenda, isOffline: false, calendar: CalendarModelTests.paris, now: { CalendarModelTests.now })
        await model.load()
        let occurrence = model.visibleOccurrences.first { $0.eventId == "ev-review" }!
        for config in RenderConfig.all {
            guard let result = RenderHarness.render(AgendaRow(model: model, occurrence: occurrence), config: config) else {
                return XCTFail("no render")
            }
            RenderHarness.assertNoClipping(result, "agenda-row", config)
        }
    }
}
