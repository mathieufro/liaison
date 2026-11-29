// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Network

/// The device's network path, reported on the main actor.
final class NetworkMonitor: @unchecked Sendable {
    private let monitor = NWPathMonitor()
    private let queue = DispatchQueue(label: "sh.liaison.mobile.network")

    func start(_ onChange: @escaping @MainActor (Bool) -> Void) {
        monitor.pathUpdateHandler = { path in
            let online = path.status == .satisfied
            Task { @MainActor in onChange(online) }
        }
        monitor.start(queue: queue)
    }

    deinit { monitor.cancel() }
}
