// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation

/// The private mailbox as the mail screens watch it: the backend's state, plus an `epoch` that
/// moves on every lock or wipe. A screen opens sealed text tagged with the epoch it started in
/// and drops any answer that comes back in a later one, so text opened just before a Lock never
/// lands on a locked screen (MSEC-6). An unlock that finishes after a lock or a wipe it raced
/// is locked again at once (MSEC-3).
@Observable
@MainActor
final class MailboxModel {
    private(set) var snapshot = MailboxSnapshot()
    private(set) var epoch = 0
    private(set) var unlocking = false
    @ObservationIgnored let backend: MailboxBackend

    init(backend: MailboxBackend) {
        self.backend = backend
        snapshot = backend.snapshot()
    }

    var status: MailboxStatusItem { snapshot.status }
    var isUnlocked: Bool { snapshot.status == .unlocked && backend.isUnlocked }
    /// Unlocked, so opened text may reach a screen. A screen's cover also follows what it still
    /// shows: the list while its opened rows are there, the conversation and composer always.
    var showsPlaintext: Bool { isUnlocked }

    private func refresh() { snapshot = backend.snapshot() }

    func load() async {
        await backend.load()
        refresh()
    }

    /// True when unlocked. The secret is used once and not kept.
    @discardableResult
    func unlock(_ option: MailboxOptionItem, secret: MailboxSecretInput) async -> Bool {
        guard !unlocking else { return false }
        let started = epoch
        unlocking = true
        defer { unlocking = false }
        let ok = await backend.unlock(option, secret: secret)
        if started != epoch {
            // Locked or wiped while the key derived: the keys it installed go at once.
            await backend.lock()
            refresh()
            return false
        }
        refresh()
        return ok
    }

    func lock() async {
        epoch += 1
        await backend.lock()
        refresh()
    }

    /// Sign-out, server switch, session end: zeroed now, nothing waits.
    func wipe() {
        epoch += 1
        backend.wipe()
        refresh()
    }

    /// The app lock engaged (or the app went away for good): the mailbox locks with it.
    func lockForAppLock() {
        guard backend.isUnlocked || unlocking else { return }
        Task { await lock() }
    }

    func clearAlarm(_ option: MailboxOptionItem, secret: MailboxSecretInput) async -> AlarmClearResult {
        let started = epoch
        unlocking = true
        defer { unlocking = false }
        let result = await backend.clearAlarm(option, secret: secret)
        if started != epoch { await backend.lock() }
        refresh()
        return result
    }

    /// A sealed row's text, or nil when locked, unopenable, or the mailbox locked meanwhile.
    func openRow(_ id: String) async -> OpenedText? {
        guard isUnlocked else { return nil }
        let started = epoch
        let opened = await backend.openRow(id)
        refresh()
        return started == epoch && backend.isUnlocked ? opened : nil
    }

    /// A sealed message: `.opened`, `.unopenable`, or `.locked` (dropped: locked meanwhile).
    enum MessageOpen: Equatable { case opened(OpenedText), unopenable, locked }

    func openMessage(_ id: String) async -> MessageOpen {
        guard isUnlocked else { return .locked }
        let started = epoch
        let opened = await backend.openMessage(id)
        refresh()
        guard started == epoch, backend.isUnlocked else { return .locked }
        return opened.map(MessageOpen.opened) ?? .unopenable
    }

    func verify(messageIds: [String]) async {
        await backend.verify(messageIds: messageIds)
        refresh()
    }
}
