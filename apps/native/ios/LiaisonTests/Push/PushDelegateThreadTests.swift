// SPDX-License-Identifier: FSL-1.1-ALv2
import UserNotifications
import XCTest

@testable import Liaison

/// The notification centre delegate answers iOS on the main thread. iOS calls the async
/// delegate forms' completion from the cooperative pool, and UIKit aborts the app on a
/// notification tap when that completion is not on the main thread, so the delegate uses the
/// completion-handler forms and hands every answer back through `answerOnMain`.
final class PushDelegateThreadTests: XCTestCase {
    func testAnAnswerAskedForOffTheMainThreadComesBackOnIt() async {
        let answered = expectation(description: "answered")
        DispatchQueue.global(qos: .userInitiated).async {
            XCTAssertFalse(Thread.isMainThread)
            AppDelegate.answerOnMain({ 42 }) { value in
                XCTAssertEqual(value, 42)
                XCTAssertTrue(Thread.isMainThread, "the completion iOS hands the delegate must run on the main thread")
                answered.fulfill()
            }
        }
        await fulfillment(of: [answered], timeout: 5)
    }

    func testTheDelegateUsesTheCompletionHandlerForms() {
        let delegate = AppDelegate()
        let willPresent = #selector(
            AppDelegate.userNotificationCenter(_:willPresent:withCompletionHandler:) as
                (AppDelegate) -> (UNUserNotificationCenter, UNNotification, @escaping @Sendable (UNNotificationPresentationOptions) -> Void) -> Void)
        let didReceive = #selector(
            AppDelegate.userNotificationCenter(_:didReceive:withCompletionHandler:) as
                (AppDelegate) -> (UNUserNotificationCenter, UNNotificationResponse, @escaping @Sendable () -> Void) -> Void)
        XCTAssertTrue(delegate.responds(to: willPresent))
        XCTAssertTrue(delegate.responds(to: didReceive))
    }
}
