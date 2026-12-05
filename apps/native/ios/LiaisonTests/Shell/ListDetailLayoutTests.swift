// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import XCTest

@testable import Liaison

/// Work and You on iPad: both columns read from the tab's one path, and every write (the
/// list's stack, the detail's stack, a row's selection, a link) keeps the compact stack's path.
@MainActor
final class ListDetailLayoutTests: XCTestCase {
    private typealias L = ListDetailLayout

    func testAnAppListSitsBesideTheItemItOpened() {
        let c = L.columns(of: [.ticketsInbox, .ticket(id: "t1"), .approval(id: "a1")])
        XCTAssertEqual(c.list, [.ticketsInbox])
        XCTAssertEqual(c.detail, .ticket(id: "t1"))
        XCTAssertEqual(c.detailPath, [.approval(id: "a1")])
        XCTAssertEqual(L.columns(of: [.mail]), .init(list: [.mail], detail: nil, detailPath: []), "a list alone: Choose an item")
        // Contacts opens Companies as a list: both stay in the list column, the company beside them.
        XCTAssertEqual(
            L.columns(of: [.contactsList, .companiesList, .company(id: "c1")]),
            .init(list: [.contactsList, .companiesList], detail: .company(id: "c1"), detailPath: []))
        XCTAssertEqual(L.path(afterList: [.contactsList], current: [.contactsList, .companiesList, .company(id: "c1")]), [.contactsList])
    }

    func testAnAppThatIsNotAListOpensInTheDetailBesideTheMenu() {
        XCTAssertEqual(L.columns(of: [.calendar, .calendarEvent(id: "e1")]), .init(list: [], detail: .calendar, detailPath: [.calendarEvent(id: "e1")]))
        XCTAssertEqual(L.columns(of: [.agent(handle: "self", tab: nil)]).detail, .agent(handle: "self", tab: nil))
        XCTAssertEqual(L.columns(of: []), .init(list: [], detail: nil, detailPath: []))
    }

    func testAnAppThatIsNotAListTakesTheWholeWidthAndAListSitsBesideItsItem() {
        XCTAssertEqual(L.visibility(of: L.columns(of: [.calendar])), .detailOnly, "the month grid keeps its width")
        XCTAssertEqual(L.visibility(of: L.columns(of: [.agent(handle: "self", tab: nil), .agentsDirectory])), .detailOnly)
        XCTAssertEqual(L.visibility(of: L.columns(of: [])), .all, "the menu")
        XCTAssertEqual(L.visibility(of: L.columns(of: [.mail])), .all)
        XCTAssertEqual(L.visibility(of: L.columns(of: [.ticketsInbox, .ticket(id: "t")])), .all)
        XCTAssertEqual(L.visibility(of: L.columns(of: [.youPage(.security)])), .all, "You's page sits beside its menu")
        XCTAssertEqual(L.columns(of: [.youPage(.appSettings)]).detail, .youPage(.appSettings), "a path value: the next row replaces it")
    }

    func testEveryWorkAndYouIndexIsAList() {
        for d: AppDestination in [.ticketsInbox, .mail, .projects, .dashboards, .knowledgeHome, .contactsList, .sessionsList, .adminIndex, .connectionsIndex, .appsIndex] {
            XCTAssertTrue(L.isList(d), "\(d)")
        }
        for d: AppDestination in [.calendar, .ticket(id: "t"), .project(id: "p"), .dashboard(id: "d", rangeQuery: nil), .admin(section: "users", itemId: nil)] {
            XCTAssertFalse(L.isList(d), "\(d)")
        }
    }

    func testARowTheListPushesReplacesTheDetail() {
        let current: [AppDestination] = [.ticketsInbox, .ticket(id: "t1"), .approval(id: "a1")]
        // NavigationLink(value:) in the list column writes the list stack plus the row.
        XCTAssertEqual(L.path(afterList: [.ticketsInbox, .ticket(id: "t2")], current: current), [.ticketsInbox, .ticket(id: "t2")])
        // Back to the menu leaves the app; the same stack written again changes nothing.
        XCTAssertEqual(L.path(afterList: [], current: current), [])
        XCTAssertEqual(L.path(afterList: [.ticketsInbox], current: current), current)
        // Another app from the menu replaces the whole tab.
        XCTAssertEqual(L.path(afterList: [.mail], current: current), [.mail])
    }

    func testTheDetailStackPushesAndPopsUnderItsItem() {
        let current: [AppDestination] = [.projects, .project(id: "p1")]
        XCTAssertEqual(L.path(afterDetail: [.task(projectId: "p1", taskId: "k1")], current: current), [.projects, .project(id: "p1"), .task(projectId: "p1", taskId: "k1")])
        XCTAssertEqual(L.path(afterDetail: [], current: current + [.task(projectId: "p1", taskId: "k1")]), current)
        XCTAssertEqual(L.path(afterDetail: [.calendarEvent(id: "x")], current: [.mail]), [.mail], "no item: nothing to push under")
    }

    func testSelectingFromAListReplacesWhatItOpenedAndIsAPushOnAPhone() {
        // iPhone: the list is the top screen, so a selection is a push.
        XCTAssertEqual(L.select(.mailConversation(id: "c1"), in: .mail, path: [.mail]), [.mail, .mailConversation(id: "c1")])
        // iPad: a second conversation replaces the first instead of stacking on it.
        XCTAssertEqual(
            L.select(.mailConversation(id: "c2"), in: .mail, path: [.mail, .mailConversation(id: "c1")]),
            [.mail, .mailConversation(id: "c2")])
        // The menu (no source) starts the tab over; a source not on the path pushes.
        XCTAssertEqual(L.select(.ticketsInbox, in: nil, path: [.calendar, .calendarEvent(id: "e")]), [.ticketsInbox])
        XCTAssertEqual(L.select(.agent(handle: "a", tab: nil), in: .agentsDirectory, path: [.agent(handle: "self", tab: nil)]),
                       [.agent(handle: "self", tab: nil), .agent(handle: "a", tab: nil)])
        // A directory opened inside an agent's page: the pick goes above it, as a push.
        XCTAssertEqual(L.select(.agent(handle: "a", tab: nil), in: .agentsDirectory, path: [.agent(handle: "self", tab: nil), .agentsDirectory]),
                       [.agent(handle: "self", tab: nil), .agentsDirectory, .agent(handle: "a", tab: nil)])
    }

    func testALinkLandsInBothColumns() {
        let model = AppModel(servers: FakeServerStore(), cloud: FakeCloudSignIn())
        model.select(.ticketsInbox, in: nil, on: .work)
        model.select(.ticket(id: "t1"), in: .ticketsInbox, on: .work)
        model.select(.ticket(id: "t2"), in: .ticketsInbox, on: .work)
        XCTAssertEqual(model.path(for: .work), [.ticketsInbox, .ticket(id: "t2")])
        let c = L.columns(of: model.path(for: .work))
        XCTAssertEqual(c.list, [.ticketsInbox])
        XCTAssertEqual(c.detail, .ticket(id: "t2"))
    }

    func testDashboardCellsSpanTracksAndGaps() {
        XCTAssertNil(DashGrid.width(span: 1, columns: 1, total: 500), "one column: full width")
        XCTAssertEqual(DashGrid.width(span: 1, columns: 2, total: 812), 400)
        XCTAssertEqual(DashGrid.width(span: 2, columns: 2, total: 812), 812)
        XCTAssertEqual(DashGrid.width(span: 2, columns: 3, total: 1224), 812)
    }
}
