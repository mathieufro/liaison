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
        // The VoIP registry must exist before the first scene: a ring that relaunched the
        // app is delivered only to a registry made at launch.
        MainActor.assumeIsolated { AppCalls.start() }
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        MainActor.assumeIsolated { hub.didReceiveToken(deviceToken) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {}

    // The completion-handler forms, not the async ones: iOS calls an async delegate method's
    // completion from the cooperative pool, and UIKit then aborts on a notification tap
    // (`_performBlockAfterCATransactionCommitSynchronizes`, main thread only). Each answer goes
    // back on the main actor through `answerOnMain`.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping @Sendable (UNNotificationPresentationOptions) -> Void
    ) {
        let payload = PushPayload(userInfo: notification.request.content.userInfo)
        let hub = self.hub
        Self.answerOnMain({ await hub.present(payload) }, completionHandler)
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping @Sendable () -> Void
    ) {
        let payload = PushPayload(userInfo: response.notification.request.content.userInfo)
        let hub = self.hub
        Self.answerOnMain({ await hub.tap(payload) }, { _ in completionHandler() })
    }

    /// Runs `work` on the main actor and hands its result to `completion` there, on the main thread.
    nonisolated static func answerOnMain<T: Sendable>(
        _ work: @escaping @MainActor @Sendable () async -> T, _ completion: @escaping @Sendable (T) -> Void
    ) {
        Task { @MainActor in completion(await work()) }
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
    /// How one queued receipt is posted (tests script it; nil: ReceiptStore's own post).
    private let postQueued: (@MainActor (ReceiptStore.QueuedReceipt) async -> ReceiptStore.PostResult)?
    private var flushing = false

    init(receipts: ReceiptStore = .device(),
         postQueued: (@MainActor (ReceiptStore.QueuedReceipt) async -> ReceiptStore.PostResult)? = nil) {
        self.receipts = receipts
        self.postQueued = postQueued
    }

    func attach(_ model: AppModel) {
        self.model = model
        model.push.receiptFlush = { [weak self] in await self?.flushReceipts() }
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
        Task { await flushReceipts() }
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
    /// One flush at a time: two would post the same queued receipt twice.
    func flushReceipts(now: Date = Date()) async {
        guard !flushing else { return }
        flushing = true
        defer { flushing = false }
        await ReceiptFlusher.flush(receipts, now: now, post: postQueued)
    }
}

@MainActor
enum ReceiptFlusher {
    /// Posts each queued receipt; a sent or refused one goes, an expired one goes unsent,
    /// one worth a retry stays.
    static func flush(_ receipts: ReceiptStore, now: Date = Date(),
                      post: (@MainActor (ReceiptStore.QueuedReceipt) async -> ReceiptStore.PostResult)? = nil) async {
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
