// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
@preconcurrency import LiaisonCore

/// Why the editor shows a banner above the text.
enum DocBanner: Equatable {
    /// Someone saved while this person wrote: Choose what to keep.
    case conflict
    /// Unsaved text from earlier came back on an older page: Choose what to keep.
    case draftConflict
    /// Unsaved text from earlier came back and is being saved.
    case restored
}

/// One page (web `KnowledgeDocumentView`): the cached copy first, then the server's; the
/// editor with the core's autosave ([PageSaver]: revision, conflicts, device drafts), Verify,
/// Share, Move, Page history and restore, backlinks, Move to trash with Undo. A 404 or 403
/// is "You can't open this page", never an empty page.
@MainActor
@Observable
final class DocumentModel {
    static let leaveSaveMillis: Int64 = 10_000

    private let session: KnowledgeSession
    let docId: String
    var doc = Load<GetKnowledgeDocumentData>()
    var permissions = KnowledgePermissions.companion.NONE
    var title = ""
    /// Bumped whenever the editor's text is replaced (a remote save shown, a merge, Take theirs).
    var editorVersion = 0
    private(set) var editor = MarkdownEditorState("")
    var status = SaverStatus(state: .idle, size: nil, message: nil, theirs: nil)
    var banner: DocBanner?
    var backlinks = Load<[GetKnowledgeBacklinksDataBacklinksItem]>(loading: false)
    var tree: KnowledgeTree?
    /// Titles of the pages the body links to, as this reader may see them (absent: cannot open).
    var pageTitles: [String: String] = [:]
    var names: [String: String] = [:]
    var versions = Load<[ListKnowledgeVersionsDataItem]>(loading: false)
    var version = Load<GetKnowledgeVersionData>(loading: false)
    var busy = false
    /// The page left (trashed here): the screen goes back.
    var gone = false
    @ObservationIgnored private var host: PageSaverHost?
    @ObservationIgnored private var touched = false
    @ObservationIgnored private var lastBody: String?

    init(session: KnowledgeSession, docId: String) {
        self.session = session
        self.docId = docId
    }

    var service: KnowledgeService { session.service }
    var synced: Bool { doc.value?.syncedSourceId != nil }
    var canEdit: Bool { doc.value?.canEdit == true && !synced }
    var canTrash: Bool { canEdit }
    var revision: Int64 { host?.saver.revision ?? doc.value?.revision ?? 0 }
    var hasUnsaved: Bool { host?.saver.hasUnsaved == true }

    private func text() -> PageText { PageText(title: title, body: editor.markdown()) }

    func start() {
        Task {
            if doc.value == nil, let c = service.cachedDocument(docId) { show(c.value, stale: c.stale, loading: true) }
            permissions = await service.permissions()
            await load()
            names = await service.memberNames()
        }
    }

    func retry() {
        doc.loading = true
        doc.problem = nil
        Task { await load() }
    }

    private func load() async {
        do {
            let d = try await service.document(docId)
            show(d, stale: false, loading: false)
            service.storeDocument(d)
            await loadExtras(d)
        } catch {
            let p = KProblem.of(error)
            if p == .noAccess {
                // The sharing changed or the page is gone: its copy and its editor go.
                service.forgetDocument(docId)
                host?.close(discard: false)
                host = nil
                doc = Load(value: nil, loading: false, problem: p)
            } else {
                doc.loading = false
                doc.stale = doc.value != nil
                doc.problem = doc.value == nil ? p : nil
            }
        }
    }

    /// Shows [d]: a first read builds the editor and its saver; a later one replaces the text only when nothing is unsaved.
    private func show(_ d: GetKnowledgeDocumentData, stale: Bool, loading: Bool) {
        let fresh = SwiftKnowledge.shared.saved(doc: d)
        guard let current = host else {
            replaceText(PageText(title: d.title, body: d.body))
            doc = Load(value: d, loading: loading, stale: stale)
            if d.canEdit && d.syncedSourceId == nil { startSaver(fresh) }
            return
        }
        doc = Load(value: d, loading: loading, stale: stale)
        if current.saver.adoptRemote(row: fresh) { replaceText(PageText(title: d.title, body: d.body)) }
    }

    private func startSaver(_ base: SavedPage) {
        let made = PageSaverHost(
            docId: docId, base: base,
            read: { [weak self] in MainActor.assumeIsolated { self?.text() ?? PageText(title: "", body: "") } },
            api: service.saveApi, drafts: service.drafts,
            untitled: { SharedText.text("knowledge.untitled") },
            onSaved: { [weak self] row in
                MainActor.assumeIsolated {
                    guard let self, let d = self.doc.value else { return }
                    self.doc.value = SwiftKnowledge.shared.withSaved(doc: d, row: row)
                }
            },
            onTitleAdopted: { [weak self] t in MainActor.assumeIsolated { self?.title = t } },
            onMerged: { [weak self] merged, _ in
                MainActor.assumeIsolated {
                    guard let self else { return false }
                    self.replaceText(merged)
                    self.session.notify(.merged)
                    return true
                }
            })
        host = made
        made.watch { [weak self] st in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.status = st
                if st.state == .conflict {
                    if self.banner != .draftConflict { self.banner = .conflict }
                } else if self.banner != .restored {
                    self.banner = nil
                }
            }
        }
        // Unsaved text of an earlier visit (an app kill, a failed save): back in the editor.
        let draft = service.drafts?.get(docId: docId)
        switch onEnum(of: DraftOutcomeCompanion.shared.of(draft: draft, stored: base)) {
        case .none:
            if draft != nil { service.drafts?.remove(docId: docId) }
        case .restore(let r):
            replaceText(PageText(title: r.draft.title, body: r.draft.body))
            banner = .restored
            session.notify(.restoredDraft)
            made.saver.restored()
        case .conflict(let c):
            replaceText(PageText(title: c.draft.title, body: c.draft.body))
            banner = .draftConflict
            made.saver.markConflict(theirs: base)
        }
    }

    private func replaceText(_ t: PageText) {
        editor = MarkdownEditorState(t.body)
        lastBody = t.body
        title = t.title
        editorVersion += 1
    }

    private func loadExtras(_ d: GetKnowledgeDocumentData) async {
        do {
            backlinks = Load(value: try await service.backlinks(docId), loading: false)
        } catch {
            backlinks = Load(value: nil, loading: false, problem: KProblem.of(error))
        }
        let linked = InlineTokens.shared.find(text: d.body).filter { $0.kind == .pageLink }.map(\.ref)
        if !linked.isEmpty, let titles = try? await service.resolvePages(linked) { pageTitles = titles }
    }

    // ---- editing ---------------------------------------------------------------------------

    func setTitle(_ t: String) {
        title = t
        edited()
    }

    /// The editor's text may have changed (the screen calls it on every change it sees).
    func bodyMaybeChanged() {
        let now = editor.markdown()
        guard now != lastBody else { return }
        lastBody = now
        edited()
    }

    func edited() {
        touched = true
        host?.saver.edit()
    }

    func online() { host?.saver.online() }

    /// "Keep mine": this text becomes the page; theirs stays in Page history.
    func keepMine() {
        guard let theirs = status.theirs, let host else { return }
        host.keepMine(theirRevision: theirs.revision) { [weak self] st in
            MainActor.assumeIsolated {
                if st.state == .saved {
                    self?.banner = nil
                    self?.session.notify(.keptMine)
                }
            }
        }
    }

    /// "Take theirs": this text goes to Page history first, then the page shows theirs.
    func takeTheirs() {
        guard let theirs = status.theirs, let host else { return }
        host.takeTheirs(theirs: theirs) { [weak self] ok in
            MainActor.assumeIsolated {
                guard let self else { return }
                if ok.boolValue {
                    self.replaceText(theirs.text)
                    self.banner = nil
                    self.session.notify(.tookTheirs)
                } else {
                    self.session.notify(.notStored)
                }
            }
        }
    }

    func dismissRestored() { if banner == .restored { banner = nil } }

    /// The screen closes: a last save while it can still answer (bounded), then unsaved text
    /// stays as a draft on the device. A fresh page left empty goes away (web discard-untouched).
    func leave() {
        guard let h = host else { return }
        host = nil
        let freshEmpty = !touched && (doc.value.map { $0.body.isEmpty && $0.revision <= 1 } ?? false)
        let service = service
        let id = docId
        h.leave(offline: session.isOffline, timeoutMillis: Self.leaveSaveMillis) {
            if freshEmpty { Task { @MainActor in await service.discardUntouched(id) } }
        }
    }

    // ---- page actions ------------------------------------------------------------------------

    private func write(_ fallback: KnowledgeNotice, _ block: @escaping () async throws -> Void) {
        if session.isOffline { return session.notify(.offline) }
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do { try await block() } catch { session.notify(.of(error, fallback: fallback)) }
        }
    }

    func verify() {
        guard doc.value != nil else { return }
        write(.verifyFailed) {
            try await self.service.verify(self.docId, revision: self.revision)
            self.session.notify(.verified)
            await self.load()
        }
    }

    func loadTree() {
        Task { if let t = try? await service.tree() { tree = KnowledgeTree(roots: t, userId: service.userId) } }
    }

    /// Move the page into [to] (nil: out of every folder), from the folder it is in now.
    func move(to: String?) {
        let from = tree?.placesOf(pageId: docId).first?.id
        guard from != to else { return }
        write(.folderFailed) {
            try await self.service.movePage(self.docId, from: from, to: to)
            self.session.notify(.moved)
            self.loadTree()
        }
    }

    /// Move to trash: the screen goes back, the toast offers Undo.
    func trash() {
        guard let d = doc.value else { return }
        if hasUnsaved { return session.notify(.refused("unsaved")) }
        write(.trashFailed) {
            try await self.service.trashPage(self.docId)
            self.host?.close(discard: false)
            self.host = nil
            self.service.forgetDocument(self.docId)
            let shown = self.title.trimmingCharacters(in: .whitespaces).isEmpty ? d.title : self.title
            let session = self.session
            let service = self.service
            let id = self.docId
            session.notify(.trashed(shown, undo: {
                Task { @MainActor in
                    do {
                        try await service.restorePage(id)
                        session.notify(.restored(shown))
                    } catch {
                        session.notify(KProblem.of(error) == .offline ? .offline : .trashFailed)
                    }
                }
            }))
            self.gone = true
        }
    }

    // ---- history -----------------------------------------------------------------------------

    func loadVersions() {
        versions = Load()
        Task {
            do { versions = Load(value: try await service.versions(docId), loading: false) } catch { versions = Load(value: nil, loading: false, problem: KProblem.of(error)) }
        }
    }

    func openVersion(_ vid: String) {
        version = Load()
        Task {
            do { version = Load(value: try await service.version(docId, vid), loading: false) } catch { version = Load(value: nil, loading: false, problem: KProblem.of(error)) }
        }
    }

    /// Restore [vid] over the page as it is now: a new version; the replaced text stays in history.
    func restoreVersion(_ vid: String, onDone: @escaping () -> Void) {
        guard doc.value != nil else { return }
        write(.versionRestoreFailed) {
            // Unsaved text first goes to history, so the restore never drops it.
            if let h = self.host, h.saver.hasUnsaved {
                let kept: Bool = await withCheckedContinuation { c in h.keepAside { ok in c.resume(returning: ok.boolValue) } }
                if !kept { return self.session.notify(.notStored) }
            }
            let row = try await self.service.restoreVersion(self.docId, vid, revision: self.revision)
            _ = self.host?.saver.adoptRemote(row: row)
            self.replaceText(row.text)
            if let d = self.doc.value { self.doc.value = SwiftKnowledge.shared.withText(doc: d, title: row.title, body: row.body, revision: row.revision) }
            self.session.notify(.versionRestored)
            onDone()
        }
    }

    func onChange(_ change: KnowledgeChange) {
        if change.concernsDocument(docId: docId) && !hasUnsaved { Task { await load() } }
    }
}
