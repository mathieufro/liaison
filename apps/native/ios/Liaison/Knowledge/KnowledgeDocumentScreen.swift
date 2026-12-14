// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// Links inside a page body: pages open here, conversations in their screens, web links in the browser.
@MainActor
func knowledgeLinks(_ app: AppModel, titles: [String: String]) -> MarkdownLinks {
    MarkdownLinks(
        pageTitle: { titles[$0] },
        onOpenPage: { app.push(.knowledgeDocument(id: $0)) },
        onOpenMention: { ref in if ref.hasPrefix("thread:") { app.push(.thread(id: String(ref.dropFirst(7)), replyRootId: nil, focusMessageId: nil)) } },
        onOpenLink: { url in if url.scheme == "https" || url.scheme == "http" { UIApplication.shared.open(url) } })
}

/// One page (charter app-tab:knowledge:document): title, meta (review state, Edited by,
/// references), the body in the native editor (or the reader when it cannot be edited), the
/// autosave status, the conflict banner and its "Choose what to keep" sheet, Page actions.
struct KnowledgeDocumentScreen: View {
    let app: AppModel
    let session: KnowledgeSession
    let docId: String
    @State private var model: DocumentModel
    @State private var choosing = false
    @State private var both = false
    @State private var moving = false
    @State private var sharing = false
    @State private var shareModel: ShareSheetModel?
    @Environment(\.dismiss) private var dismiss

    init(app: AppModel, session: KnowledgeSession, docId: String) {
        self.app = app
        self.session = session
        self.docId = docId
        _model = State(initialValue: session.page(docId))
    }

    var body: some View {
        content
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if model.doc.value != nil {
                    ToolbarItem(placement: .topBarTrailing) { actionsMenu }
                }
            }
            .knowledgeChrome(session, stale: model.doc.stale)
            .onChange(of: model.gone) { _, gone in if gone { dismiss() } }
            .sheet(isPresented: $choosing) {
                ConflictChoices(name: theirName) { choice in
                    choosing = false
                    switch choice {
                    case .mine: model.keepMine()
                    case .theirs: model.takeTheirs()
                    case .both: both = true
                    }
                }
                .presentationDetents([.medium, .large])
            }
            .navigationDestination(isPresented: $both) {
                if let theirs = model.status.theirs {
                    BothTexts(myTitle: model.title, myBody: model.editor.markdown(), theirTitle: theirs.title, theirBody: theirs.body)
                }
            }
            .sheet(isPresented: $moving) {
                MoveSheet(tree: model.tree, excluding: nil, forFolder: false, onPick: { target in
                    moving = false
                    model.move(to: target)
                })
            }
            .shareSheet(isPresented: $sharing) {
                if let shareModel {
                    ShareSheetView(
                        title: KT.format("native.knowledge.shareTitle", untitled(model.title)), model: shareModel, offline: session.isOffline,
                        selfId: session.service.userId, copyLink: copyLink
                    ) { sharing = false }
                }
            }
            .onDisappear {
                // The page left the stack (not a pushed history or a sheet above it): a last save.
                if !app.path(for: app.selectedTab).contains(.knowledgeDocument(id: docId)) { session.closePage(docId) }
            }
            .knowledgeScreen("knowledge.document")
    }

    private var theirName: String? { model.status.theirs?.updatedBy.flatMap { model.names[$0] } }

    private func copyLink() {
        copyToPasteboard(session.service.origin + "/knowledge/documents/\(docId)")
        session.notify(.linkCopied)
    }

    private var actionsMenu: some View {
        Menu {
            if model.permissions.write && !model.synced {
                Button("knowledge.verify", systemImage: "checkmark.seal") { model.verify() }
                    .accessibilityIdentifier("knowledge.document.verify")
            }
            Button("knowledge.share", systemImage: "person.2") {
                shareModel = ShareSheetModel(service: session.service.sharing, resource: .knowledgeDocument, id: docId)
                sharing = true
            }
            .accessibilityIdentifier("knowledge.document.share")
            Button("knowledge.copyLink", systemImage: "link", action: copyLink)
                .accessibilityIdentifier("knowledge.document.copyLink")
            if model.canEdit && model.permissions.write {
                Button("knowledge.moveToEllipsis", systemImage: "folder") {
                    model.loadTree()
                    moving = true
                }
                .accessibilityIdentifier("knowledge.document.move")
            }
            Button("knowledge.autosave.history", systemImage: "clock.arrow.circlepath") { app.push(.knowledgeHistory(id: docId)) }
                .accessibilityIdentifier("knowledge.document.history")
            if model.canTrash {
                // Moving to Trash is undone from the toast: no confirm, as on the web.
                Button("knowledge.trash.moveToTrash", systemImage: "trash", role: .destructive) { model.trash() }
                    .accessibilityIdentifier("knowledge.document.trash")
            }
        } label: {
            Label("knowledge.autosave.pageActions", systemImage: "ellipsis.circle")
        }
        .disabled(model.busy)
        .accessibilityIdentifier("knowledge.document.actions")
    }

    @ViewBuilder
    private var content: some View {
        if let doc = model.doc.value {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    titleField
                    meta(doc)
                    if model.synced { synced(doc) }
                    banner
                    if model.canEdit {
                        MarkdownEditor(state: model.editor, links: knowledgeLinks(app, titles: model.pageTitles))
                            .id(model.editorVersion)
                            .onChange(of: model.editor.markdown()) { _, _ in model.bodyMaybeChanged() }
                    } else {
                        // A synced or imported page's leading "# Title" is not shown under the same title.
                        MarkdownView(markdown: ReadingBody.shared.of(title: model.title, body: doc.body), links: knowledgeLinks(app, titles: model.pageTitles))
                    }
                    backlinks
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .frame(maxWidth: 760, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if model.canEdit {
                    SuggestBar(state: model.editor, sources: EditorSources(search: { trigger, q in
                        let pages = await session.service.pickPages(q)
                        return trigger == .at ? (await session.service.mentions(q)) + pages : pages
                    }))
                }
            }
        } else if model.doc.problem == .noAccess {
            KnowledgeNoAccess(id: "knowledge.document.noAccess") { dismiss() }
        } else if let p = model.doc.problem {
            ErrorState(title: LocalizedStringKey(loadProblemText(p, failed: "native.knowledge.pageFailed")), id: "knowledge.document.failed") { model.retry() }
        } else {
            SkeletonRows(id: "knowledge.document.loading", rows: 8)
        }
    }

    @ViewBuilder
    private var titleField: some View {
        if model.canEdit {
            TextField("knowledge.untitled", text: Binding(get: { model.title }, set: { model.setTitle($0) }), axis: .vertical)
                .font(.title2.weight(.semibold))
                .accessibilityLabel(Text("knowledge.autosave.titleLabel"))
                .accessibilityIdentifier("knowledge.document.title")
        } else {
            Text(verbatim: untitled(model.title))
                .font(.title2.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("knowledge.document.title")
        }
    }

    private func meta(_ doc: GetKnowledgeDocumentData) -> some View {
        let when = relativeTime(doc.updatedAt)
        var parts: [String] = []
        if let r = reviewText(doc.reviewStatus) { parts.append(r) }
        if let by = doc.updatedBy, by == session.service.userId {
            parts.append(KT.format("knowledge.autosave.editedByYou", when))
        } else if let by = doc.updatedBy, let who = model.names[by] {
            parts.append(KT.format("knowledge.autosave.editedBy", who, when))
        } else {
            parts.append(KT.format("knowledge.autosave.edited", when))
        }
        if let n = model.backlinks.value?.count, n > 0 { parts.append(KT.count("native.knowledge.references", n)) }
        return VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: parts.joined(separator: " · ")) // native-i18n-ignore: list separator
                .font(.footnote).foregroundStyle(.secondary)
                .accessibilityIdentifier("knowledge.document.meta")
            if let s = statusText(model.status) {
                Text(verbatim: s).font(.footnote).foregroundStyle(.secondary)
                    .accessibilityIdentifier("knowledge.document.status")
            }
        }
    }

    private func synced(_ doc: GetKnowledgeDocumentData) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack { syncedText(doc); Spacer(); openOriginal(doc) }
            VStack(alignment: .leading, spacing: 6) { syncedText(doc); openOriginal(doc) }
        }
        .padding(12)
        .background(.fill.tertiary, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("knowledge.document.synced")
    }

    private func syncedText(_ doc: GetKnowledgeDocumentData) -> some View {
        Label {
            Text(verbatim: doc.syncedSourceApp.map { KT.format("knowledge.syncedFromApp", sourceAppText($0)) } ?? KT.text("knowledge.syncedFromExternalSource"))
        } icon: { Image(systemName: "arrow.triangle.2.circlepath") }
    }

    @ViewBuilder
    private func openOriginal(_ doc: GetKnowledgeDocumentData) -> some View {
        if let ext = doc.externalPath, ext.hasPrefix("https://"), let url = URL(string: ext) {
            Button("knowledge.openOriginal") { UIApplication.shared.open(url) }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("knowledge.document.openOriginal")
        }
    }

    @ViewBuilder
    private var banner: some View {
        if let b = model.banner {
            VStack(alignment: .leading, spacing: 8) {
                Text(verbatim: bannerText(b)).fixedSize(horizontal: false, vertical: true)
                if b != .restored && model.status.state == .conflict {
                    Button("knowledge.autosave.chooseWhatToKeep") { choosing = true }
                        .buttonStyle(.borderedProminent)
                        .accessibilityIdentifier("knowledge.document.choose")
                } else if b == .restored {
                    Button("native.kit.dismiss") { model.dismissRestored() }
                        .accessibilityIdentifier("knowledge.document.banner.dismiss")
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(LiaisonColor.accent.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("knowledge.document.banner")
        }
    }

    private func bannerText(_ b: DocBanner) -> String {
        switch b {
        case .conflict: KT.format("knowledge.autosave.conflictBanner", theirName ?? KT.text("knowledge.autosave.someone"))
        case .draftConflict: KT.text("knowledge.autosave.draftConflictBanner")
        case .restored: KT.text("knowledge.autosave.restoredDraft")
        }
    }

    @ViewBuilder
    private var backlinks: some View {
        if let list = model.backlinks.value, !list.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Divider().padding(.vertical, 6)
                Text("knowledge.links.linkedFrom").font(.headline).accessibilityAddTraits(.isHeader)
                ForEach(list, id: \.entityId) { b in
                    let thread = b.kind == .thread
                    Button {
                        if thread { app.push(.thread(id: b.entityId, replyRootId: nil, focusMessageId: nil)) } else { app.push(.knowledgeDocument(id: b.entityId)) }
                    } label: {
                        ListRow(
                            id: "knowledge.document.backlink.\(b.entityId)",
                            title: b.title.trimmingCharacters(in: .whitespaces).isEmpty ? KT.text(thread ? "knowledge.links.untitledThread" : "knowledge.untitled") : b.title,
                            subtitle: thread ? KT.text("knowledge.links.conversations") : nil
                        ) {
                            Image(systemName: thread ? "bubble.left.and.bubble.right" : "doc.text").foregroundStyle(.secondary)
                        }
                    }
                    .buttonStyle(.plain)
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("knowledge.document.backlinks")
        }
    }
}

/// "Choose what to keep" (web `ConflictDialog`): Keep mine, Take theirs, See both.
struct ConflictChoices: View {
    enum Choice { case mine, theirs, both }
    let name: String?
    let onChoose: (Choice) -> Void

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text("knowledge.autosave.conflictBody").foregroundStyle(.secondary)
                }
                Section {
                    choice("knowledge.autosave.keepMine", "knowledge.autosave.keepMineHint", id: "knowledge.conflict.keepMine", .mine)
                    choice("knowledge.autosave.takeTheirs", "knowledge.autosave.takeTheirsHint", id: "knowledge.conflict.takeTheirs", .theirs)
                    choice("knowledge.autosave.seeBoth", "knowledge.autosave.seeBothHint", id: "knowledge.conflict.seeBoth", .both)
                }
            }
            .navigationTitle(Text(verbatim: KT.format("knowledge.autosave.conflictTitle", name ?? KT.text("knowledge.autosave.someone"))))
            .navigationBarTitleDisplayMode(.inline)
        }
        .accessibilityIdentifier("knowledge.conflict")
    }

    private func choice(_ title: LocalizedStringKey, _ hint: LocalizedStringKey, id: String, _ c: Choice) -> some View {
        Button { onChoose(c) } label: {
            VStack(alignment: .leading, spacing: 3) {
                Text(title).foregroundStyle(.primary)
                Text(hint).font(.subheadline).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
    }
}

/// "See both": the two texts one after the other, the lines that differ marked.
struct BothTexts: View {
    let myTitle: String
    let myBody: String
    let theirTitle: String
    let theirBody: String

    var body: some View {
        let mine = myBody.components(separatedBy: "\n")
        let theirs = theirBody.components(separatedBy: "\n")
        let mineSet = Set(mine)
        let theirSet = Set(theirs)
        List {
            Section { Text("knowledge.autosave.bothBody").foregroundStyle(.secondary) }
            Section("knowledge.autosave.yours") {
                Text(verbatim: myTitle).font(.headline)
                ForEach(Array(mine.enumerated()), id: \.offset) { _, line in DiffLine(line: line, marked: !theirSet.contains(line)) }
            }
            Section("knowledge.autosave.theirs") {
                Text(verbatim: theirTitle).font(.headline)
                ForEach(Array(theirs.enumerated()), id: \.offset) { _, line in DiffLine(line: line, marked: !mineSet.contains(line)) }
            }
        }
        .navigationTitle("knowledge.autosave.bothTitle")
        .accessibilityIdentifier("knowledge.conflict.both")
    }
}

private struct DiffLine: View {
    let line: String
    let marked: Bool

    var body: some View {
        Text(verbatim: line.isEmpty ? " " : line)
            .font(.body.monospaced())
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 4)
            .background(marked ? Color.orange.opacity(0.18) : .clear)
    }
}

/// Move to… (web `KnowledgeMoveDialog`): "Find a folder", the folders a move may go to with
/// where they are. A page may also leave every folder; a folder may go to the top of
/// Personal or of Shared (a move across confirms first, in the folder screen).
struct MoveSheet: View {
    let tree: KnowledgeTree?
    let excluding: String?
    let forFolder: Bool
    let onPick: (String?) -> Void
    var onTop: ((Bool) -> Void)?
    @State private var query = ""
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if !forFolder { Text("knowledge.moveKeepsPageSharing").font(.subheadline).foregroundStyle(.secondary) }
                if let tree {
                    let targets = tree.moveTargets(query: query, excluding: excluding)
                    if query.isEmpty {
                        if forFolder, let onTop {
                            Button("knowledge.personalTopLevel") { onTop(true) }.accessibilityIdentifier("knowledge.move.personalTop")
                            Button("knowledge.sharedTopLevel") { onTop(false) }.accessibilityIdentifier("knowledge.move.sharedTop")
                        } else if !forFolder {
                            Button("native.knowledge.noFolder") { onPick(nil) }.accessibilityIdentifier("knowledge.move.none")
                        }
                    }
                    if targets.isEmpty { Text("knowledge.noFolderWithThatName").foregroundStyle(.secondary) }
                    ForEach(targets, id: \.id) { t in
                        Button { onPick(t.id) } label: {
                            ListRow(id: "knowledge.move.target.\(t.id)", title: t.name,
                                    subtitle: ([KT.text(t.personal ? "knowledge.personal" : "knowledge.sharedWithOrg")] + t.path).joined(separator: " / ")) { // native-i18n-ignore: path separator
                                Image(systemName: "folder").foregroundStyle(.secondary)
                            }
                        }
                        .buttonStyle(.plain)
                    }
                } else {
                    SkeletonRows(id: "knowledge.move.loading", rows: 3)
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: Text("knowledge.findAFolder"))
            .navigationTitle("knowledge.moveToEllipsis")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("kernel.common.cancel") { dismiss() } }
            }
        }
        .presentationDetents([.medium, .large])
        .accessibilityIdentifier("knowledge.move")
    }
}

// ---- history -----------------------------------------------------------------------------

/// Page history (web `PageHistory`): the versions, newest first; one opens its text with Restore.
struct KnowledgeHistoryScreen: View {
    let app: AppModel
    let session: KnowledgeSession
    let docId: String
    @State private var model: DocumentModel

    init(app: AppModel, session: KnowledgeSession, docId: String) {
        self.app = app
        self.session = session
        self.docId = docId
        _model = State(initialValue: session.page(docId))
    }

    var body: some View {
        Group {
            if let list = model.versions.value {
                if list.isEmpty {
                    EmptyState(title: "knowledge.autosave.historyEmpty", systemImage: "clock.arrow.circlepath", id: "knowledge.history.empty")
                } else {
                    List(list, id: \.id) { row in
                        NavigationLink(value: AppDestination.knowledgeVersion(id: docId, versionId: row.id)) {
                            ListRow(id: "knowledge.history.version.\(row.id)", title: untitled(row.title), subtitle: subtitle(row))
                        }
                    }
                }
            } else if model.versions.problem != nil {
                ErrorState(title: "knowledge.autosave.historyLoadFailed", id: "knowledge.history.failed") { model.loadVersions() }
            } else {
                SkeletonRows(id: "knowledge.history.loading")
            }
        }
        .navigationTitle("knowledge.autosave.history")
        .knowledgeChrome(session)
        .task { model.loadVersions() }
        .knowledgeScreen("knowledge.history")
    }

    private func subtitle(_ row: ListKnowledgeVersionsDataItem) -> String {
        let who = row.authorName ?? row.authorId.flatMap { model.names[$0] }
        return [kindText(row.kind), who, relativeTime(row.updatedAt)].compactMap { $0 }.joined(separator: " · ") // native-i18n-ignore: list separator
    }

    private func kindText(_ k: ListKnowledgeVersionsDataItemKind) -> String? {
        switch k {
        case .baseline: KT.text("knowledge.autosave.kindBaseline")
        case .`import`: KT.text("knowledge.autosave.kindImport")
        case .restore: KT.text("knowledge.autosave.kindRestore")
        case .unapplied: KT.text("knowledge.autosave.kindUnapplied")
        case .agent: KT.text("knowledge.autosave.kindAgent")
        default: nil
        }
    }
}

/// One version's text, with "Restore this version" (one confirm).
struct KnowledgeVersionScreen: View {
    let app: AppModel
    let session: KnowledgeSession
    let docId: String
    let versionId: String
    @State private var model: DocumentModel
    @State private var confirm = false

    init(app: AppModel, session: KnowledgeSession, docId: String, versionId: String) {
        self.app = app
        self.session = session
        self.docId = docId
        self.versionId = versionId
        _model = State(initialValue: session.page(docId))
    }

    var body: some View {
        Group {
            if let v = model.version.value {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        Text(verbatim: untitled(v.title)).font(.title2.weight(.semibold)).accessibilityAddTraits(.isHeader)
                        if model.canEdit {
                            PrimaryButton(title: "knowledge.autosave.restoreVersion", systemImage: "clock.arrow.circlepath", id: "knowledge.version.restore") { confirm = true }
                        }
                        MarkdownView(markdown: v.body, links: knowledgeLinks(app, titles: model.pageTitles))
                    }
                    .padding(16)
                    .frame(maxWidth: 760, alignment: .leading)
                    .frame(maxWidth: .infinity)
                }
            } else if model.version.problem != nil {
                ErrorState(title: "knowledge.autosave.historyLoadFailed", id: "knowledge.history.failed") { model.openVersion(versionId) }
            } else {
                SkeletonRows(id: "knowledge.version.loading")
            }
        }
        .navigationTitle("knowledge.autosave.versions")
        .navigationBarTitleDisplayMode(.inline)
        .knowledgeChrome(session)
        .task { model.openVersion(versionId) }
        .alert("knowledge.autosave.restoreConfirmTitle", isPresented: $confirm) {
            Button("knowledge.autosave.restore") {
                model.restoreVersion(versionId) { app.popTo(.knowledgeDocument(id: docId)) }
            }
            .accessibilityIdentifier("knowledge.version.restore.confirm")
            Button("kernel.common.cancel", role: .cancel) {}
        } message: {
            Text("knowledge.autosave.restoreConfirmBody")
        }
        .knowledgeScreen("knowledge.version")
    }
}
