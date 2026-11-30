// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// The composer: "@" mentions from the members search, uploads through upload-url, PUT
/// (direct, else the relay) and confirm with progress, Send waiting for uploads, and the
/// new-conversation "To" field.
@MainActor
final class ComposerTests: XCTestCase {
    private var chat: FakeChatClient!

    override func setUp() async throws {
        chat = FakeChatClient()
    }

    private func composer() -> ComposerModel {
        let c = ComposerModel(chat: chat)
        c.mentionDebounce = .zero
        return c
    }

    func testAtOpensThePickerFromMembersAndInsertsAMentionToken() async {
        chat.memberResults = [MentionCandidate(id: "u2", label: "Amina Cherif", kind: .user)]
        chat.mentionResults = [
            MentionCandidate(id: "u3", label: "Lucas Pereira", kind: .user),
            MentionCandidate(id: "a2", label: "Support", kind: .agent),
            MentionCandidate(id: "t9", label: "Ops", kind: .thread),
        ]
        let c = composer()
        c.text = "Hi @"
        let members = await eventually { c.mentionCandidates.map(\.id) == ["u2"] }
        XCTAssertTrue(members, "a bare @ lists the members")
        c.text = "Hi @Lu"
        let found = await eventually { c.mentionCandidates.map(\.id) == ["u3", "a2"] }
        XCTAssertTrue(found, "people and agents only")
        XCTAssertTrue(chat.calls.contains("mentions:Lu"))
        c.pickMention(c.mentionCandidates[0])
        XCTAssertEqual(c.text, "Hi @[Lucas Pereira](user:u3) ")
        XCTAssertTrue(c.mentionCandidates.isEmpty)
    }

    func testMentionQueryNeedsAWordStart() {
        XCTAssertEqual(ChatText.mentionQuery(in: "@"), "")
        XCTAssertEqual(ChatText.mentionQuery(in: "ping @am"), "am")
        XCTAssertNil(ChatText.mentionQuery(in: "mail@example"))
        XCTAssertNil(ChatText.mentionQuery(in: "done"))
    }

    func testTypingIsThrottled() {
        let c = composer()
        var sent = 0
        c.onTyping = { sent += 1 }
        c.text = "a"
        c.text = "ab"
        c.text = "abc"
        XCTAssertEqual(sent, 1)
        c.typingInterval = 0
        c.text = "abcd"
        XCTAssertEqual(sent, 2)
    }

    func testUploadGoesUrlPutConfirmWithProgressAndRidesTheSend() async {
        let c = composer()
        c.attach(data: Data([1, 2, 3]), filename: "shot.png", mimeType: "image/png")
        if case .uploading = c.attachments[0].state {} else { XCTFail("starts uploading") }
        let done = await eventually { if case .done = c.attachments.first?.state { true } else { false } }
        XCTAssertTrue(done)
        XCTAssertEqual(chat.calls, ["uploadSession", "uploadUrl:sess-1:shot.png:image/png:3", "confirm:tok-shot.png:0"])
        XCTAssertEqual(chat.fakeTransport.puts.first?.url.host, "store.example")
        XCTAssertEqual(chat.fakeTransport.puts.first?.headers["Content-Type"], "image/png")
        XCTAssertTrue(c.canSend, "a file alone can be sent")
        let taken = c.take()
        XCTAssertEqual(taken.sessionId, "sess-1")
        XCTAssertEqual(taken.attachments.map(\.filename), ["shot.png"])
        XCTAssertTrue(c.attachments.isEmpty)
    }

    func testDirectPutRefusedFallsBackToTheRelayWithTheToken() async {
        chat.fakeTransport.statuses["store.example"] = 403
        let c = composer()
        c.attach(data: Data([1]), filename: "a.pdf", mimeType: "application/pdf")
        _ = await eventually { if case .done = c.attachments.first?.state { true } else { false } }
        XCTAssertEqual(chat.fakeTransport.puts.map { $0.url.host ?? "" }, ["store.example", "acme.example.com"])
        XCTAssertEqual(chat.fakeTransport.puts.last?.headers["Authorization"], "Bearer t")
    }

    func testFailedUploadSaysWhyBlocksSendAndRetries() async {
        chat.fakeTransport.throwFor = ["store.example", "acme.example.com"]
        let c = composer()
        c.text = "with a file"
        c.attach(data: Data([1]), filename: "a.pdf", mimeType: nil)
        let failed = await eventually { c.hasFailedUpload }
        XCTAssertTrue(failed)
        XCTAssertFalse(c.canSend, "send waits until the failed file is retried or removed")
        if case .failed(let reason) = c.attachments[0].state { XCTAssertFalse(reason.isEmpty) }
        chat.fakeTransport.throwFor = []
        c.retry(c.attachments[0].id)
        let done = await eventually { if case .done = c.attachments.first?.state { true } else { false } }
        XCTAssertTrue(done)
        XCTAssertTrue(c.canSend)
    }

    func testSendWhileUploadingQueuesAndGoesWhenFilesFinish() async {
        let model = ThreadModel(threadId: "t1", me: "me", chat: chat, composer: composer())
        model.composer.text = "files coming"
        model.composer.attach(data: Data([1]), filename: "a.png", mimeType: "image/png")
        await model.send()
        XCTAssertTrue(model.composer.sendQueued || chat.calls.contains { $0.hasPrefix("send:") })
        let sent = await eventually { self.chat.calls.contains("send:files coming:-:sess-1:-") }
        XCTAssertTrue(sent, "the queued message goes with the staging session once uploads settle")
    }

    func testRemovingAFileDropsIt() async {
        let c = composer()
        c.attach(data: Data([1]), filename: "a.png", mimeType: "image/png")
        c.remove(c.attachments[0].id)
        XCTAssertTrue(c.attachments.isEmpty)
    }

    private func allDone(_ c: ComposerModel) async -> Bool {
        await eventually { !c.isUploading && c.attachments.allSatisfy { if case .done = $0.state { true } else { false } } }
    }

    // ---- removed files never ride along (P3T-1) --------------------------------------

    func testARemovedFileIsDeletedFromTheSessionTheMessageNames() async {
        let c = composer()
        c.attach(data: Data([1]), filename: "keep.png", mimeType: "image/png")
        c.attach(data: Data([2]), filename: "drop.png", mimeType: "image/png")
        _ = await allDone(c)
        XCTAssertEqual(chat.calls.filter { $0 == "uploadSession" }.count, 1, "one session for files started together")
        c.remove(c.attachments.first { $0.filename == "drop.png" }!.id)
        _ = await allDone(c)
        let taken = c.take()
        XCTAssertEqual(taken.sessionId, "sess-1")
        XCTAssertEqual(chat.sessionFiles["sess-1"], ["f-tok-keep.png"], "the session holds only what the strip shows")
        XCTAssertTrue(chat.calls.contains("deleteFile:f-tok-drop.png"))
    }

    func testAFileRemovedWhileUploadingIsDeletedOnceConfirmed() async {
        chat.fakeTransport.putDelay = .milliseconds(150)
        let c = composer()
        c.attach(data: Data([1]), filename: "keep.png", mimeType: "image/png")
        c.attach(data: Data([2]), filename: "drop.png", mimeType: "image/png")
        _ = await eventually { self.chat.fakeTransport.puts.count == 2 }
        c.remove(c.attachments.first { $0.filename == "drop.png" }!.id)
        _ = await eventually { self.chat.calls.contains("deleteFile:f-tok-drop.png") }
        _ = await allDone(c)
        XCTAssertEqual(c.take().sessionId, "sess-1")
        XCTAssertEqual(chat.sessionFiles["sess-1"], ["f-tok-keep.png"])
    }

    func testAFailedDeleteMovesTheKeptFilesToANewSession() async {
        let c = composer()
        c.attach(data: Data([1]), filename: "keep.png", mimeType: "image/png")
        c.attach(data: Data([2]), filename: "drop.png", mimeType: "image/png")
        _ = await allDone(c)
        chat.deleteFailures = [.offline]
        c.remove(c.attachments.first { $0.filename == "drop.png" }!.id)
        _ = await eventually { self.chat.calls.contains("uploadSession") && self.chat.calls.filter { $0 == "uploadSession" }.count == 2 }
        let settled = await allDone(c)
        XCTAssertTrue(settled)
        let taken = c.take()
        XCTAssertEqual(taken.sessionId, "sess-2", "the session still holding the removed file is never sent")
        XCTAssertEqual(chat.sessionFiles["sess-2"], ["f-tok-keep.png"])
    }

    func testASendWaitsForTheDeleteOfARemovedFile() async {
        chat.deleteDelay = .milliseconds(200)
        let model = ThreadModel(threadId: "t1", me: "me", chat: chat, composer: composer())
        model.composer.attach(data: Data([1]), filename: "keep.png", mimeType: "image/png")
        model.composer.attach(data: Data([2]), filename: "drop.png", mimeType: "image/png")
        _ = await allDone(model.composer)
        model.composer.remove(model.composer.attachments.first { $0.filename == "drop.png" }!.id)
        model.composer.text = "here"
        await model.send()
        XCTAssertTrue(model.composer.sendQueued, "queued while the delete runs")
        let sent = await eventually { self.chat.calls.contains("send:here:-:sess-1:-") }
        XCTAssertTrue(sent)
        XCTAssertEqual(chat.sessionFiles["sess-1"], ["f-tok-keep.png"])
    }

    // ---- the relay's token (P3T-3) ----------------------------------------------------

    func testTheRelayUsesTheHeldTokenAndRefreshesOnlyAfterA401() async {
        chat.uploadDirect = false
        chat.fakeTransport.statusQueue["acme.example.com"] = [401]
        let c = composer()
        c.attach(data: Data([1]), filename: "a.pdf", mimeType: "application/pdf")
        _ = await allDone(c)
        XCTAssertEqual(chat.calls.filter { $0.hasPrefix("relayHeaders") }, ["relayHeaders:false", "relayHeaders:true"])
        XCTAssertEqual(chat.fakeTransport.puts.map { $0.headers["Authorization"] ?? "" }, ["Bearer t", "Bearer t2"])
        // A second file with the token working: no refresh at all.
        c.attach(data: Data([2]), filename: "b.pdf", mimeType: "application/pdf")
        _ = await allDone(c)
        XCTAssertEqual(chat.calls.filter { $0 == "relayHeaders:true" }.count, 1, "never a refresh per upload")
    }

    /// P3T-20: a file over the size cap is refused before it is uploaded (and, from the
    /// pickers, before it is read): it shows as too large and retry cannot resend it.
    func testAFileOverTheCapIsRefusedBeforeAnyUpload() async {
        let c = composer()
        c.maxFileBytes = 4
        c.attach(data: Data([1, 2, 3, 4, 5]), filename: "big.mov", mimeType: "video/quicktime")
        guard case .failed(let reason) = c.attachments.first?.state else { return XCTFail("not refused") }
        XCTAssertEqual(reason, String(localized: "native.chat.fileTooLarge"))
        XCTAssertTrue(c.attachments[0].data.isEmpty, "the bytes are not kept")
        c.retry(c.attachments[0].id)
        try? await Task.sleep(for: .milliseconds(50))
        XCTAssertFalse(chat.calls.contains { $0.hasPrefix("uploadUrl") || $0 == "uploadSession" })
        XCTAssertFalse(c.canSend)
    }

    // ---- new conversation -----------------------------------------------------------

    private let me = ChatParticipant(id: "me", name: "Elodie", isAgent: false)
    private let amina = ChatParticipant(id: "u2", name: "Amina Cherif", isAgent: false)

    func testToFieldOffersExistingConversationsThenAgentsAndPeople() async {
        let rows = [ThreadRow(id: "dm", participants: [me, amina])]
        chat.mentionResults = [
            MentionCandidate(id: "u2", label: "Amina Cherif", kind: .user),
            MentionCandidate(id: "a2", label: "Amina's agent", kind: .agent),
        ]
        let model = NewConversationModel(isChannel: false, me: "me", chat: chat) { rows }
        model.debounce = .zero
        model.query = "amina"
        _ = await eventually { !model.people.isEmpty }
        XCTAssertEqual(model.conversations.map(\.id), ["dm"])
        XCTAssertEqual(model.people.map(\.id), ["u2"])
        XCTAssertEqual(model.agents.map(\.id), ["a2"])
    }

    func testExistingDmWithThoseExactPeopleOpensInsteadOfATwin() async {
        let rows = [ThreadRow(id: "dm", participants: [me, amina])]
        let model = NewConversationModel(isChannel: false, me: "me", chat: chat) { rows }
        model.choose(MentionCandidate(id: "u2", label: "Amina Cherif", kind: .user))
        let id = await model.create()
        XCTAssertEqual(id, "dm")
        XCTAssertFalse(chat.calls.contains { $0.hasPrefix("create:") })
    }

    func testSeveralPeopleMakeAGroupAndAnAgentOpensItsDm() async {
        let model = NewConversationModel(isChannel: false, me: "me", chat: chat) { [] }
        model.choose(MentionCandidate(id: "u2", label: "Amina", kind: .user))
        model.choose(MentionCandidate(id: "u3", label: "Lucas", kind: .user))
        XCTAssertEqual(model.chosen.count, 2)
        let id = await model.create()
        XCTAssertEqual(id, "t-new")
        XCTAssertEqual(chat.calls.last, "create:u2,u3:-:false")
        model.choose(MentionCandidate(id: "a2", label: "Support", kind: .agent))
        XCTAssertEqual(model.chosen.map(\.id), ["a2"], "an agent DM is the user and that agent")
        let agentThread = await model.create()
        XCTAssertEqual(agentThread, "t-agent")
    }

    func testNewChannelNeedsATitle() async {
        let model = NewConversationModel(isChannel: true, me: "me", chat: chat) { [] }
        XCTAssertFalse(model.canStart)
        model.channelTitle = "Launch"
        model.discoverable = false
        XCTAssertTrue(model.canStart)
        _ = await model.create()
        XCTAssertEqual(chat.calls.last, "create::Launch:false")
    }

    func testCreateFailureIsSaid() async {
        let model = NewConversationModel(isChannel: true, me: "me", chat: chat) { [] }
        model.channelTitle = "Launch"
        chat.failNext = .server
        let id = await model.create()
        XCTAssertNil(id)
        XCTAssertNotNil(model.failure)
    }

    // ---- text ----------------------------------------------------------------------------

    func testPlainPreviewAndSegments() {
        XCTAssertEqual(
            ChatText.plain("Hi @[Lucas Pereira](user:u3), see **this** [doc](https://x.y)\n> quoted"),
            "Hi @Lucas Pereira, see this doc quoted")
        XCTAssertEqual(ChatText.segments("a @[B\\]c](user:1) d"), [.text("a "), .mention(label: "@B]c", target: "user:1"), .text(" d")])
        XCTAssertEqual(
            ChatText.mentionToken(MentionCandidate(id: "a9", label: "Ops [bot]", kind: .agent)), "@[Ops \\[bot\\]](agent:a9)")
    }

    func testDisplayNamesLocaliseAgentNames() {
        XCTAssertEqual(DisplayName.of("Elodie's agent"), String(format: String(localized: "kernel.agents.ownersAgent"), "Elodie"))
        XCTAssertEqual(DisplayName.of("Personal agent"), String(localized: "kernel.agents.kindPersonal"))
        XCTAssertEqual(DisplayName.of("Amina Cherif"), "Amina Cherif")
    }
}
