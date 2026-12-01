// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// What the agent turns need from one realtime session (the core's RealtimeSession; a fake in
/// tests): its AgentStream reducer, its socket's inputs, and conversations opened in it.
@MainActor
protocol AgentRealtime: AnyObject {
    var reducer: AgentStreamReducer { get }
    /// The socket's card events, resync requests and connection state, until it closes.
    func inputs() -> AsyncStream<AgentFeedInput>
    /// Opens a conversation in the session: seeded now, reseeded on every reconnect and `sync`.
    func openThread(_ threadId: String) -> AgentThreadHandle
    func messagesLoaded(threadId: String, _ page: [LandedAgentMessage])
}

/// A conversation open in the realtime session; `close()` evicts it (no more reseeds).
protocol AgentThreadHandle: AnyObject {
    func close()
}

extension OpenThread: AgentThreadHandle {}

/// The core's RealtimeSession as an `AgentRealtime`.
@MainActor
final class CoreAgentRealtime: AgentRealtime {
    let session: RealtimeSession

    init(_ session: RealtimeSession) { self.session = session }

    var reducer: AgentStreamReducer { session.agentStreams }

    func openThread(_ threadId: String) -> AgentThreadHandle { session.openThread(threadId: threadId, reload: nil) }

    func messagesLoaded(threadId: String, _ page: [LandedAgentMessage]) {
        session.onMessagesLoaded(threadId: threadId, page: page.map(AgentCoreMapping.landed))
    }

    func inputs() -> AsyncStream<AgentFeedInput> {
        let (stream, continuation) = AsyncStream<AgentFeedInput>.makeStream(bufferingPolicy: .bufferingNewest(64))
        let events = session.events
        let status = session.status
        let eventsTask = Task { @MainActor in
            for await event in events { if let input = Self.input(event) { continuation.yield(input) } }
        }
        let statusTask = Task { @MainActor in
            for await state in status { continuation.yield(.connected(state == .connected)) }
        }
        let feed = Task { @MainActor in
            await withTaskCancellationHandler {
                _ = await eventsTask.value
                _ = await statusTask.value
            } onCancel: {
                eventsTask.cancel()
                statusTask.cancel()
            }
            continuation.finish()
        }
        continuation.onTermination = { _ in feed.cancel() }
        return stream
    }

    static func input(_ event: RealtimeEvent) -> AgentFeedInput? {
        switch onEnum(of: event) {
        case .event(let e):
            let p = e.payload
            let data = AgentCoreMapping.json(p.data)
            let id = p.entityId ?? data?.text("id") ?? ""
            switch p.entity {
            case "approval_request": return .event(.approvalChanged(id: id))
            case "scope_request": return .event(.scopeRequestChanged(id: id))
            case "secret_request": return .event(.secretRequestChanged(id: data?.text("id") ?? id))
            default: return nil
            }
        case .resyncRequired:
            return .resyncRequired
        default:
            return nil
        }
    }
}

/// The live agent turns of one server: the hub the screens watch, fed by whichever realtime
/// session is attached, and the conversations open in it. A conversation is open in the core
/// exactly while a screen watches it: its last watcher leaving closes it (no more reseeds), a
/// new session reopens the watched ones, and `shutdown` (sign-out) ends every watcher.
@MainActor
final class AgentTurnSessions {
    let hub = AgentStreamHub()
    private var realtime: AgentRealtime?
    private var open: [String: AgentThreadHandle] = [:]
    private var inputs: AsyncStream<AgentFeedInput>?

    /// Conversations open in the attached session (none without one).
    var openThreadIds: Set<String> { Set(open.keys) }

    init() {
        hub.resumesItself = false
        hub.onThreadOpened = { [weak self] threadId in
            guard let self, let realtime = self.realtime, self.open[threadId] == nil else { return }
            self.open[threadId] = realtime.openThread(threadId)
        }
        hub.onThreadClosed = { [weak self] threadId in
            self?.open.removeValue(forKey: threadId)?.close()
        }
    }

    var attached: AgentRealtime? { realtime }

    /// Follows `realtime` (nil: the socket closed). The conversations still watched reopen in it.
    func attach(_ realtime: AgentRealtime?) {
        guard realtime !== self.realtime else { return }
        for handle in open.values { handle.close() }
        open = [:]
        self.realtime = realtime
        guard let realtime else {
            hub.attach(nil, inputs: nil)
            return
        }
        for threadId in hub.watchedThreads { open[threadId] = realtime.openThread(threadId) }
        hub.attach(realtime.reducer, inputs: realtime.inputs())
    }

    func messagesLoaded(threadId: String, _ messages: [LandedAgentMessage]) {
        realtime?.messagesLoaded(threadId: threadId, messages)
    }

    /// The server session ended: the socket goes and every screen stops watching.
    func shutdown() {
        attach(nil)
        hub.finishAll()
    }
}
