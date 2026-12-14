// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore
import Observation

/// One ticket (charter `app-tab:tickets:ticket`): the meta strip, the conversation stream
/// (oldest first, "Load more" for older), agent drafts as approval cards, the composer's
/// sends with an idempotency key kept until an answer, the More sheet's actions (offered by
/// scope only), the summary card, read receipts, realtime changes in place, and the cached
/// read offline with writes refused.
@Observable
@MainActor
final class TicketModel {
    enum LoadState: Equatable {
        case loading
        case loaded
        /// Gone, or not readable by this person.
        case unavailable
        case failed(CoreFailure)
    }

    let client: TicketsClient
    let ticketId: String
    private(set) var state: LoadState = .loading
    private(set) var detail: TicketDetail?
    private(set) var fromCache = false
    private(set) var loadingOlder = false
    private(set) var olderFailed = false
    private(set) var abilities: TicketsAbilities = .none
    private(set) var templates: [TicketTemplate] = []
    private(set) var members: [TicketMember] = []
    private(set) var categories: [TicketCategoryRef] = []
    private(set) var inboxes: [TicketInboxRef] = []
    private(set) var summaryBusy = false
    private(set) var summaryFailed = false
    /// One write at a time: a second tap waits for the first answer.
    private(set) var busy = false
    /// The composer's send in flight (its key kept for a retry of the same draft).
    private(set) var sending = false
    /// An approval decided from the stream's card.
    private(set) var deciding: String?
    var toast: ToastMessage?
    /// A reply that waits for a second approver (charter wording), shown above the bar.
    private(set) var awaitingSecondApprover = false
    private var eventsTask: Task<Void, Never>?
    private var reloadTask: Task<Void, Never>?
    var reloadDebounce: Duration = .milliseconds(300)
    /// The idempotency key of each write a person may press again (the send, Close, Nudge,
    /// Convert, Merge), with what it carried, kept until it has an answer: the same content
    /// sent again after a lost answer, or while the first run is still going (409
    /// `idempotency_in_flight`), reuses it, so the server applies it once (the core's rule,
    /// shared with Android).
    private let keys = RequestKeys()

    init(client: TicketsClient, ticketId: String) {
        self.client = client
        self.ticketId = ticketId
    }

    var info: TicketInfo? { detail?.info }
    var messages: [TicketMessageItem] { detail?.messages ?? [] }
    var isClosed: Bool { info?.row.status == "closed" }
    var meId: String? { client.meId }

    func start() async {
        if eventsTask == nil {
            let stream = client.events()
            eventsTask = Task { [weak self] in
                for await event in stream { self?.handle(event) }
            }
        }
        abilities = await client.abilities()
        if detail == nil, let cached = client.cachedTicket(id: ticketId) {
            detail = cached
            fromCache = true
            state = .loaded
        }
        await reload()
        if case .loaded = state, !fromCache { await client.markRead(ticketId: ticketId) }
        await loadLists()
    }

    func stop() {
        eventsTask?.cancel()
        eventsTask = nil
        reloadTask?.cancel()
    }

    func loadLists() async {
        if abilities.canReply || abilities.canWrite, templates.isEmpty { templates = (try? await client.fetchTemplates()) ?? [] }
        guard abilities.canWrite else { return }
        if members.isEmpty { members = (try? await client.fetchMembers()) ?? [] }
        if categories.isEmpty { categories = (try? await client.fetchCategories()) ?? [] }
        if inboxes.isEmpty { inboxes = (try? await client.fetchInboxes()) ?? [] }
    }

    func reload() async {
        do {
            let fresh = try await client.fetchTicket(id: ticketId)
            // Keep the older pages already loaded (a realtime reload re-reads the newest page).
            if let current = detail, !fromCache {
                let newest = Set(fresh.messages.map(\.id))
                let older = current.messages.filter { !newest.contains($0.id) && $0.at.map { d in fresh.messages.first?.at.map { d < $0 } ?? false } ?? false }
                var merged = fresh
                merged.messages = older + fresh.messages
                merged.olderCursor = older.isEmpty ? fresh.olderCursor : current.olderCursor
                detail = merged
            } else {
                detail = fresh
            }
            fromCache = false
            state = .loaded
        } catch {
            switch error {
            case .rejected(404, _), .rejected(403, _): state = .unavailable
            case .offline where detail != nil: state = .loaded
            default: if detail == nil { state = .failed(error) } else { state = .loaded }
            }
        }
    }

    func loadOlder() async {
        guard let cursor = detail?.olderCursor, !loadingOlder else { return }
        loadingOlder = true
        olderFailed = false
        defer { loadingOlder = false }
        do {
            let page = try await client.fetchOlder(ticketId: ticketId, cursor: cursor)
            guard var current = detail else { return }
            let known = Set(current.messages.map(\.id))
            current.messages = page.messages.filter { !known.contains($0.id) } + current.messages
            current.olderCursor = page.olderCursor == cursor ? nil : page.olderCursor
            detail = current
        } catch {
            olderFailed = true
        }
    }

    // ---- realtime ----------------------------------------------------------------------

    func handle(_ event: TicketsEvent) {
        switch event {
        case .ticketChanged(let id), .conversation(let id):
            guard id == ticketId || id == info?.row.handle else { return }
            scheduleReload()
        case .resync:
            scheduleReload()
        case .lists:
            return
        }
    }

    private func scheduleReload() {
        reloadTask?.cancel()
        let delay = reloadDebounce
        reloadTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled, let self else { return }
            await self.reload()
        }
    }

    // ---- composer ----------------------------------------------------------------------

    enum ComposeMode: String, Hashable, Sendable { case reply, note }

    /// Sends what the composer showed. Returns true when the server took it (done or
    /// pending); on a failure the composer keeps the text (charter).
    func send(mode: ComposeMode, text: String, cc: [String], sessionId: String?, fileIds: [String]) async -> Bool {
        guard !sending else { return false }
        let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty || !fileIds.isEmpty else { return false }
        sending = true
        defer { sending = false }
        let action = "send:\(mode.rawValue)"
        let key = keys.key(action: action, payload: "\(body)|\(cc.joined(separator: ","))|\(fileIds.joined(separator: ","))")
        do {
            let outcome: TicketWriteOutcome =
                switch mode {
                case .reply: try await client.reply(ticketId: ticketId, text: body, cc: cc, attachmentSessionId: sessionId, key: key)
                case .note: try await client.addNote(ticketId: ticketId, text: body, attachmentSessionId: sessionId, key: key)
                }
            keys.answered(action: action)
            Haptics.play(.sent)
            switch outcome {
            case .done:
                awaitingSecondApprover = false
                toast = ToastMessage(text: String(localized: mode == .reply ? "native.tickets.replySent" : "native.tickets.noteAdded"))
            case .pending:
                awaitingSecondApprover = mode == .reply
                toast = ToastMessage(
                    text: String(localized: mode == .reply ? "native.tickets.replyPending" : "native.tickets.submittedForApproval"),
                    systemImage: "checkmark.seal")
            }
            await reload()
            return true
        } catch {
            // A refusal that freed the key is an answer: the next send is a new request. No
            // answer, a 5xx or 409 "still running" keep it: the first may have been sent.
            keys.failed(action, error)
            Haptics.play(.error)
            toast = ToastMessage(
                text: error == .rejected(status: 403, code: nil) && mode == .reply
                    ? String(localized: "tickets.replyForbidden")
                    : TicketsInboxModel.message(error, fallback: "native.tickets.sendFailed"),
                systemImage: "exclamationmark.triangle")
            return false
        }
    }

    func canEditNote(_ message: TicketMessageItem) -> Bool {
        message.isNote && abilities.canWrite && message.createdBy != nil && message.createdBy == meId
    }

    func editNote(_ message: TicketMessageItem, text: String) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard canEditNote(message), !trimmed.isEmpty else { return }
        await write(done: "native.tickets.noteSaved", pending: "native.tickets.noteEditStaged") { [client, ticketId] in
            try await client.editNote(ticketId: ticketId, messageId: message.id, text: trimmed)
        }
    }

    func deleteNote(_ message: TicketMessageItem) async {
        guard canEditNote(message) else { return }
        await write(done: "native.tickets.noteDeleted", pending: "native.tickets.noteDeleteStaged") { [client, ticketId] in
            try await client.deleteNote(ticketId: ticketId, messageId: message.id)
        }
    }

    // ---- the More sheet ----------------------------------------------------------------

    func assign(to userId: String?) async {
        await write { [client, ticketId] in try await client.assign(ticketId: ticketId, to: userId) }
    }

    func setStatus(_ status: String) async {
        await write { [client, ticketId] in try await client.setStatus(ticketId: ticketId, status: status) }
    }

    func setPriority(_ priority: String) async {
        await write { [client, ticketId] in try await client.setPriority(ticketId: ticketId, priority: priority) }
    }

    func setCategory(_ categoryId: String?) async {
        await write { [client, ticketId] in try await client.setCategory(ticketId: ticketId, categoryId: categoryId) }
    }

    enum Followup: CaseIterable { case tomorrow, inThreeDays, nextWeek }

    /// Follow-up at 9:00 the chosen day, in the device's time zone.
    static func followupDate(_ choice: Followup, from now: Date = Date(), calendar: Calendar = .current) -> Date {
        let days = switch choice {
        case .tomorrow: 1
        case .inThreeDays: 3
        case .nextWeek: 7
        }
        let day = calendar.date(byAdding: .day, value: days, to: calendar.startOfDay(for: now)) ?? now
        return calendar.date(bySettingHour: 9, minute: 0, second: 0, of: day) ?? day
    }

    func setFollowup(_ choice: Followup?) async {
        let at = choice.map { Self.followupDate($0) }
        await write { [client, ticketId] in try await client.setFollowup(ticketId: ticketId, at: at) }
    }

    func close(reason: String, finalReply: String?) async {
        let reply = (finalReply?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
        await keyed("close", payload: "\(reason)|\(reply ?? "")", done: "native.tickets.closed") { [client, ticketId] (key: String) async throws(CoreFailure) -> TicketWriteOutcome in
            try await client.close(ticketId: ticketId, reason: reason, finalReply: reply, key: key)
        }
    }

    func reopen() async {
        guard abilities.canWrite else { return }
        await write(done: "native.tickets.reopened") { [client, ticketId] in try await client.reopen(ticketId: ticketId) }
    }

    func nudge(text: String) async {
        let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty else { return }
        await keyed("nudge", payload: body, done: "native.tickets.nudgeSent") { [client, ticketId] (key: String) async throws(CoreFailure) -> TicketWriteOutcome in
            try await client.nudge(ticketId: ticketId, text: body, key: key)
        }
    }

    func convertToMail(accountId: String) async {
        await keyed("convert", payload: accountId, done: "native.tickets.converted") { [client, ticketId] (key: String) async throws(CoreFailure) -> TicketWriteOutcome in
            try await client.convertToMail(ticketId: ticketId, accountId: accountId, key: key)
        }
    }

    func merge(into target: String) async {
        let handle = target.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !handle.isEmpty else { return }
        await keyed("merge", payload: handle, done: "native.tickets.merged") { [client, ticketId] (key: String) async throws(CoreFailure) -> TicketWriteOutcome in
            try await client.merge(ticketId: ticketId, into: handle, key: key)
        }
    }

    func move(to inbox: TicketInboxRef) async {
        await write(done: "native.tickets.moved") { [client, ticketId] in try await client.move(ticketIds: [ticketId], toInbox: inbox.id) }
    }

    func generateSummary() async {
        guard !summaryBusy else { return }
        summaryBusy = true
        summaryFailed = false
        defer { summaryBusy = false }
        do {
            _ = try await client.summary(ticketId: ticketId, regenerate: info?.summaryText != nil)
            await reload()
            if info?.summaryStatus == "failed" { summaryFailed = true }
        } catch {
            summaryFailed = true
        }
    }

    // ---- agent drafts ------------------------------------------------------------------

    /// Approves the draft only as the card showed it: when it was rewritten since (a
    /// colleague or the agent edited it in place), nothing is approved, the person is told
    /// and the card reloads with the new text.
    func approve(_ draft: TicketPendingDraft) async {
        await decide(draft, feedback: .success) { [client] in
            switch try await client.approveDraft(approvalId: draft.approvalId, seenText: draft.text) {
            case .approved: break
            case .awaitingSecond:
                self.toast = ToastMessage(text: String(localized: "tickets.awaitingSecondApprover"), systemImage: "checkmark.seal")
            case .changed:
                self.toast = ToastMessage(text: String(localized: "kernel.approvalsUi.err.payloadChanged"), systemImage: "exclamationmark.triangle")
            case .gone:
                self.toast = ToastMessage(text: String(localized: "kernel.approvalsUi.err.notPending"), systemImage: "exclamationmark.triangle")
            }
        }
    }

    func deny(_ draft: TicketPendingDraft) async {
        await decide(draft, feedback: .warning) { [client] in try await client.denyDraft(approvalId: draft.approvalId) }
    }

    private func decide(_ draft: TicketPendingDraft, feedback: Haptics.Kind, _ run: () async throws -> Void) async {
        guard deciding == nil else { return }
        deciding = draft.approvalId
        defer { deciding = nil }
        do {
            try await run()
            Haptics.play(feedback)
            await reload()
        } catch {
            Haptics.play(.error)
            toast = ToastMessage(
                text: TicketsInboxModel.message(error as? CoreFailure ?? .server, fallback: "native.tickets.actionFailed"),
                systemImage: "exclamationmark.triangle")
        }
    }

    // ---- plumbing ----------------------------------------------------------------------

    /// A write that reaches the customer (Close with a final reply, Nudge, Convert, Merge):
    /// its key is kept per action and content until an answer arrives, so pressing it again
    /// after a lost answer never sends twice.
    private func keyed(
        _ name: String, payload: String, done: String.LocalizationValue,
        _ run: (String) async throws(CoreFailure) -> TicketWriteOutcome
    ) async {
        let action = "\(name):\(ticketId)"
        let key = keys.key(action: action, payload: payload)
        await write(done: done) { [keys] () async throws(CoreFailure) -> TicketWriteOutcome in
            do throws(CoreFailure) {
                let outcome = try await run(key)
                keys.answered(action: action)
                return outcome
            } catch {
                keys.failed(action, error)
                throw error
            }
        }
    }

    private func write(
        done: String.LocalizationValue = "native.tickets.saved",
        pending: String.LocalizationValue = "native.tickets.submittedForApproval",
        _ run: () async throws -> TicketWriteOutcome
    ) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            switch try await run() {
            case .done: toast = ToastMessage(text: String(localized: done))
            case .pending: toast = ToastMessage(text: String(localized: pending), systemImage: "checkmark.seal")
            }
            await reload()
        } catch {
            toast = ToastMessage(
                text: TicketsInboxModel.message(error as? CoreFailure ?? .server, fallback: "native.tickets.actionFailed"),
                systemImage: "exclamationmark.triangle")
        }
    }
}
