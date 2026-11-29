// SPDX-License-Identifier: FSL-1.1-ALv2
import UserNotifications
import os

/// The notification service extension (S18): iOS hands it every alert push carrying
/// `mutable-content: 1` before it is shown, whether the app runs or not.
///
/// It does two things, in plain Swift with no link to the shared core (a test asserts it):
/// a redacted push (the sender's constant alert) gets this app's own copy for its kind,
/// in the person's language; and it posts the `received` receipt to the payload's server,
/// signed with the receipt-only credential the app stored for that origin in the shared
/// keychain group (ReceiptStore). A post that cannot land is queued in the App Group and
/// the app sends it later. It never sees a session token: the app's tokens live in a
/// keychain group this target's entitlements do not name.
final class NotificationService: UNNotificationServiceExtension, @unchecked Sendable {
    private static let log = Logger(subsystem: "sh.liaison.mobile.nse", category: "nse")

    private let receipts = ReceiptStore.device()
    private let lock = NSLock()
    private var contentHandler: ((UNNotificationContent) -> Void)?
    private var bestAttempt: UNMutableNotificationContent?
    private var pendingReceipt: (origin: String, notificationId: String)?

    override func didReceive(_ request: UNNotificationRequest,
                             withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            contentHandler(request.content)
            return
        }
        let userInfo = request.content.userInfo
        let alert = PushContent.alert(
            title: content.title, body: content.body, category: content.categoryIdentifier, userInfo: userInfo
        ) { key in Bundle.main.localizedString(forKey: key, value: nil, table: nil) }
        content.title = alert.title
        content.body = alert.body
        lock.lock()
        self.contentHandler = contentHandler
        bestAttempt = content
        lock.unlock()

        guard let target = PushContent.receiptTarget(userInfo) else {
            deliver()
            return
        }
        lock.lock()
        pendingReceipt = target
        lock.unlock()
        let receipts = self.receipts
        receipts.post(origin: target.origin, notificationId: target.notificationId, outcome: "received", appState: "nse") {
            [weak self] result in
            guard let self else { return }
            self.lock.lock()
            let stillPending = self.pendingReceipt != nil
            self.pendingReceipt = nil
            self.lock.unlock()
            if result == .retry, stillPending {
                receipts.enqueue(origin: target.origin, notificationId: target.notificationId, outcome: "received", appState: "nse")
            }
            Self.log.notice("nse receipt \(String(describing: result), privacy: .public)")
            self.deliver()
        }
    }

    /// The system's time is up: show what we have, queue a receipt still in flight.
    override func serviceExtensionTimeWillExpire() {
        lock.lock()
        let pending = pendingReceipt
        pendingReceipt = nil
        lock.unlock()
        if let pending {
            receipts.enqueue(origin: pending.origin, notificationId: pending.notificationId, outcome: "received", appState: "nse")
        }
        deliver()
    }

    /// Hands the content to the system, once.
    private func deliver() {
        lock.lock()
        let handler = contentHandler
        contentHandler = nil
        let content = bestAttempt
        lock.unlock()
        if let handler, let content { handler(content) }
    }
}
