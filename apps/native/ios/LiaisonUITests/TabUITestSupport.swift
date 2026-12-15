// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit
import XCTest

/// The signed-in shell's tabs, by the identifier and English title `ShellView` gives them.
enum MainTab: String, CaseIterable {
    case home, threads, work, search, you, approvals

    var id: String { "tab-\(rawValue)" }

    var label: String {
        switch self {
        case .home: "Home"
        case .threads: "Threads"
        case .work: "Work"
        case .search: "Search"
        case .you: "You"
        case .approvals: "Approvals"
        }
    }

    /// The tabs a phone shows: Approvals is a sidebar item on a regular width only.
    static var onThisDevice: [MainTab] {
        UIDevice.current.userInterfaceIdiom == .pad ? allCases : allCases.filter { $0 != .approvals }
    }
}

/// Tabs in tests that run on iPhone and iPad. A phone has its bottom tab bar; an iPad opens
/// on the sidebar (`.sidebarAdaptable`, placement `.sidebar`), where each tab is a row.
extension XCUIApplication {
    private func tabCandidates(_ tab: MainTab) -> [XCUIElement] {
        [
            tabBars.buttons[tab.label],
            tabBars.buttons[tab.id],
            descendants(matching: .any).matching(identifier: tab.id).firstMatch,
            // The sidebar's row by its title; never a navigation bar's Back titled "Work".
            cells.matching(NSPredicate(format: "label == %@", tab.label)).firstMatch,
        ]
    }

    /// The tab's item a person can tap: the tab bar's button or the sidebar's row. Waits up to
    /// `timeout` for one on screen; returns the first candidate (absent) when none shows.
    func tabItem(_ tab: MainTab, timeout: TimeInterval = 15) -> XCUIElement {
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            if let shown = tabCandidates(tab).first(where: { $0.exists && $0.isHittable }) { return shown }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        } while Date() < deadline
        return tabCandidates(tab)[0]
    }

    /// Taps the tab's item, failing the test when it never shows.
    func openTab(_ tab: MainTab, timeout: TimeInterval = 15, file: StaticString = #filePath, line: UInt = #line) {
        let item = tabItem(tab, timeout: timeout)
        XCTAssertTrue(item.exists && item.isHittable, "the \(tab.label) tab is reachable", file: file, line: line)
        item.tap()
    }

    /// Shows the iPad's sidebar from the top tab bar's sidebar button (portrait opens without it).
    func showSidebar(file: StaticString = #filePath, line: UInt = #line) {
        guard sidebarMaxX == nil else { return }
        // The bar's leading button; a split view's own "Hide Sidebar" (its list) is not it.
        let toggle = descendants(matching: .button)
            .matching(NSPredicate(format: "identifier == 'ToggleSidebar' OR (label CONTAINS[c] 'sidebar' AND NOT (label BEGINSWITH[c] 'hide'))"))
            .allElementsBoundByIndex.filter { $0.exists && $0.isHittable }.min { $0.frame.minY < $1.frame.minY }
        XCTAssertNotNil(toggle, "the tab bar shows the sidebar's button", file: file, line: line)
        toggle?.tap()
        let deadline = Date().addingTimeInterval(5)
        while sidebarMaxX == nil && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.25)) }
    }

    /// The sidebar's trailing edge when the iPad shows it (Home's and Threads' rows stacked in
    /// one column at the leading side), else nil.
    var sidebarMaxX: CGFloat? {
        guard UIDevice.current.userInterfaceIdiom == .pad else { return nil }
        let home = cells.matching(NSPredicate(format: "label == %@", MainTab.home.label)).firstMatch
        let threads = cells.matching(NSPredicate(format: "label == %@", MainTab.threads.label)).firstMatch
        guard home.exists, threads.exists, home.isHittable, threads.isHittable,
              abs(home.frame.minX - threads.frame.minX) < 1, threads.frame.minY > home.frame.maxY - 1,
              home.frame.maxX < frame.midX
        else { return nil }
        return home.frame.maxX
    }
}
