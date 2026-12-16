// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// addon-slot:<app>:invoicing.document_detail:<tab> on iOS: a frame's slot anchor (the invoicing
/// document's Shipment tab) resolves against the slot's panels for this person and opens the
/// contribution's own view as a pushed screen; a contribution the person does not see opens nothing.
@MainActor
final class SlotAnchorTests: XCTestCase {
    func testASlotAnchorOpensTheContributionTheSlotListsForThePerson() async throws {
        let service = StubAddOnsService()
        let addOns = AddOnsModel(service: service)
        let anchor = SlotAnchor(slot: "invoicing.document_detail.tabs", app: "parity-fixture", contribution: "fixture-panel", entityId: "doc-1")
        await addOns.loadCards(slot: anchor.slot, forTool: nil)
        XCTAssertEqual(service.slotReads, ["invoicing.document_detail.tabs"])
        let dir = try XCTUnwrap(addOns.directory)
        let cards = addOns.cards[AddOnsModel.slotKey(anchor.slot, nil)] ?? []
        let card = try XCTUnwrap(dir.slotAnchorCard(anchor: anchor, cards: cards))
        XCTAssertEqual(card.component, "Fixture")
        let view = dir.slotView(card: card, entityId: anchor.entityId, hostProps: [:])
        XCTAssertEqual(view.exportName, "Fixture")
        XCTAssertNil(dir.slotAnchorCard(anchor: SlotAnchor(slot: anchor.slot, app: "no-ui", contribution: "hidden", entityId: "doc-1"), cards: cards),
                     "an app that does not draw here opens nothing")
    }

    func testTheStandInRouterRecordsTheSlotItWasAskedToOpen() {
        let nav = StubAppHostNavigation()
        nav.openSlot(SlotAnchor(slot: "invoicing.document_detail.tabs", app: "shipping", contribution: "shipment", entityId: "doc-1"))
        XCTAssertEqual(nav.paths, ["slot:shipping:shipment:doc-1"])
    }
}
