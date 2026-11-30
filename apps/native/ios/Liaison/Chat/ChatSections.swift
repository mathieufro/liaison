// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// How a conversation reads: a channel (titled) or a direct message, named by its one
/// agent or by its people. Port of packages/shared `classifyConversation`.
enum ConversationKind: Equatable {
    case channel
    case agentDM(ChatParticipant)
    case peopleDM
}

enum Conversation {
    /// The seats other than the user, one per identity (an agent's seats are one).
    static func others(_ participants: [ChatParticipant], me: String) -> [ChatParticipant] {
        var seen = Set<String>()
        return participants.filter { $0.id != me && seen.insert($0.identityKey).inserted }
    }

    static func kind(type: String, title: String?, participants: [ChatParticipant], me: String) -> ConversationKind {
        let others = others(participants, me: me)
        let soleAgent = type != "routine" && others.count == 1 && others[0].isAgent ? others[0] : nil
        if type == "agent_chat" { return soleAgent.map(ConversationKind.agentDM) ?? .peopleDM }
        if let title, !title.isEmpty { return .channel }
        return soleAgent.map(ConversationKind.agentDM) ?? .peopleDM
    }

    static func kind(_ row: ThreadRow, me: String) -> ConversationKind {
        kind(type: row.type, title: row.title, participants: row.participants, me: me)
    }

    /// The name a row or a header shows: the agent's name, the people's names, or the title.
    static func name(type: String, title: String?, participants: [ChatParticipant], me: String) -> String {
        switch kind(type: type, title: title, participants: participants, me: me) {
        case .channel: return title ?? ""
        case .agentDM(let agent): return DisplayName.of(agent.name)
        case .peopleDM:
            let names = others(participants, me: me).map { DisplayName.of($0.name) }.filter { !$0.isEmpty }
            return names.isEmpty ? (participants.first { $0.id == me }?.name ?? "") : ListFormatter.localizedString(byJoining: names)
        }
    }

    static func name(_ row: ThreadRow, me: String) -> String {
        name(type: row.type, title: row.title, participants: row.participants, me: me)
    }

    /// The people of a DM as one key (a twin DM with the same people has the same key).
    static func counterpartKey(_ row: ThreadRow, me: String) -> String? {
        let keys = Set(others(row.participants, me: me).map(\.identityKey))
        return keys.isEmpty ? nil : keys.sorted().joined(separator: "|")
    }

    /// The existing untitled DM with exactly these people (never a twin).
    static func existingDM(with userIds: Set<String>, in rows: [ThreadRow], me: String) -> ThreadRow? {
        rows.filter { row in
            guard row.title == nil, row.type == "thread" || row.type == "agent_chat" else { return false }
            let humans = Set(row.participants.filter { !$0.isAgent && $0.id != me }.map(\.id))
            let addedAgents = row.participants.contains { $0.isAgent && $0.seatOrigin != "mention" }
            return humans == userIds && !addedAgents
        }
        .max { ($0.lastActivity ?? .distantPast) < ($1.lastActivity ?? .distantPast) }
    }
}

/// The Chats list in the web's order (thread-list-model.ts): Agents, Unread, Direct
/// messages, Channels (folded after three rows).
struct ChatSections: Equatable {
    struct AgentEntry: Equatable, Identifiable {
        var id: String { row.id }
        let row: ThreadRow
        let mine: Bool
    }

    var agents: [AgentEntry] = []
    var unread: [ThreadRow] = []
    var directMessages: [ThreadRow] = []
    var channels: [ThreadRow] = []
    /// Channels folded under "N more channels".
    var foldedChannels: [ThreadRow] = []

    static let channelCap = 3

    var isEmpty: Bool { agents.isEmpty && unread.isEmpty && directMessages.isEmpty && channels.isEmpty && foldedChannels.isEmpty }

    /// A row the user should read: unread and not muted.
    static func needsReading(_ row: ThreadRow) -> Bool { row.unreadCount > 0 && !row.isMuted }

    static func build(rows: [ThreadRow], me: String, myName: String, query: String, showAllChannels: Bool) -> ChatSections {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let searching = !q.isEmpty
        let matching = rows.filter { row in
            !row.isArchived && (!searching || Conversation.name(row, me: me).lowercased().contains(q) || row.handle.lowercased().contains(q))
        }
        let ordered = matching.sorted(by: order)

        // DMs with the same people show once: the most recent.
        var dmWinner: [String: ThreadRow] = [:]
        for row in ordered where Conversation.kind(row, me: me) != .channel {
            guard let key = Conversation.counterpartKey(row, me: me) else { continue }
            if let held = dmWinner[key], (held.lastActivity ?? .distantPast) >= (row.lastActivity ?? .distantPast) { continue }
            dmWinner[key] = row
        }
        let visible = ordered.filter { row in
            guard Conversation.kind(row, me: me) != .channel, let key = Conversation.counterpartKey(row, me: me) else { return true }
            return dmWinner[key]?.id == row.id
        }

        var out = ChatSections()
        var lifted = Set<String>()
        out.unread = visible.filter(needsReading).sorted { ($0.lastActivity ?? .distantPast) > ($1.lastActivity ?? .distantPast) }
        lifted = Set(out.unread.map(\.id))

        let personal = Self.personalAgentName(myName)
        var agentRows: [AgentEntry] = []
        for row in visible where !lifted.contains(row.id) {
            switch Conversation.kind(row, me: me) {
            case .agentDM(let agent):
                agentRows.append(AgentEntry(row: row, mine: !personal.isEmpty && agent.name == personal))
            case .peopleDM:
                out.directMessages.append(row)
            case .channel:
                out.channels.append(row)
            }
        }
        out.agents = agentRows.filter(\.mine) + agentRows.filter { !$0.mine }

        if !searching && !showAllChannels {
            var kept: [ThreadRow] = []
            var folded: [ThreadRow] = []
            for row in out.channels {
                if row.isPinned || row.isPinnedByUser || kept.count < channelCap { kept.append(row) } else { folded.append(row) }
            }
            out.channels = kept
            out.foldedChannels = folded
        }
        return out
    }

    /// Org-pinned first, then the user's pins, then the most recent activity.
    static func order(_ a: ThreadRow, _ b: ThreadRow) -> Bool {
        func tier(_ r: ThreadRow) -> Int { r.isPinned ? 0 : r.isPinnedByUser ? 1 : 2 }
        if tier(a) != tier(b) { return tier(a) < tier(b) }
        return (a.lastActivity ?? .distantPast) > (b.lastActivity ?? .distantPast)
    }

    /// The user's own agent's name as the server stores it ("Elodie's agent").
    static func personalAgentName(_ myName: String) -> String {
        guard let first = myName.split(separator: " ").first else { return "" }
        return "\(first)'s agent"
    }
}

/// Names as the server stores them, for display: "Elodie's agent" and the fixed English
/// names in the user's language (web `localizeAgentName`).
enum DisplayName {
    static func of(_ name: String) -> String {
        if name == "Deleted user" { return String(localized: "kernel.deletedUser") }
        if name == "Personal agent" { return String(localized: "kernel.agents.kindPersonal") }
        if name.hasSuffix("'s agent") {
            let owner = String(name.dropLast("'s agent".count))
            if !owner.isEmpty { return String(format: String(localized: "kernel.agents.ownersAgent"), owner) }
        }
        return name
    }
}
