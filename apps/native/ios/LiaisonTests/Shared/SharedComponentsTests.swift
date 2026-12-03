// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// P5 T5.2 shared components (charters ui:attachments, ui:share-dialog, the page editor):
/// the iOS models over the core's StagedUploads, ShareDraft and MarkdownDocument.
@MainActor
final class SharedComponentsTests: XCTestCase {
    // MARK: Share sheet

    private final class RecordingSharing: SharingService {
        var stored: ShareState
        var saves: [ShareState] = []
        var failSaves = false
        var loadError: Error?

        init(_ state: ShareState) { stored = state }

        func load(_ resource: ShareResource, id: String) async throws -> ShareState {
            if let loadError { throw loadError }
            return stored
        }

        func save(_ resource: ShareResource, id: String, state: ShareState) async throws -> ShareState {
            saves.append(state)
            if failSaves { throw CoreFailure.server }
            stored = state
            return state
        }

        func members(_ resource: ShareResource) async throws -> [ShareMember] { SharedSamples.members }
        func roles(_ resource: ShareResource) async throws -> [ShareRoleTarget] { SharedSamples.roles }
    }

    func testShareSheetSavesTheWholeSharingAndKeepsChoicesOnFailure() async {
        let service = RecordingSharing(SharedSamples.sharing(canManage: true))
        let model = ShareSheetModel(service: service, resource: .knowledgeDocument, id: SharedSamples.page)
        await model.load()
        XCTAssertEqual(model.members.count, 4)
        XCTAssertEqual(model.roles.count, 2)
        XCTAssertEqual(model.options.map(\.key), ["none", "viewer", "editor", "clevel"], "knowledge's own general access options")

        model.edit { $0.addPerson(userId: "u3") }
        model.edit { $0.setPersonRole(userId: "u2", role: .editor) }
        model.edit { $0.removeRole(roleId: "r1") }
        service.failSaves = true
        await model.save(offline: false)
        XCTAssertEqual(model.saveProblem, .failed)
        XCTAssertFalse(model.saved, "a failed save keeps the sheet")
        XCTAssertEqual(model.draft?.current.users.map(\.userId), ["u1", "u2", "u3"], "every choice kept")

        service.failSaves = false
        await model.save(offline: false)
        XCTAssertTrue(model.saved)
        XCTAssertEqual(service.saves.count, 2)
        XCTAssertEqual(service.saves[0], service.saves[1], "the retry sends the same full sharing")
        let sent = service.saves[1]
        XCTAssertEqual(sent.users.map(\.userId), ["u1", "u2", "u3"])
        XCTAssertEqual(sent.users.first { $0.userId == "u2" }?.role, .editor)
        XCTAssertTrue(sent.roles.isEmpty)
        XCTAssertEqual(sent.orgAccess, .viewer, "untouched parts go too: never a partial sharing")
    }

    func testShareSheetSendsNothingUnchangedOfflineOrForANonOwner() async {
        let owner = RecordingSharing(SharedSamples.sharing(canManage: true))
        let model = ShareSheetModel(service: owner, resource: .dashboard, id: "d1")
        await model.load()
        await model.save(offline: false)
        XCTAssertTrue(model.saved, "nothing changed: Done just closes")
        XCTAssertTrue(owner.saves.isEmpty)

        let offline = ShareSheetModel(service: owner, resource: .dashboard, id: "d1")
        await offline.load()
        offline.edit { $0.addPerson(userId: "u3") }
        await offline.save(offline: true)
        XCTAssertEqual(offline.saveProblem, .offline)
        XCTAssertTrue(owner.saves.isEmpty, "offline: refused, nothing queued")

        let reader = RecordingSharing(SharedSamples.sharing(canManage: false))
        let readOnly = ShareSheetModel(service: reader, resource: .knowledgeDocument, id: SharedSamples.page)
        await readOnly.load()
        readOnly.edit { $0.addPerson(userId: "u3") }
        XCTAssertEqual(readOnly.draft?.current.users.count, 2, "the core refuses a non-owner's edit")
        await readOnly.save(offline: false)
        XCTAssertTrue(reader.saves.isEmpty)
    }

    func testShareSheetLoadFailures() async {
        let service = RecordingSharing(SharedSamples.sharing(canManage: true))
        service.loadError = CoreFailure.rejected(status: 403, code: nil)
        let forbidden = ShareSheetModel(service: service, resource: .dashboardTable, id: "t1")
        await forbidden.load()
        XCTAssertEqual(forbidden.loadProblem, .forbidden)
        XCTAssertNil(forbidden.draft)
        service.loadError = CoreFailure.offline
        let offline = ShareSheetModel(service: service, resource: .dashboardTable, id: "t1")
        await offline.load()
        XCTAssertEqual(offline.loadProblem, .offline)
        XCTAssertEqual(offline.options.map(\.label).first, "kernel.dashboards.tables.access.none", "tables' own options")
    }

    // MARK: Staged uploads

    /// Uploads that land when the test says so.
    private final class HeldUploads {
        var pending: [(name: String, done: (String?, UploadRefusal?) -> KotlinUnit)] = []
        var discarded: [String] = []

        lazy var uploader = CallbackStagedUploader(
            uploadFile: { [unowned self] file, _, _, done in pending.append((file.name, done)) },
            discardFile: { [unowned self] id, done in
                discarded.append(id)
                _ = done(KotlinBoolean(bool: true))
            }
        )

        func land(_ name: String, id: String) {
            guard let i = pending.firstIndex(where: { $0.name == name }) else { return }
            _ = pending.remove(at: i).done(id, nil)
        }
    }

    private func settle(_ until: () -> Bool) async {
        for _ in 0..<200 where !until() { try? await Task.sleep(for: .milliseconds(10)) }
    }

    func testASendWaitsForUploadsAndNeverCarriesARemovedFile() async {
        let held = HeldUploads()
        let model = StagedUploadsModel(host: StagedUploadsHost(uploader: held.uploader, maxBytes: 1_000_000))
        let a = model.add(PickedAttachment(name: "a.pdf", mimeType: "application/pdf", data: Data([1, 2, 3])))
        let b = model.add(PickedAttachment(name: "b.jpg", mimeType: "image/jpeg", data: Data([4, 5])))
        await settle { held.pending.count == 2 }
        var sent: [String]?
        model.send(onFailed: { XCTFail("nothing failed") }, onReady: { sent = $0 })
        await settle { model.state.sendQueued }
        XCTAssertTrue(model.state.sendQueued, "Queued while the files upload")
        XCTAssertNil(sent)
        model.remove(b)
        held.land("a.pdf", id: "file-a")
        held.land("b.jpg", id: "file-b")
        await settle { sent != nil }
        XCTAssertEqual(sent, ["file-a"], "the removed file never goes")
        XCTAssertEqual(held.discarded, ["file-b"], "and its upload is deleted when it lands")
        XCTAssertEqual(model.state.files.map(\.localId), [a])
    }

    func testTooLargeAndFailedFilesStopTheSend() async {
        let held = HeldUploads()
        let model = StagedUploadsModel(host: StagedUploadsHost(uploader: held.uploader, maxBytes: 10))
        model.add(PickedAttachment(name: "big.mov", mimeType: "video/quicktime", data: Data(count: 11)))
        await settle { !model.state.files.isEmpty }
        let file = try? XCTUnwrap(model.state.files.first)
        XCTAssertEqual(file?.state, .failed)
        XCTAssertEqual(file?.canRetry, false, "too large: nothing to retry")
        XCTAssertEqual(refusalText("big.mov", file?.refusal), SharedText.format("knowledge.files.tooLarge", "big.mov"))
        var failed = false
        model.send(onFailed: { failed = true }, onReady: { _ in XCTFail("never sent with a failed file") })
        await settle { failed }
        XCTAssertTrue(failed)
        XCTAssertFalse(model.state.sendQueued)
    }

    func testRefusalsReadAsTheWebWordsThem() {
        XCTAssertEqual(refusalText("a.pdf", UploadRefusalTooLarge(limitMb: "25")), "a.pdf was not added: one file can be at most 25 MB.")
        XCTAssertEqual(refusalText("a.pdf", UploadRefusalStorageDown.shared), "a.pdf was not added: file storage is not available right now. Try again in a moment.")
        XCTAssertEqual(refusalText("a.pdf", UploadRefusalOffline.shared), SharedText.text("native.sharedFiles.offlineUpload"))
        XCTAssertEqual(refusalText("a.pdf", UploadRefusalFailed(reason: "virus found")), "Attachment failed: virus found")
        XCTAssertEqual(refusalText("a.pdf", nil), "Attachment failed: upload error")
        XCTAssertEqual(FileProblem.offline.text, "You are offline, and this file is not saved on this device.")
        XCTAssertEqual(SharedText.count("native.share.memberCount", 1), "1 member")
        XCTAssertEqual(SharedText.count("native.share.memberCount", 4), "4 members")
    }

    func testAttachmentKindsAndSymbols() {
        XCTAssertTrue(SharedSamples.files[2].isImage)
        XCTAssertEqual(fileSymbol(SharedSamples.files[0].kind), "doc.richtext")
        XCTAssertEqual(fileSymbol(SharedSamples.files[1].kind), "tablecells")
        XCTAssertEqual(fileSymbol(SharedSamples.files[4].kind), "doc.zipper")
    }

    func testBytesCrossTheBoundaryIntact() {
        let data = Data((0..<4096).map { UInt8($0 % 251) })
        let bytes = SwiftBytes.shared.of(data: data)
        XCTAssertEqual(bytes.size, 4096)
        XCTAssertEqual(SwiftBytes.shared.data(bytes: bytes) as Data, data)
        XCTAssertEqual(SwiftBytes.shared.of(data: Data()).size, 0)
    }

    // MARK: Editor

    func testAnUntouchedPageWritesBackByteForByte() {
        for body in [SharedSamples.body, "a\r\nb\r\n\r\n- x\r\n", "no newline at end", SharedSamples.unsupported] {
            XCTAssertEqual(MarkdownEditorState(body).markdown(), body)
        }
        let source = MarkdownEditorState(SharedSamples.unsupported)
        XCTAssertTrue(source.sourceMode, "a body the editor cannot tie to blocks opens as text")
        XCTAssertFalse(source.toRich(), "and stays there")
        XCTAssertTrue(source.stuckInSource)
    }

    /// P8-F25: a new page opened with no place to type its body.
    func testANewPageOffersOneEmptyParagraphThatWritesNothing() {
        let state = MarkdownEditorState("")
        XCTAssertFalse(state.sourceMode)
        XCTAssertEqual(state.doc.visibleBlocks.count, 1)
        XCTAssertEqual(state.markdown(), "")
        XCTAssertEqual(MarkdownEditorState(SharedSamples.body).markdown(), SharedSamples.body)
    }

    func testAnEditRewritesOnlyItsBlock() throws {
        let state = MarkdownEditorState(SharedSamples.body)
        let para = try XCTUnwrap(state.doc.visibleBlocks.first { $0.kind == .paragraph })
        let text = try XCTUnwrap(para.segments?.first?.text)
        let after = text + " Thanks."
        _ = state.edit(block: para, index: 0, before: text, after: after, caret: after.utf16.count)
        let out = state.markdown()
        XCTAssertTrue(out.contains("first, see [](knowledge:document:\(SharedSamples.page)). Thanks."))
        XCTAssertEqual(out.replacingOccurrences(of: " Thanks.", with: ""), SharedSamples.body, "nothing else moved")
    }

    func testEnterInAListItemStartsTheNextItem() throws {
        let state = MarkdownEditorState("- [ ] one\n")
        let list = try XCTUnwrap(state.doc.visibleBlocks.first)
        let result = state.edit(block: list, index: 0, before: "one", after: "one\n", caret: 4)
        XCTAssertNil(result, "Enter moved the caret to the new item")
        XCTAssertEqual(state.markdown(), "- [ ] one\n- [ ] \n")
        XCTAssertEqual(state.focus?.segment, 1)
    }

    func testABackspaceIntoAChipRemovesTheWholeToken() throws {
        let token = "@[Amina Cherif](\(SharedSamples.user))"
        let state = MarkdownEditorState("Ask \(token) now\n")
        let para = try XCTUnwrap(state.doc.visibleBlocks.first)
        let before = "Ask \(token) now"
        // A raw backspace that cut the token's last character.
        let cut = (before as NSString).replacingCharacters(in: NSRange(location: 4 + token.utf16.count - 1, length: 1), with: "")
        let result = try XCTUnwrap(state.edit(block: para, index: 0, before: before, after: cut, caret: 4 + token.utf16.count - 1))
        XCTAssertEqual(result.0, "Ask  now")
        XCTAssertEqual(result.1, 4)
        XCTAssertEqual(state.markdown(), "Ask  now\n")
    }

    func testTheSlashMenuConvertsTheBlock() throws {
        let state = MarkdownEditorState("Intro\n\nShipping\n")
        let para = try XCTUnwrap(state.doc.visibleBlocks.last)
        _ = state.edit(block: para, index: 0, before: "Shipping", after: "Shipping /head", caret: 14)
        let (_, query) = try XCTUnwrap(state.suggest)
        XCTAssertEqual(query.trigger, .slash)
        let keys = SlashMenu.shared.filter(query: query.text, files: false, pages: true) { key in
            let (t, w) = SlashWords.of(key)
            return KotlinPair(first: t as NSString, second: w as NSString)
        }
        XCTAssertEqual(keys.first, .heading1)
        state.pick(.heading2, sources: EditorSources(search: { _, _ in [] }))
        XCTAssertEqual(state.markdown(), "Intro\n\n## Shipping\n")
        XCTAssertNil(state.suggest)
    }

    func testAMentionPickWritesTheTokenNeverTheLabelAlone() throws {
        let state = MarkdownEditorState("Hi\n")
        let para = try XCTUnwrap(state.doc.visibleBlocks.first)
        _ = state.edit(block: para, index: 0, before: "Hi", after: "Hi @Ami", caret: 7)
        XCTAssertEqual(state.suggest?.query.trigger, .at)
        state.pick(EditorSuggestion(kind: .person, id: SharedSamples.user, label: "Amina Cherif"))
        XCTAssertEqual(state.markdown(), "Hi @[Amina Cherif](\(SharedSamples.user)) \n")
        let display = TokenDisplay(stored: "Hi @[Amina Cherif](\(SharedSamples.user)) ", pageTitle: { _ in nil }, pageFallback: "x", fileLabel: "y")
        XCTAssertEqual(display.shown, "Hi @Amina Cherif ")
    }

    func testSourceModeRoundTrips() {
        let state = MarkdownEditorState(SharedSamples.body)
        state.toSource()
        XCTAssertEqual(state.sourceText, SharedSamples.body)
        state.setSource(SharedSamples.body + "\nAdded line\n")
        XCTAssertTrue(state.toRich())
        XCTAssertEqual(state.markdown(), SharedSamples.body + "\nAdded line\n")
    }

    // MARK: Rendering

    func testComponentsRenderAtEveryTextSizeWithoutRawKeys() throws {
        let staged = StagedUploadsState(
            files: [
                StagedFile(localId: "s1", name: "Invoice-4412.pdf", mimeType: "application/pdf", sizeBytes: 210_000, state: .uploading, progress: 0.4, fileId: nil, refusal: nil),
                StagedFile(localId: "s2", name: "Scan.tiff", mimeType: "image/tiff", sizeBytes: 80_000_000, state: .failed, progress: 0, fileId: nil, refusal: UploadRefusalTooLarge(limitMb: "25")),
            ],
            discarding: 0, sendQueued: true
        )
        let fetcher = StubFileFetcher()
        let actions = FileActionsModel(fetcher: fetcher)
        let view = VStack(alignment: .leading, spacing: 16) {
            AttachmentStrip(items: SharedSamples.files, images: nil, onOpen: { _ in }, onOpenImage: { _, _ in })
            StagedFilesView(state: staged, onRetry: { _ in }, onRemove: { _ in })
            FileListView(state: .loaded(SharedSamples.files), offline: true, actions: actions.actions(), onRetry: {})
            FileListView(state: .failed, offline: false, actions: actions.actions(), onRetry: {})
            MarkdownView(markdown: SharedSamples.body, links: MarkdownLinks(pageTitle: SharedSamples.pageTitle))
        }
        for config in RenderConfig.all {
            let image = RenderHarness.snapshot(view, config: config)
            XCTAssertGreaterThan(RenderHarness.distinctColors(image), 20, "[\(config)] looks blank")
        }
        RenderHarness.enableAccessibilityTree()
        let (window, host) = RenderHarness.host(view, config: RenderConfig.all[0])
        RenderHarness.settle(1)
        let nodes = RenderHarness.accessibilityNodes(host.view)
        let ids = Set(nodes.map(\.id))
        for id in [SharedTags.strip, SharedTags.queued, SharedTags.stagedRemove("s1"), SharedTags.stagedRemove("s2"), SharedTags.fileAction("f1", "menu"), "\(SharedTags.listFailed).retry"] {
            XCTAssertTrue(ids.contains(id), "no element \(id)")
        }
        for node in nodes where !node.label.isEmpty {
            XCTAssertFalse(node.label.contains("kernel.") || node.label.contains("native.") || node.label.contains("knowledge."), "\(node.id) reads a raw key: \(node.label)")
        }
        XCTAssertEqual(nodes.first { $0.id == SharedTags.stagedRemove("s1") }?.label, "Remove Invoice-4412.pdf")
        window.isHidden = true
    }
}
