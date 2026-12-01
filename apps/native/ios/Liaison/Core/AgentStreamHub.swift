// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// What the realtime socket tells the agent side, as Swift values.
enum AgentFeedInput: Sendable {
    case event(AgentEvent)
    /// The server asked for a resync (`sync`).
    case resyncRequired
    /// The socket's state: connected or not.
    case connected(Bool)
}

/// The live agent turns of one server's realtime session: one core AgentStream reducer, the
/// conversations on screen watching it, and the resume rules. Every time the socket comes back
/// (and on `sync`) each open conversation reseeds from the stream-state snapshot (frames that
/// follow apply on top, the reducer drops what the snapshot covered), and a live turn that went
/// quiet is checked with the server, so a turn whose end was lost never stays "Generating".
@MainActor
final class AgentStreamHub {
    private(set) var reducer: AgentStreamReducer?
    private var tasks: [Task<Void, Never>] = []
    private var watchers: [UUID: (threadId: String, continuation: AsyncStream<[AgentTurn]>.Continuation)] = [:]
    private var listeners: [UUID: AsyncStream<AgentEvent>.Continuation] = [:]
    /// How often a quiet live turn is checked with the server.
    var reconcileEvery: Duration = .seconds(15)
    /// The hub reseeds and reconciles open conversations itself. Off when the core's realtime
    /// session does it (RealtimeSession.openThread): the live app; on for the stand-in core.
    var resumesItself = true
    /// A conversation came on screen or left it (the live client opens it in the core).
    var onThreadOpened: ((String) -> Void)?
    var onThreadClosed: ((String) -> Void)?

    deinit {
        for task in tasks { task.cancel() }
    }

    /// Follows a reducer and its socket's inputs (nil: the session closed).
    func attach(_ reducer: AgentStreamReducer?, inputs: AsyncStream<AgentFeedInput>?) {
        for task in tasks { task.cancel() }
        tasks = []
        self.reducer = reducer
        guard let reducer, let inputs else { return }
        let streams = reducer.streams
        tasks.append(Task { [weak self] in
            for await _ in streams { self?.publish() }
        })
        tasks.append(Task { [weak self] in
            var wasConnected: Bool?
            for await input in inputs {
                guard let self else { return }
                switch input {
                case .event(let event): self.broadcast(event)
                case .resyncRequired: self.resync()
                case .connected(let connected):
                    // Back after a drop (not the first connect, which the screens seed themselves).
                    if connected, wasConnected == false { self.resync() }
                    wasConnected = connected
                }
            }
        })
        tasks.append(Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: self?.reconcileEvery ?? .seconds(15))
                await self?.reconcileQuiet()
            }
        })
        publish()
    }

    private var openThreads: Set<String> { Set(watchers.values.map(\.threadId)) }

    func resync() {
        if resumesItself, let reducer { reducer.resync(threadIds: openThreads) }
        broadcast(.resync)
    }

    /// Checks the open conversations that still show a live turn with the server.
    func reconcileQuiet() async {
        guard resumesItself, let reducer else { return }
        for threadId in openThreads where AgentCoreMapping.liveTurns(reducer, threadId: threadId).contains(where: \.isLive) {
            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                SwiftAgentStreams.shared.reconcile(reducer: reducer, threadId: threadId) { done.resume() }
            }
        }
    }

    private func publish() {
        guard let reducer else { return }
        for watcher in watchers.values {
            watcher.continuation.yield(AgentCoreMapping.liveTurns(reducer, threadId: watcher.threadId))
        }
    }

    func broadcast(_ event: AgentEvent) {
        for listener in listeners.values { listener.yield(event) }
    }

    /// Conversations a screen still watches.
    var watchedThreads: Set<String> { openThreads }

    /// The server session ended (sign-out, session gone): every screen's stream finishes, so
    /// its loop ends and the conversation closes in the core.
    func finishAll() {
        let current = watchers
        watchers = [:]
        for watcher in current.values { watcher.continuation.finish() }
        for threadId in Set(current.values.map(\.threadId)) { onThreadClosed?(threadId) }
    }

    func liveTurns(threadId: String) -> AsyncStream<[AgentTurn]> {
        let (stream, continuation) = AsyncStream<[AgentTurn]>.makeStream(bufferingPolicy: .bufferingNewest(1))
        let key = UUID()
        let wasOpen = openThreads.contains(threadId)
        watchers[key] = (threadId, continuation)
        if !wasOpen { onThreadOpened?(threadId) }
        if let reducer { continuation.yield(AgentCoreMapping.liveTurns(reducer, threadId: threadId)) }
        continuation.onTermination = { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                self.watchers[key] = nil
                if !self.openThreads.contains(threadId) { self.onThreadClosed?(threadId) }
            }
        }
        return stream
    }

    func seed(threadId: String) async {
        guard let reducer else { return }
        await AgentCoreMapping.seed(reducer, threadId: threadId, replace: false)
    }

    func messagesLoaded(threadId: String, _ messages: [LandedAgentMessage]) {
        reducer?.onMessagesLoaded(threadId: threadId, page: messages.map(AgentCoreMapping.landed))
    }

    func messageCreated(threadId: String, _ message: LandedAgentMessage) {
        reducer?.onMessageCreated(threadId: threadId, message: AgentCoreMapping.landed(message))
    }

    func events() -> AsyncStream<AgentEvent> {
        let (stream, continuation) = AsyncStream<AgentEvent>.makeStream(bufferingPolicy: .bufferingNewest(16))
        let key = UUID()
        listeners[key] = continuation
        continuation.onTermination = { [weak self] _ in
            Task { @MainActor in self?.listeners[key] = nil }
        }
        return stream
    }
}
