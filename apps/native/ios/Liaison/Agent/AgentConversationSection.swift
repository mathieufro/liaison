// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// The live agent blocks of a conversation, each in its own block (several agents at once),
/// drawn under the conversation's messages. The conversation screen owns the model and names
/// the agents from its participants.
struct AgentConversationSection: View {
    let model: AgentTurnsModel
    let desk: AgentDesk?
    /// A chat with one agent draws its turns with no name line (the conversation names it once).
    var style: MessageRow.ChatStyle = .log
    let agentName: (String?) -> String

    var body: some View {
        ForEach(model.live) { turn in
            LiveAgentRow(turn: turn, agentName: agentName(turn.agentId), desk: desk, style: style)
        }
    }
}

/// A live turn laid out as the message it becomes (avatar column, author line, the turn), so
/// the landed reply takes its place without the row moving.
struct LiveAgentRow: View {
    let turn: AgentTurn
    let agentName: String
    let desk: AgentDesk?
    var style: MessageRow.ChatStyle = .log
    @ScaledMetric(relativeTo: .body) private var avatarSize: CGFloat = 34

    @ViewBuilder
    var body: some View {
        if style == .agentChat { answer } else { logRow }
    }

    /// In a chat with one agent: the answer full width, laid out as the landed answer row is.
    /// VoiceOver still hears who writes it.
    private var answer: some View {
        VStack(alignment: .leading, spacing: 4) {
            Color.clear
                .frame(maxWidth: .infinity, minHeight: 1, maxHeight: 1)
                .accessibilityElement()
                .accessibilityLabel(Text(verbatim: LiaisonStrings.agentAvatarLabel(agentName)))
                .accessibilityIdentifier("agent-turn-\(turn.id).author")
            AgentTurnView(turn: turn, agentName: agentName, desk: desk, showsHeader: false)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 2)
    }

    private var logRow: some View {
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
