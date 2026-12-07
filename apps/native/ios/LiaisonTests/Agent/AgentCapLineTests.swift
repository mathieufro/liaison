// SPDX-License-Identifier: FSL-1.1-ALv2
@preconcurrency import LiaisonCore
import SwiftUI
import XCTest

@testable import Liaison

/// S14: an agent turn the server ends on the workspace's credit cap draws one calm line, the
/// admin manages it on the web, with nothing to buy: no plan, price, link or "upgrade", even
/// when the server's own message carries them. The frames run through the core's reducer as
/// the app runs it, and the line is read from the drawn view's accessibility tree.
@MainActor
final class AgentCapLineTests: XCTestCase {
    private let thread = "t-cap"
    private var reducer: AgentStreamReducer!

    override func setUp() async throws {
        RenderHarness.enableAccessibilityTree()
        reducer = SwiftAgentStreams.shared.reducer { _ in nil }
    }

    private func frame(_ action: String, seq: Int, _ extra: [String: Any] = [:]) {
        var data: [String: Any] = ["threadId": thread, "agentId": "a", "turnId": "tu", "seq": seq]
        data.merge(extra) { $1 }
        let json = String(data: try! JSONSerialization.data(withJSONObject: data), encoding: .utf8)!
        SwiftAgentStreams.shared.handle(reducer: reducer, action: action, dataJson: json)
    }

    /// The text of the turn's error line, as drawn.
    private func errorLine(_ turn: AgentTurn) -> String? {
        let (window, _) = RenderHarness.host(
            AgentTurnView(turn: turn, agentName: "Support", desk: nil), config: .init(typeSize: .large, scheme: .light))
        RenderHarness.settle(0.5)
        let nodes = RenderHarness.accessibilityNodes(window)
        window.isHidden = true
        return nodes.first { $0.id == "agent-turn-\(turn.id).error" }?.label
    }

    private func endedOn(code: String, message: String) throws -> AgentTurn {
        frame("start", seq: 1)
        frame("error", seq: 2, ["message": message, "code": code])
        let turn = try XCTUnwrap(AgentCoreMapping.liveTurns(reducer, threadId: thread).first { $0.agentId == "a" })
        XCTAssertEqual(turn.phase, .error)
        XCTAssertEqual(turn.errorCode, code)
        return turn
    }

    func testACreditCapSaysTheAdminManagesItOnTheWebWithNothingToBuy() throws {
        let turn = try endedOn(
            code: "credits_exhausted",
            message: "Out of agent usage. Upgrade to Pro or buy credits at https://liaison.sh/billing ($20).")
        let line = try XCTUnwrap(errorLine(turn), "the turn draws its error line")
        XCTAssertEqual(line, String(localized: "native.agent.capManagedOnWeb"))
        XCTAssertTrue(line.localizedCaseInsensitiveContains("on the web"), line)
        for word in ["upgrade", "pro", "buy", "purchase", "top up", "billing", "plan", "price", "http", "€", "$"] {
            XCTAssertFalse(
                line.range(of: "\\b\(NSRegularExpression.escapedPattern(for: word))\\b", options: [.regularExpression, .caseInsensitive]) != nil
                    || (word.count == 1 && line.contains(word)),
                "the cap line offers nothing to buy: \"\(word)\" in \"\(line)\"")
        }
    }

    func testAnyOtherFailureKeepsTheGenericLine() throws {
        let turn = try endedOn(code: "provider_error", message: "Upstream 500")
        XCTAssertEqual(errorLine(turn), String(localized: "native.agent.turnFailed"))
    }
}
