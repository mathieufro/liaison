// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// One agent's turn in a conversation (ui:agent-turn-stream, web AgentTurnBlock): the agent's
/// name with an "Agent" mark, then its timeline in order — the thinking block, tool rows
/// (reads rolled up, cards under the call that raised them), and the answer as Markdown —
/// then a working line while it runs, or "Interrupted" / the error in calm words.
/// A live block (from the core reducer) and a persisted reply draw through this same view,
/// so an ended turn becomes the persisted message in place.
struct AgentTurnView: View {
    let turn: AgentTurn
    /// The agent as the server names it ("Elodie's agent", "Support").
    let agentName: String
    let desk: AgentDesk?
    /// The agent's name line (off where the row draws its own: a persisted reply, the live row).
    var showsHeader = true

    @Environment(\.agentAnswerSurface) private var answerSurface

    private var testId: String { "agent-turn-\(turn.id)" }

    var body: some View {
        // 8 between the stages (thinking, tools, cards) and the answer.
        VStack(alignment: .leading, spacing: 8) { parts }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(testId)
    }

    @ViewBuilder private var parts: some View {
            if showsHeader { header }
            let all = segments
            ForEach(all) { segment in
                switch segment.kind {
                case .reasoning(let text):
                    // Only the live stage is in progress: the thinking still streaming is the
                    // timeline's last entry; an earlier one has finished (F125).
                    ThinkingSection(
                        id: "\(testId).thinking", text: text,
                        isStreaming: turn.reasoningStreaming && turn.isLive && segment.id == all.last?.id, isSummary: false)
                case .text(let text):
                    if answerSurface {
                        AgentAnswerSurface { AgentMarkdown(text: text, id: "\(testId).text") }
                    } else {
                        AgentMarkdown(text: text, id: "\(testId).text")
                    }
                case .rollup(let calls):
                    ToolRollupRow(calls: calls, id: "\(testId).rollup-\(segment.id)")
                case .tool(let call):
                    ToolCallRowView(call: call, turnId: turn.id, desk: desk)
                }
            }
            ForEach(turn.turnEndApprovalIds, id: \.self) { id in
                if let desk { InlineApprovalCard(approvalId: id, desk: desk) }
            }
            footer
    }

    private var header: some View {
        HStack(spacing: 8) {
            Avatar(name: agentName, isAgent: true, baseSize: 26)
            Text(verbatim: agentName)
                .font(.subheadline.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
            Text("native.agent.mark")
                .font(.caption2.weight(.semibold))
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(LiaisonColor.wellBackground, in: Capsule())
                .foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("\(testId).author")
    }

    @ViewBuilder
    private var footer: some View {
        switch turn.phase {
        case .streaming where !stageInProgress:
            HStack(spacing: 6) {
                ProgressView().controlSize(.mini)
                Text("kernel.generating").font(.caption).foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("\(testId).working")
        case .error:
            Label {
                Text(errorText).font(.subheadline).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            } icon: {
                Image(systemName: "exclamationmark.circle").foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("\(testId).error")
        default:
            EmptyView()
        }
    }

    /// A running tool or live thinking is its own indicator: the working line shows only while
    /// nothing else moves (web AgentTurnBlock `isGenerating`).
    private var stageInProgress: Bool {
        turn.reasoningStreaming || turn.toolCalls.contains { $0.status == .running || $0.status == .pending }
    }

    /// The error in calm words: an interrupted turn says so; a credit cap names no plan or URL (S14).
    private var errorText: LocalizedStringKey {
        switch turn.errorCode {
        case "interrupted", "aborted", "cancelled": "kernel.interrupted"
        case "credit_cap", "credits_exhausted", "budget_exceeded", "usage_limit", "org_credit_cap":
            "native.agent.capManagedOnWeb"
        default: "native.agent.turnFailed"
        }
    }

    // ---- the timeline as drawn segments ----------------------------------------------

    struct Segment: Identifiable {
        enum Kind {
            case reasoning(String)
            case text(String)
            case tool(AgentToolCall)
            case rollup([AgentToolCall])
        }
        let id: String
        let kind: Kind
    }

    /// The timeline in order; consecutive reads that draw nothing roll up into one line.
    var segments: [Segment] { Self.segments(of: turn) }

    static func segments(of turn: AgentTurn) -> [Segment] {
        var out: [Segment] = []
        var reads: [AgentToolCall] = []
        func flush() {
            guard !reads.isEmpty else { return }
            if reads.count == 1 {
                out.append(Segment(id: reads[0].id, kind: .tool(reads[0])))
            } else {
                out.append(Segment(id: reads[0].id, kind: .rollup(reads)))
            }
            reads = []
        }
        for item in turn.timeline {
            switch item {
            case .reasoning(let id, let text):
                flush()
                if !text.isEmpty || turn.reasoningStreaming { out.append(Segment(id: id, kind: .reasoning(text))) }
            case .text(let id, let text):
                flush()
                if !text.isEmpty { out.append(Segment(id: id, kind: .text(text))) }
            case .tool(_, let callId):
                guard let call = turn.toolCall(callId) else { continue }
                if call.isRolledUpRead && call.status != .running {
                    reads.append(call)
                } else {
                    flush()
                    out.append(Segment(id: call.id, kind: .tool(call)))
                }
            }
        }
        flush()
        return out
    }
}

/// The reasoning of a turn: a live "Thinking" label while it streams, collapsed by default,
/// "Thought" once done; it opens only when the person opens it.
struct ThinkingSection: View {
    let id: String
    let text: String
    let isStreaming: Bool
    let isSummary: Bool
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                withAnimation(.snappy) { expanded.toggle() }
            } label: {
                HStack(spacing: 6) {
                    if isStreaming {
                        ProgressView().controlSize(.mini).accessibilityIdentifier("agent-stage-spinner")
                        Text("kernel.thinking")
                    } else {
                        Image(systemName: "brain")
                        Text("kernel.thought")
                        if isSummary { Text("kernel.thoughtSummary").foregroundStyle(.tertiary) }
                    }
                    if !text.isEmpty {
                        Image(systemName: "chevron.down")
                            .font(.caption2.weight(.semibold))
                            .rotationEffect(.degrees(expanded ? 180 : 0))
                    }
                }
                .font(.subheadline.weight(.medium))
                .foregroundStyle(.secondary)
                .frame(minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(text.isEmpty)
            .accessibilityHint(expanded ? Text("native.kit.hideDetails") : Text("native.kit.showDetails"))
            .accessibilityIdentifier("\(id).toggle")

            if expanded && !text.isEmpty {
                HStack(alignment: .top, spacing: 10) {
                    Capsule().fill(LiaisonColor.accent.opacity(0.35)).frame(width: 3)
                    Text(verbatim: text)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("\(id).text")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }
}

/// The answer as Markdown (inline syntax; lines kept), one block per paragraph. Links open
/// only https addresses; anything else is dropped. A streaming answer grows at its end only,
/// so each closed paragraph is parsed once (cached) and a delta re-parses the open one.
struct AgentMarkdown: View {
    let text: String
    let id: String

    var body: some View {
        // 12 between paragraphs (the lines of a list stay at the text's own spacing).
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(Self.blocks(text).enumerated()), id: \.offset) { _, block in
                Text(block)
                    .font(.body)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .textSelection(.enabled)
        .environment(\.openURL, OpenURLAction { url in url.scheme == "https" ? .systemAction : .discarded })
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(id)
    }

    /// Paragraphs parsed (tests: how much work a delta costs).
    @MainActor static private(set) var parseCount = 0
    @MainActor private static let cache = NSCache<NSString, ParsedBlock>()

    @MainActor static func resetCache() {
        cache.removeAllObjects()
        parseCount = 0
    }

    /// The text's paragraphs (split on blank lines) as attributed strings.
    @MainActor static func blocks(_ text: String) -> [AttributedString] {
        let paragraphs = text.components(separatedBy: "\n\n").filter { !$0.isEmpty }
        return paragraphs.map { paragraph in
            if let hit = cache.object(forKey: paragraph as NSString) { return hit.value }
            parseCount += 1
            let parsed = attributed(paragraph)
            cache.setObject(ParsedBlock(parsed), forKey: paragraph as NSString)
            return parsed
        }
    }

    static func attributed(_ text: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(
            allowsExtendedAttributes: false, interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)
        var out = (try? AttributedString(markdown: text, options: options)) ?? AttributedString(text)
        // A link to anything but https is shown as plain text.
        for run in out.runs {
            if let link = run.link, link.scheme != "https" { out[run.range].link = nil }
        }
        return out
    }
}

/// One parsed paragraph in the Markdown cache.
final class ParsedBlock {
    let value: AttributedString
    init(_ value: AttributedString) { self.value = value }
}

/// Several reads in a row: "Used {{count}} tools", opening to each call.
struct ToolRollupRow: View {
    let calls: [AgentToolCall]
    let id: String
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                withAnimation(.snappy) { expanded.toggle() }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "checkmark.circle").foregroundStyle(.secondary)
                    Text(verbatim: calls.count == 1 ? L10n.t("kernel.agentUi.usedOneTool") : L10n.t("kernel.agentUi.usedTools", "\(calls.count)"))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.down")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.tertiary)
                        .rotationEffect(.degrees(expanded ? 180 : 0))
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("\(id).toggle")
            if expanded {
                ForEach(calls) { call in
                    ToolCallRowView(call: call, turnId: id, desk: nil)
                        .padding(.leading, 12)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }
}

/// One tool call: a compact row ("Reading Tickets", the server's summary or the tool's
/// name) that opens to its arguments and result, with the card it raised drawn under it.
struct ToolCallRowView: View {
    let call: AgentToolCall
    let turnId: String
    let desk: AgentDesk?
    @State private var expanded = false

    private var testId: String { "tool-\(call.id)" }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.snappy) { expanded.toggle() }
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    statusIcon
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: title)
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(.primary)
                            .fixedSize(horizontal: false, vertical: true)
                        if let state = stateLine {
                            Text(state).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    Spacer(minLength: 0)
                    if hasDetails {
                        Image(systemName: "chevron.down")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.tertiary)
                            .rotationEffect(.degrees(expanded ? 180 : 0))
                    }
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!hasDetails)
            .accessibilityElement(children: .combine)
            .accessibilityHint(expanded ? Text("native.kit.hideDetails") : Text("native.kit.showDetails"))
            .accessibilityIdentifier("\(testId).toggle")

            if expanded {
                if let args = call.args { detail("native.kit.toolInput", args.pretty, probe: "input") }
                if let result = call.result { detail("native.kit.toolResult", result.pretty, probe: "result") }
            }
            // Each raised card is a container of its own: stacked with a clear gap, never flush.
            VStack(alignment: .leading, spacing: 12) {
                if let card = call.card, call.approvalId == nil { ResultCardView(card: card, id: "\(testId).card") }
                cards
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(testId)
    }

    @ViewBuilder
    private var cards: some View {
        if let desk {
            if let id = call.approvalId {
                if call.status == .completed || call.status == .running {
                    InlineApprovalCard(approvalId: id, desk: desk)
                }
            }
            if let id = call.scopeRequestId { ScopeRequestCard(requestId: id, desk: desk) }
            if let id = call.secretRequestId { SecretRequestCard(requestId: id, desk: desk) }
            if let id = call.bugDraftId { BugDraftCard(draftId: id, desk: desk) }
        }
    }

    private var title: String {
        if call.status == .running, let running = call.runningLabel { return running }
        if let summary = call.summary { return summary }
        if call.readOnly == true, let app = call.appLabel {
            return L10n.t("native.agent.reading", app)
        }
        return call.displayName
    }

    private var stateLine: LocalizedStringKey? {
        if call.approvalId != nil { return "native.agent.waitingForApproval" }
        switch call.status {
        case .pending, .running: return "native.kit.toolRunning"
        case .error: return "native.kit.toolFailed"
        case .completed: return nil
        }
    }

    private var hasDetails: Bool { call.args != nil || call.result != nil }

    @ViewBuilder private var statusIcon: some View {
        switch call.status {
        case .pending, .running: ProgressView().controlSize(.mini).accessibilityIdentifier("agent-stage-spinner")
        case .completed: Image(systemName: call.approvalId != nil ? "hourglass" : "checkmark.circle").foregroundStyle(.secondary)
        case .error: Image(systemName: "exclamationmark.circle").foregroundStyle(.secondary)
        }
    }

    private func detail(_ title: LocalizedStringKey, _ body: String, probe: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            Text(verbatim: body)
                .font(.caption.monospaced())
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(10)
        .background(LiaisonColor.wellBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("\(testId).\(probe)")
    }
}

/// A server-resolved result card, drawn read-only from its title and lines (never as markup).
struct ResultCardView: View {
    let card: JSONValue
    let id: String

    var body: some View {
        let title = card.text("title")
        let lines = (card["lines"]?.array ?? []).compactMap(\.string)
        if title != nil || !lines.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                if let title { Text(verbatim: title).font(.subheadline.weight(.semibold)) }
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    Text(verbatim: line).font(.subheadline).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .liaisonCard()
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(id)
        }
    }
}
