// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit

/// The background time iOS grants an app that just left the screen, behind a protocol so
/// tests drive it. The app asks for it around the realtime socket's delayed close: without
/// it, the app is suspended before the close runs and the server sees the socket only when
/// its heartbeat times out (P2A-12).
@MainActor
protocol BackgroundTasks: AnyObject {
    /// Starts a background task; `expiration` runs when iOS is about to suspend the app.
    func begin(expiration: @escaping @MainActor () -> Void) -> Int
    func end(_ id: Int)
}

final class UIKitBackgroundTasks: BackgroundTasks {
    func begin(expiration: @escaping @MainActor () -> Void) -> Int {
        var id: UIBackgroundTaskIdentifier = .invalid
        id = UIApplication.shared.beginBackgroundTask(withName: "realtime-close") {
            MainActor.assumeIsolated { expiration() }
        }
        return id.rawValue
    }

    func end(_ id: Int) {
        UIApplication.shared.endBackgroundTask(UIBackgroundTaskIdentifier(rawValue: id))
    }
}
