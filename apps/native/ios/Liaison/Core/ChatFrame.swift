// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// One kernel realtime frame as the chat screens read it: its entity, action and the
/// fields of its `data`. Pure (no core types), so the mapping is unit tested.
struct ChatFrame {
    let entity: String
    let action: String
    let entityId: String?
    let string: (String) -> String?
    let int: (String) -> Int?

    /// The chat events this frame means. `cached` answers a message the device cache
    /// already holds (the core's invalidator wrote it before the frame reached the app).
    func events(cached: (String) -> ChatMessage?) -> [ChatEvent] {
        switch entity {
        case "message":
            let id = string("id") ?? entityId
            let threadId = string("threadId")
            switch action {
            case "create", "update":
                var out: [ChatEvent] = []
                if let id, let message = cached(id) {
                    out.append(action == "create" ? .messageCreated(message) : .messageUpdated(message))
                } else if let threadId {
                    out.append(.messagesChanged(threadId: threadId))
                }
                if action == "create" { out.append(.threadChanged(threadId: threadId)) }
                return out
            case "delete":
                return (id.map { [ChatEvent.messageDeleted(threadId: threadId, messageId: $0)] } ?? [])
                    + [.threadChanged(threadId: threadId)]
            default:
                return threadId.map { [.messagesChanged(threadId: $0)] } ?? []
            }
        case "reaction":
            guard let threadId = string("threadId"), let messageId = string("messageId"),
                  let emoji = string("emoji"), let userId = string("userId") else { return [] }
            return [.reaction(
                threadId: threadId, messageId: messageId, emoji: emoji, userId: userId,
                userName: string("userName") ?? "", added: action == "add")]
        case "typing":
            // A person's frame names the thread in its data; an agent's names it in the
            // frame's entity id, and its `userId` is the person whose turn it answers.
            guard let threadId = string("threadId") ?? entityId else { return [] }
            let isAgent = string("authorType") == "agent"
            let who = isAgent ? (string("agentId") ?? string("userId") ?? "agent") : (string("userId") ?? "")
            guard !who.isEmpty else { return [] }
            return [.typing(
                threadId: threadId, userId: who, name: string("userName") ?? string("agentName") ?? "",
                isAgent: isAgent, started: action != "stop", replyRootId: string("replyRootId"))]
        case "read_state":
            // The user's own read marks and thread flags, moved on any of their devices.
            guard let threadId = string("threadId") else { return [] }
            switch string("kind") {
            case "thread":
                return [.readState(threadId: threadId, unreadCount: int("unreadCount") ?? 0)]
            case "reply_thread", "thread_state":
                return [.threadChanged(threadId: threadId)]
            default:
                return []
            }
        case "thread", "participant":
            return [.threadChanged(threadId: string("threadId") ?? string("id") ?? entityId)]
        default:
            return []
        }
    }
}
