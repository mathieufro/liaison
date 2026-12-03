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
