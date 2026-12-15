// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit
import XCTest

/// Back in tests that run on iPhone and iPad. On iPad, Work and You show an app's list beside
/// the item it opened: the list column has its own Back (to the Work or You menu), and the
/// detail has one only when something is pushed above the item.
extension XCUIApplication {
    private var backButtons: [XCUIElement] {
        navigationBars.buttons.matching(identifier: "BackButton").allElementsBoundByIndex
            .filter { $0.exists && $0.isHittable }
            .sorted { $0.frame.minX < $1.frame.minX }
    }

    /// The innermost Back: the detail column's when it has one, else the only one on screen.
    func tapBack() {
        if let back = backButtons.last { back.tap() } else { navigationBars.buttons.element(boundBy: 0).tap() }
    }

    /// Back to the list an item was opened from. On iPad the list already sits beside the item,
    /// so only a screen pushed above the item is popped, never the list itself.
    func backToList() {
        guard UIDevice.current.userInterfaceIdiom == .pad else { return tapBack() }
        let menus: Set<String> = ["Work", "You"]
        if let back = backButtons.last, !menus.contains(back.label) { back.tap() }
    }

    /// Scrolls on iPad both columns (the list on the leading side, the item on the trailing
    /// side; a plain swipe lands in the middle, on the item only), on iPhone the screen.
    func swipeUpColumns() { swipeColumns(from: 0.75, to: 0.3) }

    func swipeDownColumns() { swipeColumns(from: 0.3, to: 0.75) }

    private func swipeColumns(from: CGFloat, to: CGFloat) {
        guard UIDevice.current.userInterfaceIdiom == .pad else { return from > to ? swipeUp() : swipeDown() }
        // The list column starts past the sidebar when it shows.
        let leading = sidebarMaxX.map { min(0.45, $0 / max(frame.width, 1) + 0.12) } ?? 0.2
        for x in [leading, 0.75] as [CGFloat] {
            coordinate(withNormalizedOffset: CGVector(dx: x, dy: from))
                .press(forDuration: 0.05, thenDragTo: coordinate(withNormalizedOffset: CGVector(dx: x, dy: to)))
        }
    }
}

extension XCUIElement {
    /// Taps a text field (XCUITest's element tap, at its hit point) and waits for the field to
    /// hold the keyboard focus, so `typeText` finds it. The thread composer's text view is only
    /// the middle line of its pill and ignored a touch near its edges, where XCUITest's hit point
    /// falls on iPad (P8-F42: 0 of 9 element taps took the focus); the composer's focus target
    /// now gives the field the focus from anywhere on its part of the pill.
    func takeFocus(file: StaticString = #filePath, line: UInt = #line) {
        tap()
        let focused = NSPredicate(format: "hasKeyboardFocus == true")
        let wait = XCTNSPredicateExpectation(predicate: focused, object: self)
        XCTAssertEqual(XCTWaiter().wait(for: [wait], timeout: 5), .completed, "the field takes the keyboard focus", file: file, line: line)
    }
}
