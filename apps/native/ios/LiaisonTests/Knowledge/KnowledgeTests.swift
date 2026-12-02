// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// P5 T5.3 Knowledge on iOS: the models over the core (tree, PageSaver autosave with its
/// revision, conflicts and device drafts, keyed creates, trash with Undo, synced sources,
/// import) on the stand-in server, and the core's knowledge links as app destinations.
@MainActor
final class KnowledgeTests: XCTestCase {
    private var offline = false

    private func session(_ configure: (StubKnowledgeService) -> Void = { _ in }) -> (KnowledgeSession, StubKnowledgeService) {
        let service = StubKnowledgeService()
        service.stubDrafts.clear()
        configure(service)
        return (KnowledgeSession(service: service) { [unowned self] in self.offline }, service)
    }

    private func until(_ timeout: TimeInterval = 15, _ condition: () -> Bool) async -> Bool {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if condition() { return true }
            try? await Task.sleep(for: .milliseconds(50))
        }
        return condition()
    }

    override func tearDown() {
        StubPageDrafts().clear()
        super.tearDown()
    }

    // ---- home --------------------------------------------------------------------------

    func testHomeShowsTheTreeAndAFailureIsNeverAnEmptyHome() async {
        let (s, _) = session()
        let home = KnowledgeHomeModel(session: s)
        await home.start()
        let tree = home.tree()
        XCTAssertEqual(tree?.personal.map(\.id), ["p1", "__personal_notes__"])
        XCTAssertEqual(tree?.shared.map(\.id), [KnowledgeFixtures.folder, "f9"])
        XCTAssertEqual(home.home.value?.home.needsReview.count, 1)

        let (failing, _) = session { $0.homeFails = true }
        let broken = KnowledgeHomeModel(session: failing)
        await broken.start()
        XCTAssertNil(broken.home.value)
        XCTAssertEqual(broken.home.problem, .failed, "the failure shows with Retry, never the empty home")
    }

    func testSearchShowsHitsAfterTheDebounce() async {
        let (s, _) = session()
        let home = KnowledgeHomeModel(session: s)
        home.query("return")
        let found = await until { !home.search.hits.isEmpty }
        XCTAssertTrue(found, "loading \(home.search.loading) failed \(home.search.failed)")
        XCTAssertEqual(home.search.hits.map(\.sourceEntityId), [KnowledgeFixtures.doc, "g1"])
    }

    func testNewPageIsKeyedAndRefusedOffline() async {
        let (s, service) = session()
        let home = KnowledgeHomeModel(session: s)
        var opened: [String] = []
        home.newPage(title: "Untitled") { opened.append($0) }
        home.newPage(title: "Untitled") { opened.append($0) }
        let one = await until { !home.creating }
        XCTAssertTrue(one)
        XCTAssertEqual(service.created.count, 1, "one submit at a time")
        XCTAssertEqual(opened.count, 1)

        offline = true
        home.newPage(title: "Untitled") { opened.append($0) }
        XCTAssertEqual(service.created.count, 1, "offline: refused, nothing queued")
        if case .offline = s.notice?.value {} else { XCTFail("the offline message") }
    }

    // ---- page --------------------------------------------------------------------------

    func testAPageThatCannotBeOpenedSaysSo() async {
        let (s, _) = session { $0.noAccess = true }
        let page = s.page(KnowledgeFixtures.doc)
        let done = await until { !page.doc.loading }
        XCTAssertTrue(done)
        XCTAssertNil(page.doc.value)
        XCTAssertEqual(page.doc.problem, .noAccess)
    }

    func testAnEditSavesOnTheRevisionItWasWrittenOn() async {
        let (s, service) = session()
        let page = s.page(KnowledgeFixtures.doc)
        _ = await until { page.doc.value != nil }
        XCTAssertTrue(page.canEdit)
        XCTAssertEqual(page.editor.markdown(), KnowledgeFixtures.body, "untouched: the stored text byte for byte")
        page.setTitle("Return policy (EU)")
        let saved = await until { page.status.state == .saved }
        XCTAssertTrue(saved)
        XCTAssertEqual(service.saves.count, 1)
        XCTAssertEqual(service.saves[0].revision, 4)
        XCTAssertEqual(service.saves[0].text.body, KnowledgeFixtures.body, "the body nobody touched goes as stored")
        XCTAssertEqual(page.revision, 5)
    }

    func testAConflictSendsNothingUntilThePersonChoosesAndKeepMineWins() async {
        let (s, service) = session { $0.conflict = true }
        let page = s.page(KnowledgeFixtures.doc)
        _ = await until { page.doc.value != nil }
        page.setTitle("Mine")
        let conflict = await until { page.status.state == .conflict }
        XCTAssertTrue(conflict, "a 409 on the same lines is a conflict, never resolved silently")
        XCTAssertEqual(page.banner, .conflict)
        XCTAssertNotNil(page.status.theirs)
        let sent = service.saves.count
        page.setTitle("Mine again")
        try? await Task.sleep(for: .seconds(1.5))
        XCTAssertEqual(service.saves.count, sent, "nothing more goes until the person chooses")
        page.keepMine()
        let kept = await until { page.status.state == .saved }
        XCTAssertTrue(kept)
        XCTAssertEqual(service.saves.last?.fresh, true, "Keep mine writes over theirs (fresh)")
        XCTAssertNil(page.banner)
    }

    func testTakeTheirsKeepsMyTextInHistoryFirst() async {
        let (s, service) = session { $0.conflict = true }
        let page = s.page(KnowledgeFixtures.doc)
        _ = await until { page.doc.value != nil }
        page.setTitle("Mine")
        _ = await until { page.status.state == .conflict }
        page.takeTheirs()
        let took = await until { page.banner == nil && page.status.state == .saved }
        XCTAssertTrue(took)
        XCTAssertEqual(service.keptAside.map(\.title), ["Mine"], "my text went to Page history first")
        XCTAssertTrue(page.editor.markdown().contains("45 days"), "the page shows theirs")
    }

    func testUnsavedTextComesBackOnReopenAndIsNotSentBeforeTheEditOnIt() async {
        let (s, service) = session()
        service.stubDrafts.put(draft: PageDraft(docId: KnowledgeFixtures.doc, title: "Return policy", body: "Draft text kept on the device", baseRevision: 4, atMillis: 1))
        service.offline = true
        let page = s.page(KnowledgeFixtures.doc)
        // Offline and no copy: the page is not shown, and the draft is not sent.
        _ = await until { !page.doc.loading }
        XCTAssertTrue(service.saves.isEmpty, "a draft is never sent in the background")
        service.offline = false
        let (s2, _) = (KnowledgeSession(service: service) { false }, ())
        let reopened = s2.page(KnowledgeFixtures.doc)
        let back = await until { reopened.banner == .restored }
        XCTAssertTrue(back)
        XCTAssertEqual(reopened.editor.markdown(), "Draft text kept on the device")
        let saved = await until { reopened.status.state == .saved }
        XCTAssertTrue(saved, "restored on the same revision: saved while the page is open")
    }

    func testTrashGoesBackWithUndo() async {
        let (s, service) = session()
        let page = s.page(KnowledgeFixtures.doc)
        _ = await until { page.doc.value != nil }
        page.trash()
        let gone = await until { page.gone }
        XCTAssertTrue(gone)
        XCTAssertEqual(service.trashed, [KnowledgeFixtures.doc])
        guard let undo = s.notice?.value.undo else { return XCTFail("the toast offers Undo") }
        undo()
        let restored = await until { service.trashed.isEmpty }
        XCTAssertTrue(restored)
    }

    func testAReaderGetsTheReaderAndASyncedPageIsReadOnly() async {
        let (s, _) = session { $0.syncedPage = true }
        let page = s.page(KnowledgeFixtures.doc)
        _ = await until { page.doc.value != nil }
        XCTAssertTrue(page.synced)
        XCTAssertFalse(page.canEdit)
        XCTAssertFalse(page.canTrash)
    }

    // ---- trash, synced sources, import --------------------------------------------------

    func testDeleteForGoodIsForAdministratorsOnly() async {
        let (s, service) = session { $0.reader = true }
        let trash = TrashModel(session: s)
        await trash.load()
        XCTAssertFalse(trash.admin)
        trash.deleteForGood(trash.rows.value![0])
        if case .onlyAdmins = s.notice?.value {} else { XCTFail("only an administrator") }
        _ = service
    }

    func testSyncedSourcesActOnlyOnWhatThePersonMayRun() async {
        let (s, _) = session { $0.reader = true }
        let model = SyncedSourcesModel(session: s)
        await model.start()
        let rows = model.rows.value ?? []
        XCTAssertEqual(rows.count, 2)
        XCTAssertTrue(model.canAct(rows[0]), "their own source")
        XCTAssertFalse(model.canAct(rows[1]), "an organization source needs the org-sources scope")
    }

    func testImportStartIsKeyedAndUndoNeedsItsScope() async {
        let (s, service) = session()
        let model = ImportModel(session: s)
        await model.start()
        model.choose(PathImportFile(path: "/dev/null", name: "export.zip", size: 10, mimeType: "application/zip"))
        let previewed = await until { model.step == .preview }
        XCTAssertTrue(previewed)
        XCTAssertEqual(model.preview?.pages, 42)
        model.startImport()
        model.startImport()
        let reported = await until { model.step == .report }
        XCTAssertTrue(reported)
        XCTAssertEqual(service.stubImporter.starts, 1, "a retried start starts one run")

        let refused = ImportModel(session: s)
        await refused.start()
        refused.choose(PathImportFile(path: "/dev/null", name: "export.pdf", size: 10, mimeType: "application/pdf"))
        let said = await until { refused.refusal != nil }
        XCTAssertTrue(said)
        XCTAssertEqual(refused.refusal, .pdf)
    }

    // ---- links ---------------------------------------------------------------------------

    func testKnowledgeLinksOpenTheirScreensOnWork() {
        let id = KnowledgeFixtures.doc
        XCTAssertEqual(AppDestination(DestinationKnowledgeHome.shared), .knowledgeHome)
        XCTAssertEqual(AppDestination(DestinationKnowledgeDocument(documentId: id)), .knowledgeDocument(id: id))
        XCTAssertEqual(AppDestination(DestinationKnowledgeFolder(folderId: id)), .knowledgeFolder(id: id))
        XCTAssertEqual(AppDestination(DestinationKnowledgeSource(linkId: id)), .knowledgeSource(id: id))
        XCTAssertEqual(AppDestination(DestinationKnowledgeImport.shared), .knowledgeImport)
        XCTAssertEqual(AppDestination(DestinationKnowledgeSyncedSourceAdd.shared), .knowledgeSyncedSourceAdd)
        XCTAssertEqual(CoreRouting.place([.work, .knowledgeHome, .knowledgeDocument(id: id)]).tab, .work)
        guard case .open(_, let tab, let path, _) = CoreRouting.route(link: "liaison://attention/knowledge/document/\(id)", current: nil, signedIn: []) else {
            return XCTFail("an attention link to a page opens it")
        }
        XCTAssertEqual(tab, .work)
        XCTAssertEqual(path, [.knowledgeHome, .knowledgeDocument(id: id)], "back goes to the Knowledge home")
    }
}
