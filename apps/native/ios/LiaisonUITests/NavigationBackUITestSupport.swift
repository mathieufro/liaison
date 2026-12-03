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
        for x in [0.2, 0.75] as [CGFloat] {
            coordinate(withNormalizedOffset: CGVector(dx: x, dy: from))
                .press(forDuration: 0.05, thenDragTo: coordinate(withNormalizedOffset: CGVector(dx: x, dy: to)))
        }
    }
}

extension XCUIElement {
    /// Puts the caret in a text field with a touch at its centre, as a finger does, and waits for
    /// the field to hold the keyboard focus. On iPad, XCUITest's element tap (`tap()`) on the
    /// thread composer's field in the Threads split never gives it the focus (measured
    /// 2026-12-03: 0 of 9 element taps, at 0 to 5 s after it appeared, any delay; 10 of 10
    /// coordinate taps at the same points, the software keyboard up), so `typeText` failed with
    /// "no keyboard focus" while a person's tap works. iPhone takes either.
    func focusByTouch(file: StaticString = #filePath, line: UInt = #line) {
        coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let focused = NSPredicate(format: "hasKeyboardFocus == true")
        let wait = XCTNSPredicateExpectation(predicate: focused, object: self)
        XCTAssertEqual(XCTWaiter().wait(for: [wait], timeout: 5), .completed, "the field takes the keyboard focus", file: file, line: line)
    }
}
