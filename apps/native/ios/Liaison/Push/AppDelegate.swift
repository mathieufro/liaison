// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit
import UserNotifications

/// The UIKit half of push: the APNs token callbacks and the notification centre delegate,
/// set at launch so a tap that launched the app is not lost. Everything goes through the
/// hub, which holds it until the app model is there.
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    let hub = PushHub()

    func application(
        _ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.setNotificationCategories(PushHub.categories)
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        MainActor.assumeIsolated { hub.didReceiveToken(deviceToken) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {}

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        let payload = PushPayload(userInfo: notification.request.content.userInfo)
        return await hub.present(payload)
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
    ) async {
        let payload = PushPayload(userInfo: response.notification.request.content.userInfo)
        await hub.tap(payload)
    }
}

/// Holds the pushes and tokens that arrive before the app model, then hands them over.
@MainActor
final class PushHub {
    /// One category per push kind (NATIVE_PUSH_CATEGORY); actions arrive with the screens.
    nonisolated static let categoryIdentifiers = [
        "liaison.mention", "liaison.dm", "liaison.approval", "liaison.attention", "liaison.node_session",
    ]

    nonisolated static var categories: Set<UNNotificationCategory> {
        Set(categoryIdentifiers.map { UNNotificationCategory(identifier: $0, actions: [], intentIdentifiers: [], options: []) })
    }

    private weak var model: AppModel?
    private var pendingTaps: [PushPayload] = []
    private var pendingToken: Data?
    private let receipts: ReceiptStore

    init(receipts: ReceiptStore = .device()) {
        self.receipts = receipts
    }

    func attach(_ model: AppModel) {
        self.model = model
        if let token = pendingToken {
            pendingToken = nil
            Task { await model.push.didReceiveToken(token) }
        }
        let taps = pendingTaps
        pendingTaps = []
        for tap in taps { model.openPush(tap.strings) }
    }

    func didReceiveToken(_ token: Data) {
        guard let model else {
            pendingToken = token
            return
        }
        Task { await model.push.didReceiveToken(token) }
    }

    /// A tap: the model routes it (the core Router), now or once it is there.
    func tap(_ payload: PushPayload) {
        guard let model else {
            pendingTaps.append(payload)
            return
        }
        model.openPush(payload.strings)
    }

    /// A push while the app is open: shown unless it is the conversation on screen; the
    /// receipt says what iOS was told; the badge follows the server's count.
    func present(_ payload: PushPayload) -> UNNotificationPresentationOptions {
        let decision = PushPresentation.decide(payload, onScreen: model?.conversationOnScreen)
        model?.push.applyBadge(payload.badge)
        if let target = PushContent.receiptTarget(payload.strings) {
            let receipts = self.receipts
            receipts.post(origin: target.origin, notificationId: target.notificationId, outcome: decision.outcome, appState: "foreground") { result in
                if result == .retry {
                    receipts.enqueue(origin: target.origin, notificationId: target.notificationId, outcome: decision.outcome, appState: "foreground")
                }
            }
        }
        return decision.options
    }

    /// Sends the receipts the extension or a foreground post could not (app active).
    func flushReceipts(now: Date = Date()) async {
        await ReceiptFlusher.flush(receipts, now: now)
    }
}

enum ReceiptFlusher {
    /// Posts each queued receipt; a sent or refused one goes, an expired one goes unsent,
    /// one worth a retry stays.
    static func flush(_ receipts: ReceiptStore, now: Date = Date(),
                      post: ((ReceiptStore.QueuedReceipt) async -> ReceiptStore.PostResult)? = nil) async {
        var done: [String] = []
        for (key, receipt) in receipts.queued() {
            if now.timeIntervalSince(receipt.queuedAt) > ReceiptStore.queueMaxAge {
                done.append(key)
                continue
            }
            let result: ReceiptStore.PostResult
            if let post {
                result = await post(receipt)
            } else {
                result = await receipts.post(
                    origin: receipt.origin, notificationId: receipt.notificationId, outcome: receipt.outcome,
                    appState: receipt.appState)
            }
            if result != .retry { done.append(key) }
        }
        receipts.removeQueued(keys: done)
    }
}
