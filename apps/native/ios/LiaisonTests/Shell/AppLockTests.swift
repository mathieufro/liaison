// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// S19: the app lock's state machine. The cover draws in its own window (LockWindow) from
/// `coverVisible`, so these states are what every surface, sheets and dialogs included, sits
/// under.
@MainActor
final class AppLockTests: XCTestCase {
    private var defaults: UserDefaults!
    private var auth: FakeAuthenticator!

    override func setUp() async throws {
        defaults = freshDefaults()
        auth = FakeAuthenticator()
    }

    private func enabledLock() async -> AppLock {
        let lock = AppLock(defaults: defaults, authenticator: auth)
        await lock.setEnabled(true)
        XCTAssertTrue(lock.isEnabled)
        return lock
    }

    func testTheCoverGoesUpAsSoonAsTheAppResignsActiveForTheSwitcherSnapshot() async {
        let lock = await enabledLock()
        XCTAssertFalse(lock.coverVisible)
        await lock.activityChanged(.inactive)
        XCTAssertTrue(lock.coverVisible, "the app switcher's snapshot shows the cover")
        XCTAssertFalse(lock.isLocked, "a glance at Control Center does not lock")
        await lock.activityChanged(.active)
        XCTAssertFalse(lock.coverVisible)
    }

    func testBackgroundLocksAndTheNextActivationAsksOnce() async {
        let lock = await enabledLock()
        let asked = auth.asked
        await lock.activityChanged(.inactive)
        await lock.activityChanged(.background)
        XCTAssertTrue(lock.isLocked)
        XCTAssertTrue(lock.coverVisible)
        auth.answer = true
        await lock.activityChanged(.active)
        XCTAssertEqual(auth.asked, asked + 1)
        XCTAssertFalse(lock.isLocked)
        XCTAssertFalse(lock.coverVisible)
    }

    func testACancelledFaceIDDoesNotAskAgainInALoop() async {
        let lock = await enabledLock()
        await lock.activityChanged(.background)
        auth.answer = false
        await lock.activityChanged(.active)
        let asked = auth.asked
        // The Face ID sheet itself deactivates and reactivates the app.
        await lock.activityChanged(.inactive)
        await lock.activityChanged(.active)
        XCTAssertEqual(auth.asked, asked, "no second prompt by itself")
        XCTAssertTrue(lock.isLocked)
        XCTAssertTrue(lock.failed)
        XCTAssertTrue(lock.coverVisible)
        auth.answer = true
        await lock.unlock()
        XCTAssertFalse(lock.coverVisible, "the cover's Unlock button asks")
    }

    func testAColdStartWithTheLockOnIsCoveredAndAsksAtActivation() async {
        defaults.set(true, forKey: AppLock.enabledKey)
        let lock = AppLock(defaults: defaults, authenticator: auth)
        XCTAssertTrue(lock.coverVisible)
        auth.answer = true
        await lock.activityChanged(.active)
        XCTAssertEqual(auth.asked, 1)
        XCTAssertFalse(lock.coverVisible)
    }

    func testWithTheLockOffNothingIsEverCovered() async {
        let lock = AppLock(defaults: defaults, authenticator: auth)
        for activity in [AppLock.Activity.inactive, .background, .active] {
            await lock.activityChanged(activity)
            XCTAssertFalse(lock.coverVisible)
        }
        XCTAssertEqual(auth.asked, 0)
    }

    // ---- iPad: one lock, several scenes (P2F-7) ----------------------------------------

    func testSendingOneWindowAwayDoesNotLockTheWindowStillInUse() async {
        let lock = await enabledLock()
        let (a, b): (AnyHashable, AnyHashable) = ("a", "b")
        await lock.activityChanged(.active, scene: a)
        await lock.activityChanged(.active, scene: b)
        let asked = auth.asked
        await lock.activityChanged(.inactive, scene: b)
        await lock.activityChanged(.background, scene: b)
        XCTAssertFalse(lock.isLocked, "a window is still in front")
        XCTAssertTrue(lock.coverVisible(in: b), "the window sent away is covered in the switcher")
        XCTAssertFalse(lock.coverVisible(in: a), "the window in use stays usable, with no prompt needed")
        XCTAssertEqual(lock.activity, .active)
        XCTAssertEqual(auth.asked, asked)
        await lock.activityChanged(.active, scene: b)
        XCTAssertFalse(lock.coverVisible(in: b))
    }

    func testOnceEveryWindowIsAwayTheFirstBackAsksOnce() async {
        let lock = await enabledLock()
        let (a, b): (AnyHashable, AnyHashable) = ("a", "b")
        await lock.activityChanged(.active, scene: a)
        await lock.activityChanged(.active, scene: b)
        await lock.activityChanged(.background, scene: a)
        await lock.activityChanged(.background, scene: b)
        XCTAssertTrue(lock.isLocked)
        XCTAssertTrue(lock.coverVisible(in: a))
        XCTAssertTrue(lock.coverVisible(in: b))
        let asked = auth.asked
        auth.answer = true
        await lock.activityChanged(.active, scene: b)
        XCTAssertEqual(auth.asked, asked + 1, "the window that came back asks at once")
        XCTAssertFalse(lock.isLocked)
        XCTAssertFalse(lock.coverVisible(in: b))
        XCTAssertTrue(lock.coverVisible(in: a), "the other window, still away, keeps its cover")
        await lock.activityChanged(.active, scene: a)
        XCTAssertEqual(auth.asked, asked + 1, "one unlock covers every window")
        XCTAssertFalse(lock.coverVisible(in: a))
    }

    func testAClosedWindowNoLongerKeepsTheAppActive() async {
        let lock = await enabledLock()
        let (a, b): (AnyHashable, AnyHashable) = ("a", "b")
        await lock.activityChanged(.background, scene: a)
        await lock.activityChanged(.active, scene: b)
        XCTAssertFalse(lock.isLocked)
        lock.sceneDisconnected(b)
        XCTAssertEqual(lock.activity, .background)
        await lock.activityChanged(.background, scene: a)
        XCTAssertTrue(lock.isLocked, "the last window away locks")
    }

    func testANewWindowFollowsTheAppUntilItReports() async {
        let lock = await enabledLock()
        await lock.activityChanged(.active, scene: "a")
        XCTAssertFalse(lock.coverVisible(in: "new"))
        await lock.activityChanged(.background, scene: "a")
        XCTAssertTrue(lock.coverVisible(in: "new"), "a window connecting while locked is covered")
    }

    func testTheCoverWindowSitsAboveAlerts() {
        XCTAssertGreaterThan(LockWindow.level, UIWindow.Level.alert, "sheets, alerts and dialogs draw below it")
    }
}
