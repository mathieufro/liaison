// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// The order of the phone's calls on the network: a call's close (its last transcript
/// chunk, then `/leave`, both against that call's own server) finishes before the next
/// call's first request (`/join` or a start) goes out. Answering a second call or
/// starting one while in another never sends the old call's close to the new server or
/// after the new call's join.
@MainActor
final class CallSequence {
    private var closing: Task<Void, Never>?
    private var open = 0

    /// A close is still running (the last chunk or `/leave` not answered yet).
    var isClosing: Bool { open > 0 }

    /// Runs `close` after any close before it; `done` once it finished.
    func close(_ close: @escaping @MainActor () async -> Void, done: @escaping @MainActor () -> Void = {}) {
        let before = closing
        open += 1
        closing = Task { @MainActor in
            await before?.value
            await close()
            self.open -= 1
            done()
        }
    }

    /// Runs `block` (the next call's first request) once every close started so far finished.
    func next<T>(_ block: @MainActor () async throws -> T) async rethrows -> T {
        await closing?.value
        return try await block()
    }

    /// Waits for the closes started so far.
    func awaitClosed() async {
        await closing?.value
    }
}
