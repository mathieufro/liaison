// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// Which card a tool call draws, read from its result as the web reads it (ToolCallRow.tsx).
@MainActor
final class AgentToolCallTests: XCTestCase {
    private func call(_ name: String, _ result: String?, status: AgentToolStatus = .completed, readOnly: Bool? = nil) -> AgentToolCall {
        AgentToolCall(id: "c", name: name, args: nil, result: JSONValue.parse(result), status: status, readOnly: readOnly)
    }

    func testAGatedCallNamesItsApproval() {
        XCTAssertEqual(call("tickets__reply", #"{"blocked":true,"approvalRequestId":"a1"}"#).approvalId, "a1")
        XCTAssertEqual(call("tickets__reply", #"{"blocked":{"approvalRequestId":"a2"}}"#).approvalId, "a2")
        XCTAssertNil(call("tickets__reply", #"{"ok":true}"#).approvalId)
        XCTAssertEqual(call("kernel:approval_update_payload", #"{"id":"a3"}"#).approvalId, "a3")
        XCTAssertNil(call("kernel__approval_update_payload", #"{"id":"a3"}"#, status: .error).approvalId)
    }

    func testADispatchToTheComputerIsDrawnAtTheTurnsEnd() {
        let c = call("kernel__run_on_my_computer", #"{"blocked":true,"approvalRequestId":"d1"}"#)
        XCTAssertNil(c.approvalId)
        XCTAssertEqual(c.dispatchApprovalId, "d1")
    }

    func testRequestCards() {
        XCTAssertEqual(call("kernel__request_scope", #"{"requestId":"s1"}"#).scopeRequestId, "s1")
        XCTAssertEqual(call("kernel:request_secret", #"{"requestId":"k1"}"#).secretRequestId, "k1")
        XCTAssertNil(call("kernel__request_secret", #"{"requestId":"k1","card":"already_posted"}"#).secretRequestId)
        XCTAssertEqual(call("kernel__report_bug", #"{"awaitingConfirmation":true,"draftId":"d"}"#).bugDraftId, "d")
        XCTAssertNil(call("kernel__report_bug", #"{"draftId":"d"}"#).bugDraftId, "a report filed directly draws no draft card")
    }

    func testReadsRollUpButCardsStandAlone() {
        let reads = (1...3).map { i in
            AgentToolCall(id: "r\(i)", name: "tickets__get", args: nil, result: nil, status: .completed, readOnly: true)
        }
        let scope = AgentToolCall(
            id: "s", name: "kernel__request_scope", args: nil, result: JSONValue.parse(#"{"requestId":"s1"}"#),
            status: .completed, readOnly: true)
        let turn = AgentTurn(
            id: "t", agentId: "a", phase: .complete, content: "Done", reasoning: "", reasoningStreaming: false,
            toolCalls: reads + [scope],
            timeline: reads.map { .tool(id: "c-\($0.id)", toolCallId: $0.id) } + [.tool(id: "c-s", toolCallId: "s"), .text(id: "x", text: "Done")])
        let kinds = AgentTurnView.segments(of: turn).map { segment -> String in
            switch segment.kind {
            case .rollup(let calls): "rollup\(calls.count)"
            case .tool(let c): "tool:\(c.id)"
            case .text: "text"
            case .reasoning: "reasoning"
            }
        }
        XCTAssertEqual(kinds, ["rollup3", "tool:s", "text"])
    }

    func testMarkdownKeepsOnlyHttpsLinks() {
        let text = AgentMarkdown.attributed("[a](https://liaison.sh) and [b](javascript:alert(1)) **bold**")
        let links = text.runs.compactMap(\.link)
        XCTAssertEqual(links.map(\.absoluteString), ["https://liaison.sh"])
    }
}
