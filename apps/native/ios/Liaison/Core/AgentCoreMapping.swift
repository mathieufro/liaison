// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// The core's agent and approval values as Swift values (shared by the live client and the
/// UI-test stand-in, which runs the same core reducer).
enum AgentCoreMapping {
    static func json(_ element: Kotlinx_serialization_jsonJsonElement?) -> JSONValue? {
        JSONValue.parse(SwiftJson.shared.text(element: element))
    }

    static func turn(id: String, agentId: String?, replaced: Bool, state: AgentStreamState) -> AgentTurn {
        let phase: AgentTurnPhase = switch state.state {
        case .idle: .idle
        case .streaming: .streaming
        case .complete: .complete
        case .error: .error
        }
        let calls = state.toolCalls.map(toolCall)
        var timeline: [AgentTimelineItem] = []
        for (index, entry) in state.timeline.enumerated() {
            let itemId = entry.itemId ?? "\(index)"
            switch onEnum(of: entry) {
            case .reasoning(let r): timeline.append(.reasoning(id: "r-\(itemId)", text: r.text))
            case .text(let t): timeline.append(.text(id: "t-\(itemId)", text: t.text))
            case .tool(let t): timeline.append(.tool(id: "c-\(t.toolCallId)", toolCallId: t.toolCallId))
            }
        }
        // An older server sends no timeline: reasoning, then the calls, then the text.
        if timeline.isEmpty {
            if !state.reasoning.isEmpty { timeline.append(.reasoning(id: "r-0", text: state.reasoning)) }
            timeline += calls.map { .tool(id: "c-\($0.id)", toolCallId: $0.id) }
            if !state.content.isEmpty { timeline.append(.text(id: "t-0", text: state.content)) }
        }
        return AgentTurn(
            id: id, agentId: agentId, replaced: replaced, phase: phase, content: state.content,
            reasoning: state.reasoning, reasoningStreaming: state.reasoningStreaming, toolCalls: calls,
            timeline: timeline, errorMessage: state.error?.message, errorCode: state.error?.code,
            turnId: state.turnId, askId: state.askId, replyRootId: state.replyRootId)
    }

    static func toolCall(_ c: LiaisonCore.ToolCallState) -> AgentToolCall {
        let status: AgentToolStatus = switch c.status {
        case .pending: .pending
        case .running: .running
        case .completed: .completed
        case .error: .error
        }
        return AgentToolCall(
            id: c.toolCallId, name: c.toolName, args: json(c.args), result: json(c.result), status: status,
            summary: c.summary, readOnly: c.readOnly?.boolValue, appLabel: c.appLabel,
            runningLabel: c.runningLabel, card: JSONValue.parse(SwiftJson.shared.toolCard(call: c)))
    }

    /// The live blocks of a thread, each keyed by its agent (and the turn a newer one replaced).
    static func liveTurns(_ reducer: AgentStreamReducer, threadId: String) -> [AgentTurn] {
        reducer.liveStreams(threadId: threadId).map { live in
            let key = "\(live.agentId ?? "agent")\(live.replaced ? "-\(live.stream.turnId ?? "replaced")" : "")"
            return turn(id: key, agentId: live.agentId, replaced: live.replaced, state: live.stream)
        }
    }

    /// Seeds a thread on the main thread (the reducer is confined there) and waits for it.
    static func seed(_ reducer: AgentStreamReducer, threadId: String, replace: Bool) async {
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            SwiftAgentStreams.shared.seed(reducer: reducer, threadId: threadId, replace: replace) {
                done.resume()
            }
        }
    }

    static func landed(_ m: LandedAgentMessage) -> LandedMessage {
        LandedMessage(
            id: m.id, authorType: m.authorType, authorAgentId: m.authorAgentId, turnId: m.turnId,
            content: m.content, carriesTimeline: m.carriesTimeline)
    }

    static func persisted(id: String, agentId: String?, content: String?, metadataJSON: String?) -> AgentTurn {
        let state = SwiftAgentStreams.shared.persistedTurn(content: content, metadataJson: metadataJSON, turnId: nil)
        return turn(id: id, agentId: agentId, replaced: false, state: state)
    }

    // ---- approvals and request cards -------------------------------------------------

    static func approval(_ a: ListApprovalsDataItem) -> ApprovalItem {
        let payload = (JSONValue.parse(SwiftJson.shared.approvalPayload(item: a))?.object ?? [:])
            .map { ApprovalField(key: $0.key, value: $0.value) }
            .sorted { $0.key < $1.key }
        let times = ReaderTimes.summary()
        return ApprovalItem(
            id: a.id, handle: a.handle, toolName: a.toolName, status: a.status.wire,
            title: a.summary?.title ?? a.toolName, subtitle: a.summary?.subtitle, lines: SummaryLines.shared.displayLines(lines: a.summary?.lines ?? []).map { SummaryLines.shared.localTimes(text: $0, times: times) },
            requesterName: a.requester.name, requesterKind: a.requester.kind.wire,
            createdAt: ISO8601.parse(a.createdAt), expiresAt: ISO8601.parse(a.expiresAt),
            payloadHash: a.payloadHash, payload: payload,
            editableFields: a.editableFields.map {
                ApprovalEditableField(field: $0.field, label: $0.label, widget: $0.widget.wire)
            },
            threadId: a.threadId, bundleId: a.bundleId, bundlePosition: a.bundlePosition.map { Int(truncating: $0) },
            approveScope: a.approveScope, resourceOwnerId: a.resourceOwnerId, lastFailureMessage: a.lastFailure?.message)
    }

    static func scopeRequest(_ r: ListScopeRequestsDataItem) -> ScopeRequestItem {
        // An agent's request names the agent, never the human it acts for.
        let requester = r.requestedByType == "agent" ? (r.agentName ?? r.requestedByName) : r.requestedByName
        return ScopeRequestItem(
            // The app(s) asked for, as the server names them (Android and the web title the card with it).
            id: r.id, status: r.status, requesterName: requester ?? "", appName: r.summary?.title.isEmpty == false ? r.summary?.title : nil,
            access: r.summary?.lines ?? r.requestedScopes, reason: r.reason, createdAt: ISO8601.parse(r.createdAt))
    }

    static func secretRequest(_ r: GetSecretRequestData) -> SecretRequestItem {
        SecretRequestItem(
            id: r.id, kind: r.kind, target: JSONValue.parse(SwiftJson.shared.secretTarget(request: r))?.object ?? [:], status: r.status, hint: r.hint,
            canSubmit: r.canSubmit, canCancel: r.canCancel,
            fields: r.fields.map { SecretField(name: $0.name, label: $0.label, secret: $0.secret, required: $0.required) },
            destination: r.destination.map { (name: $0.name, value: $0.value) }, fixed: r.fixed,
            agentName: r.agentName, requesterName: r.requesterName,
            connectProvider: r.connect?.provider?.wire, expiresAt: ISO8601.parse(r.expiresAt))
    }

    static func bugDraft(_ d: ListBugReportDraftsDataItem) -> BugDraftItem {
        let report = d.data.report
        return BugDraftItem(
            draftId: d.draftId, digest: d.digest, description: report.description_, page: report.page,
            userAgent: report.userAgent, reporterEmail: d.data.reporter?.email,
            attachments: report.attachments.map(\.filename),
            attachmentsNotSent: d.attachmentsNotSent.map(\.filename),
            serverErrors: (report.serverErrors ?? []).map { "\($0.signature) (\($0.count1h))" },
            logs: report.logs, logsTruncated: report.logsTruncated, sentMessageId: d.sentMessageId)
    }
}
