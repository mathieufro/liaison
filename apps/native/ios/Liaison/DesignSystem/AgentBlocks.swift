// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

enum ToolCallState: Equatable {
    case running, succeeded, failed

    var labelKey: LocalizedStringKey {
        switch self {
        case .running: "native.kit.toolRunning"
        case .succeeded: "native.kit.toolSucceeded"
        case .failed: "native.kit.toolFailed"
        }
    }
}

/// One tool an agent ran: name and state on a header that toggles the input
/// and result below it. Failure is a symbol and a word, not a red card.
struct ToolCallCard: View {
    let id: String
    let toolName: String
    let state: ToolCallState
    var input: String?
    var result: String?

    @State private var expanded: Bool

    init(
        id: String, toolName: String, state: ToolCallState, input: String? = nil, result: String? = nil,
        initiallyExpanded: Bool = false
    ) {
        self.id = id
        self.toolName = toolName
        self.state = state
        self.input = input
        self.result = result
        _expanded = State(initialValue: initiallyExpanded)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button {
                withAnimation(.snappy) { expanded.toggle() }
            } label: {
                HStack(alignment: .center, spacing: 10) {
                    stateIcon
                    VStack(alignment: .leading, spacing: 1) {
                        Text(toolName)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.primary)
                            .fixedSize(horizontal: false, vertical: true)
                            .layoutProbe("\(id).name")
                        Text(state.labelKey)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if hasDetails {
                        Image(systemName: "chevron.down")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.tertiary)
                            .rotationEffect(.degrees(expanded ? 180 : 0))
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!hasDetails)
            .accessibilityElement(children: .combine)
            .accessibilityHint(expanded ? Text("native.kit.hideDetails") : Text("native.kit.showDetails"))
            .accessibilityIdentifier("\(id).toggle")

            if expanded {
                if let input { detail("native.kit.toolInput", input, probe: "input") }
                if let result { detail("native.kit.toolResult", result, probe: "result") }
            }
        }
        .padding(14)
        .background(LiaisonColor.cardBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.card, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }

    private var hasDetails: Bool { input != nil || result != nil }

    @ViewBuilder private var stateIcon: some View {
        switch state {
        case .running:
            ProgressView().controlSize(.small)
        case .succeeded:
            Image(systemName: "checkmark.circle").foregroundStyle(.secondary)
        case .failed:
            Image(systemName: "exclamationmark.circle").foregroundStyle(.primary)
        }
    }

    private func detail(_ title: LocalizedStringKey, _ body: String, probe: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            Text(body)
                .font(.caption.monospaced())
                .foregroundStyle(.primary)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .layoutProbe("\(id).\(probe)")
        }
        .padding(10)
        .background(LiaisonColor.wellBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("\(id).\(probe)")
    }
}

/// An agent's reasoning: open and live while it streams, folded to one line
/// once it ends; the person can open or fold it either way.
struct ThinkingBlock: View {
    let id: String
    let text: String
    let isStreaming: Bool

    /// The person's choice; nil follows the stream (open while streaming).
    @State private var userExpanded: Bool?

    private var isExpanded: Bool { userExpanded ?? isStreaming }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.snappy) { userExpanded = !isExpanded }
            } label: {
                HStack(spacing: 8) {
                    if isStreaming {
                        ProgressView().controlSize(.mini)
                        Text("native.kit.thinking")
                    } else {
                        Image(systemName: "brain")
                        Text("native.kit.reasoning")
                    }
                    Image(systemName: "chevron.down")
                        .font(.caption2.weight(.semibold))
                        .rotationEffect(.degrees(isExpanded ? 180 : 0))
                }
                .font(.subheadline.weight(.medium))
                .foregroundStyle(.secondary)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityHint(isExpanded ? Text("native.kit.hideDetails") : Text("native.kit.showDetails"))
            .accessibilityIdentifier("\(id).toggle")

            if isExpanded {
                HStack(alignment: .top, spacing: 10) {
                    Capsule()
                        .fill(LiaisonColor.accent.opacity(0.35))
                        .frame(width: 3)
                    Text(text)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .layoutProbe("\(id).text")
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("\(id).text")
            }
        }
        .onChange(of: isStreaming) { _, streaming in
            // The stream ended: fold it unless the person chose otherwise mid-stream.
            if !streaming, userExpanded != true { userExpanded = nil }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }
}
