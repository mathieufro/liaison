// SPDX-License-Identifier: FSL-1.1-ALv2
import LiaisonCore
import XCTest

@testable import Liaison

/// Kotlin/Native hands a JsonObject or JsonArray to Swift as an NSDictionary / NSArray, so a
/// `Map<String, JsonElement>` field read in Swift as `[String: JsonElement]` traps on its first
/// nested value. These decode real wire shapes with nested values through the mappers the live
/// clients use (P8 walk: Home crashed on an approval whose payload held a list).
final class NestedJsonBridgeTests: XCTestCase {
    private func decode<T>(_ serializer: Kotlinx_serialization_coreKSerializer, _ json: String) -> T {
        // swiftlint:disable:next force_cast
        CommonKt.ContractJson.decodeFromString(deserializer: serializer, string: json) as! T
    }

    func testAnApprovalWithAListAndAnObjectInItsPayloadMaps() {
        let item: ListApprovalsDataItem = decode(ListApprovalsDataItem.companion.serializer(), """
        {"id":"a1","handle":"AP-1","toolName":"tickets:reply","status":"pending","createdAt":"2026-12-02 16:00:00.000+00",
         "expiresAt":"2026-12-03T16:00:00Z","payloadHash":"h","threadId":"t1","originatingThreadId":"t1",
         "notifyUserIds":[],"editableFields":[],"requestedBy":{"id":"u1"},"requester":{"id":"u1","kind":"agent","name":"Support"},
         "summary":{"kind":"social","title":"Reply publicly","lines":["@Jo wrote: <external-content source=\\"untrusted\\">\\nIn stock?\\n</external-content>"]},
         "currentPayload":{"ticketId":"T-9","to":["a@example.test","b@example.test"],"options":{"cc":true},"n":3}}
        """)
        let approval = AgentCoreMapping.approval(item)
        let payload = Dictionary(uniqueKeysWithValues: approval.payload.map { ($0.key, $0.value) })
        XCTAssertEqual(payload["to"], .array([.string("a@example.test"), .string("b@example.test")]))
        XCTAssertEqual(payload["options"], .object(["cc": .bool(true)]))
        XCTAssertEqual(payload["ticketId"], .string("T-9"))
        // Outside text the summarizer fenced for the agent reads without the fence tags.
        XCTAssertEqual(approval.lines, ["@Jo wrote:\n“In stock?”"])
        XCTAssertEqual(JSONValue.parse(SwiftJson.shared.approvalPayload(item: item))?["ticketId"]?.string, "T-9")
    }

    @MainActor
    func testAMessageWhoseMetadataHoldsAQuoteAndATimelineMaps() {
        let m: ListThreadMessagesDataItem = decode(ListThreadMessagesDataItem.companion.serializer(), """
        {"id":"m1","threadId":"t1","authorId":"agent-1","authorType":"agent","createdAt":"2026-12-02T16:00:00Z",
         "alsoInChannel":false,"attachments":[],"reactions":[],"replyAuthors":[],"replyCount":0,"content":"Done",
         "metadata":{"turnId":"turn-1","timeline":[{"kind":"text","text":"Done"}],
                     "quote":{"messageId":"m0","excerpt":"Can you check?","authorName":"Elodie"}}}
        """)
        let message = LiveChatClient.message(m)
        XCTAssertEqual(message.quote?.messageId, "m0")
        XCTAssertEqual(message.quote?.authorName, "Elodie")
        XCTAssertEqual(message.turnId, "turn-1")
    }

    func testASessionTranscriptEventKeepsItsPayload() {
        let e: ListNodeSessionEventsDataEventsItem = decode(ListNodeSessionEventsDataEventsItem.companion.serializer(), """
        {"seq":6,"at":"2026-12-08T20:03:55.911Z","receivedAt":"2026-12-08T20:03:55.881Z","type":"tool_call",
         "payload":{"id":"toolu_1","name":"Read","input":{"file_path":"prices/2027-01.csv"}}}
        """)
        let event = LiveWorkspaceClient.event(e)
        XCTAssertEqual(event.seq, 6)
        XCTAssertEqual(event.payload.string("name"), "Read")
        XCTAssertEqual(event.payload["input"]?.string("file_path"), "prices/2027-01.csv")
        var transcript = Transcript()
        transcript.apply([event])
        guard case .tool(_, _, let name, let argument, _, _)? = transcript.items.first else { return XCTFail("no tool row") }
        XCTAssertEqual(name, "Read")
        XCTAssertEqual(argument, "prices/2027-01.csv")
    }

    func testASecretRequestWithANestedTargetMaps() {
        let r: GetSecretRequestData = decode(GetSecretRequestData.companion.serializer(), """
        {"id":"s1","kind":"connection","status":"pending","title":"Key","threadId":"t1","requestedBy":"u1",
         "createdAt":"2026-12-02T16:00:00Z","expiresAt":"2026-12-03T16:00:00Z","canCancel":true,"canSubmit":true,
         "destination":[],"fields":[],"fixed":{},"target":{"app":"stripe","scopes":["read","write"]}}
        """)
        let item = AgentCoreMapping.secretRequest(r)
        XCTAssertEqual(item.target["scopes"], .array([.string("read"), .string("write")]))
        XCTAssertEqual(item.target["app"], .string("stripe"))
    }

    /// An edited approval field that is a list or an object crosses as one value (`parseValue`),
    /// never inside a `[String: JsonElement]` read in Swift.
    func testAnEditedListOrObjectFieldCrossesAsOneValue() {
        XCTAssertEqual(SwiftJson.shared.text(element: SwiftJson.shared.parseValue(text: #"[1,"two"]"#)), #"[1,"two"]"#)
        XCTAssertEqual(SwiftJson.shared.text(element: SwiftJson.shared.parseValue(text: #"{"a":{"b":[1]}}"#)), #"{"a":{"b":[1]}}"#)
        XCTAssertEqual(SwiftJson.shared.text(element: SwiftJson.shared.parseValue(text: "3")), "3")
        XCTAssertNil(SwiftJson.shared.parseValue(text: "{not json"))
    }
}
