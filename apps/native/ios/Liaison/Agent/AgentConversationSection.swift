// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// The live agent blocks of a conversation, each in its own block (several agents at once),
/// drawn under the conversation's messages. The conversation screen owns the model and names
/// the agents from its participants.
struct AgentConversationSection: View {
    let model: AgentTurnsModel
    let desk: AgentDesk?
    let agentName: (String?) -> String

    var body: some View {
        ForEach(model.live) { turn in
            LiveAgentRow(turn: turn, agentName: agentName(turn.agentId), desk: desk)
        }
    }
}

/// A live turn laid out as the message it becomes (avatar column, author line, the turn), so
/// the landed reply takes its place without the row moving.
struct LiveAgentRow: View {
    let turn: AgentTurn
    let agentName: String
    let desk: AgentDesk?
    @ScaledMetric(relativeTo: .body) private var avatarSize: CGFloat = 34

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Avatar(name: agentName, isAgent: true, baseSize: 34)
                .frame(width: avatarSize)
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(verbatim: agentName)
                        .font(.subheadline.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                    Text("native.kit.agentBadge")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(LiaisonColor.accent)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 1)
                        .background(LiaisonColor.accentWash, in: Capsule())
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("agent-turn-\(turn.id).author")
                AgentTurnView(turn: turn, agentName: agentName, desk: desk, showsHeader: false)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 16)
        .padding(.top, 10)
        .padding(.bottom, 2)
    }
}
