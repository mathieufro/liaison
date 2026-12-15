// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import XCTest

@testable import Liaison

/// The one-container rule (DesignSystem/CardSurface.swift): a card is never drawn inside
/// another card, and never stacked inside a system rounded group.
final class CardRuleTests: XCTestCase {
    func testANestedCardDrawsNoChrome() {
        XCTAssertTrue(CardSurface.drawsChrome(insideCard: false), "the outermost card draws its surface")
        XCTAssertFalse(CardSurface.drawsChrome(insideCard: true), "a card inside a card lays out flat")
    }

    /// Every Swift file of the app, by path relative to the app folder.
    private func appSources(file: String = #filePath) throws -> [(path: String, text: String)] {
        let app = URL(fileURLWithPath: file).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("Liaison")
        guard let walker = FileManager.default.enumerator(at: app, includingPropertiesForKeys: nil) else {
            throw XCTSkip("app sources not found at \(app.path)")
        }
        var out: [(String, String)] = []
        for case let url as URL in walker where url.pathExtension == "swift" {
            out.append((String(url.path.dropFirst(app.path.count + 1)), try String(contentsOf: url, encoding: .utf8)))
        }
        XCTAssertGreaterThan(out.count, 100, "the scan reads the app's sources")
        return out
    }

    func testOnlyTheKitPaintsACardSurface() throws {
        for (path, text) in try appSources() where !path.hasSuffix("DesignSystem/CardSurface.swift") {
            XCTAssertFalse(
                text.contains(".background(LiaisonColor.cardBackground"),
                "\(path) paints a card surface of its own: use .liaisonCard()")
        }
    }

    func testCardsGoInAListOnlyThroughCardRow() throws {
        let cards = ["ApprovalCardView(", "ApprovalCard(", "ScopeRequestRow(", "SecretRequestCard(", "BugDraftCard(", "PushOfferCard("]
        for (path, text) in try appSources() {
            let lines = text.components(separatedBy: "\n")
            for (index, line) in lines.enumerated() where cards.contains(where: line.contains) {
                let window = lines[(index + 1)..<min(lines.count, index + 5)]
                XCTAssertFalse(
                    window.contains { $0.contains(".listRowBackground(") },
                    "\(path):\(index + 1) places a card in a list row by hand: use .cardRow()")
            }
        }
    }
}
