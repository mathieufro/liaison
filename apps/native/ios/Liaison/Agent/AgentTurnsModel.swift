// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation

/// The live agent turns of one conversation, from the core AgentStream reducer: one block per
/// agent (several agents at once each stream into their own), seeded when the conversation
/// opens mid-turn and reseeded after a reconnect, a seq gap or an unsequenced frame (D11).
///
/// The conversation screen plugs it in through this narrow interface: `start()` while it is on
/// screen, `messagesLoaded`/`messageCreated` with the agent replies it holds (a landed reply
/// ends its live block, so the persisted message takes its place), `live` to draw (read only by
/// the live section, so a streamed delta redraws that section alone), `working` for the header
/// (it changes only when a turn starts or ends), and `agentName(for:)` from its participants.
@MainActor
@Observable
final class AgentTurnsModel {
    let threadId: String
    private let client: AgentClient
    private(set) var live: [AgentTurn] = []

    /// Persisted replies already read as turns, by message id (the metadata crosses the
    /// Kotlin bridge and is parsed once per version, not on every redraw of the list).
    @ObservationIgnored private var persisted: [String: (content: String?, metadata: String?, turn: AgentTurn)] = [:]

    init(threadId: String, client: AgentClient) {
        self.threadId = threadId
        self.client = client
    }

    /// Runs while the conversation is on screen (`.task`): seeds, then follows the reducer.
    /// Ends when that task is cancelled, which closes the conversation in the core.
    func start() async {
        let stream = client.liveTurns(threadId: threadId)
        await client.seedTurns(threadId: threadId)
        for await turns in stream {
            if turns != live { live = turns }
            noteWorking()
        }
    }

    func messagesLoaded(_ messages: [LandedAgentMessage]) { client.messagesLoaded(threadId: threadId, messages) }
    func messageCreated(_ message: LandedAgentMessage) { client.messageCreated(threadId: threadId, message) }

    /// A persisted agent reply drawn with the live block's view.
    func persistedTurn(id: String, agentId: String?, content: String?, metadataJSON: String?) -> AgentTurn {
        if let hit = persisted[id], hit.content == content, hit.metadata == metadataJSON { return hit.turn }
        let turn = client.persistedTurn(id: id, agentId: agentId, content: content, metadataJSON: metadataJSON)
        persisted[id] = (content, metadataJSON, turn)
        return turn
    }

    /// Whether an agent is working here (the conversation's "working" state).
    /// Set only when it changes, so a delta does not redraw what reads it.
    private(set) var working = false
    private func noteWorking() {
        let now = live.contains { $0.isLive }
        if now != working { working = now }
    }
}
