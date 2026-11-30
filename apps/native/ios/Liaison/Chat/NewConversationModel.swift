// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation

/// "New message" and "New channel": one "To" field that finds existing conversations
/// first, then agents and people (chips; several people make a group DM). An existing DM
/// with exactly the chosen people opens instead of a twin.
@Observable
@MainActor
final class NewConversationModel {
    let isChannel: Bool
    var query = "" {
        didSet { if query != oldValue { search() } }
    }
    var channelTitle = ""
    var discoverable = true
    private(set) var chosen: [MentionCandidate] = []
    private(set) var people: [MentionCandidate] = []
    private(set) var agents: [MentionCandidate] = []
    private(set) var working = false
    private(set) var failure: String?

    private let chat: ChatClient
    private let me: String
    private let rows: () -> [ThreadRow]
    private var searchTask: Task<Void, Never>?
    var debounce: Duration = .milliseconds(200)

    init(isChannel: Bool, me: String, chat: ChatClient, rows: @escaping () -> [ThreadRow]) {
        self.isChannel = isChannel
        self.me = me
        self.chat = chat
        self.rows = rows
    }

    /// Existing conversations whose name matches (none for a new channel).
    var conversations: [ThreadRow] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !isChannel, !q.isEmpty else { return [] }
        return rows().filter { Conversation.name($0, me: me).lowercased().contains(q) }
            .sorted(by: ChatSections.order).prefix(5).map { $0 }
    }

    func begin() { search() }

    private func search() {
        searchTask?.cancel()
        let q = query.trimmingCharacters(in: .whitespaces)
        let delay = q.isEmpty ? Duration.zero : debounce
        searchTask = Task { [weak self, chat] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            let found: [MentionCandidate] = q.isEmpty ? ((try? await chat.members(nil)) ?? []) : ((try? await chat.searchMentions(q)) ?? [])
            guard !Task.isCancelled, let self else { return }
            let picked = Set(self.chosen.map(\.id))
            self.people = found.filter { $0.kind == .user && $0.id != self.me && !picked.contains($0.id) }
            self.agents = self.isChannel ? [] : found.filter { $0.kind == .agent && !picked.contains($0.id) }
        }
    }

    func choose(_ candidate: MentionCandidate) {
        // An agent DM is the user and that agent: choosing one replaces the chips.
        if candidate.kind == .agent || chosen.contains(where: { $0.kind == .agent }) { chosen = [] }
        if !chosen.contains(candidate) { chosen.append(candidate) }
        query = ""
    }

    func unchoose(_ candidate: MentionCandidate) { chosen.removeAll { $0 == candidate } }

    var canStart: Bool {
        if working { return false }
        if isChannel { return !channelTitle.trimmingCharacters(in: .whitespaces).isEmpty }
        return !chosen.isEmpty
    }

    /// Finds or creates the conversation; answers its id (nil: failed, `failure` says why).
    func create() async -> String? {
        guard canStart else { return nil }
        working = true
        failure = nil
        defer { working = false }
        do {
            if isChannel {
                return try await chat.createConversation(
                    participantIds: chosen.map(\.id), title: channelTitle.trimmingCharacters(in: .whitespaces),
                    discoverable: discoverable)
            }
            if let agent = chosen.first, agent.kind == .agent {
                return try await chat.agentConversation(agentId: agent.id)
            }
            let ids = Set(chosen.map(\.id))
            if let existing = Conversation.existingDM(with: ids, in: rows(), me: me) { return existing.id }
            return try await chat.createConversation(participantIds: chosen.map(\.id), title: nil, discoverable: false)
        } catch {
            failure = error == .offline ? String(localized: "kernel.cannotReachTheServer") : String(localized: "native.chat.createFailed")
            return nil
        }
    }
}
