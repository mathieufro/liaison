// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// Opens a knowledge screen on the current session (a calm placeholder before sign-in).
struct KnowledgeHost<Content: View>: View {
    let app: AppModel
    @ViewBuilder let content: (KnowledgeSession) -> Content

    var body: some View {
        if let session = app.knowledge {
            content(session)
        } else {
            ProgressView()
        }
    }
}

/// The knowledge home (charter app-tab:knowledge:home): title, Create knowledge from… and
/// Import from Notion, search, the folder tree first (Personal, Shared with org), Recently
/// touched with Needs review, Shared with me, Unfiled, Trash. iPad: the tree beside.
struct KnowledgeHomeScreen: View {
    let app: AppModel
    let session: KnowledgeSession
    @State private var model: KnowledgeHomeModel
    @State private var naming: Bool?
    @State private var query = ""
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.dynamicTypeSize) private var typeSize

    init(app: AppModel, session: KnowledgeSession) {
        self.app = app
        self.session = session
        _model = State(initialValue: KnowledgeHomeModel(session: session))
    }

    var body: some View {
        content
            .navigationTitle("knowledge.knowledge")
            .toolbar {
                if model.permissions.write {
                    ToolbarItem(placement: .topBarTrailing) { newMenu }
                }
            }
            .knowledgeChrome(session, stale: model.home.stale)
            .task { await model.start() }
            .onChange(of: query) { _, q in model.query(q) }
            .sheet(item: Binding(get: { naming.map { NamingKind(shared: $0) } }, set: { naming = $0?.shared })) { kind in
                NameSheet(
                    title: kind.shared ? "knowledge.newSharedFolder" : "knowledge.newPersonalFolder", submit: "kernel.common.create",
                    name: ""
                ) { name in
                    model.newFolder(name: name, shared: kind.shared) { app.select(.knowledgeFolder(id: $0), in: .knowledgeHome, on: app.selectedTab) }
                }
            }
            .knowledgeScreen("knowledge.home")
    }

    private struct NamingKind: Identifiable {
        let shared: Bool
        var id: Bool { shared }
    }

    private var newMenu: some View {
        Menu {
            Button("knowledge.newPage", systemImage: "doc.badge.plus") {
                model.newPage(title: KT.text("knowledge.untitled")) { app.select(.knowledgeDocument(id: $0), in: .knowledgeHome, on: app.selectedTab) }
            }
            .accessibilityIdentifier("knowledge.home.newPage")
            Button("knowledge.newPersonalFolder", systemImage: "folder.badge.person.crop") { naming = false }
                .accessibilityIdentifier("knowledge.home.newPersonalFolder")
            Button("knowledge.newSharedFolder", systemImage: "folder.badge.plus") { naming = true }
                .accessibilityIdentifier("knowledge.home.newSharedFolder")
        } label: {
            Label("knowledge.newPage", systemImage: "plus")
        }
        .disabled(model.creating)
        .accessibilityIdentifier("knowledge.home.newMenu")
    }

    @ViewBuilder
    private var content: some View {
        if let snapshot = model.home.value {
            let tree = KnowledgeTree(roots: snapshot.tree, userId: model.userId)
            if sizeClass == .regular {
                HStack(spacing: 0) {
                    List { TreeSections(tree: tree, model: model) }
                        .listStyle(.sidebar)
                        .frame(width: 320)
                        .accessibilityIdentifier("knowledge.home.tree")
                    Divider()
                    List { homeSections(snapshot, tree: tree, withTree: false) }
                        .listStyle(.insetGrouped)
                }
            } else {
                List { homeSections(snapshot, tree: tree, withTree: true) }
                    .listStyle(.insetGrouped)
            }
        } else if let problem = model.home.problem {
            ErrorState(title: LocalizedStringKey(loadProblemText(problem, failed: "native.knowledge.homeFailed")), id: "knowledge.home.failed") { model.retry() }
        } else {
            SkeletonRows(id: "knowledge.home.loading")
        }
    }

    @ViewBuilder
    private func homeSections(_ snapshot: KnowledgeHomeSnapshot, tree: KnowledgeTree, withTree: Bool) -> some View {
        Section {
            // Side by side on a wide screen; one under the other on a phone or at large text.
            let wide = sizeClass == .regular && !typeSize.isAccessibilitySize
            (wide ? AnyLayout(HStackLayout(spacing: 8)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 8))) { headActions }
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
        }
        Section { searchField }
        if !query.trimmingCharacters(in: .whitespaces).isEmpty {
            SearchSections(search: model.search, model: model, openRemote: openRemote)
        } else {
            if withTree { TreeSections(tree: tree, model: model) }
            recentSection(snapshot, tree: tree)
            Section {
                NavigationLink(value: AppDestination.knowledgeTrash) {
                    Label("knowledge.trash.title", systemImage: "trash")
                }
                .accessibilityIdentifier("knowledge.home.trash")
                NavigationLink(value: AppDestination.appSettings(app: "knowledge", section: "synced-sources")) {
                    Label("knowledge.syncedSources", systemImage: "arrow.triangle.2.circlepath")
                }
                .accessibilityIdentifier("knowledge.home.syncedSources")
            }
        }
    }

    @ViewBuilder
    private var headActions: some View {
        PrimaryButton(title: "knowledge.createKnowledgeFrom", systemImage: "sparkles", id: "knowledge.home.createFrom") {
            model.createFrom { app.openThread($0) }
        }
        if model.permissions.importRun {
            SecondaryButton(title: "knowledge.notionImport.entry", systemImage: "square.and.arrow.down", id: "knowledge.home.import") {
                app.select(.knowledgeImport, in: .knowledgeHome, on: app.selectedTab)
            }
        }
    }

    private var searchField: some View {
        HStack {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
            TextField("knowledge.searchKnowledgeAndSources", text: $query)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.search)
            if !query.isEmpty {
                Button { query = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text("native.kit.dismiss"))
            }
        }
        .accessibilityIdentifier("knowledge.home.search")
    }

    @ViewBuilder
    private func recentSection(_ snapshot: KnowledgeHomeSnapshot, tree: KnowledgeTree) -> some View {
        let rows = model.reviewOnly ? snapshot.home.needsReview : snapshot.home.recent
        Section {
            if rows.isEmpty && tree.isEmpty {
                EmptyState(title: "native.knowledge.emptyHome", systemImage: "books.vertical", id: "knowledge.home.empty")
            } else if rows.isEmpty {
                Text("knowledge.noRecentDocuments").foregroundStyle(.secondary)
            }
            ForEach(rows, id: \.id) { d in
                NavigationLink(value: AppDestination.knowledgeDocument(id: d.id)) {
                    ListRow(id: "knowledge.home.recent.\(d.id)", title: untitled(d.displayTitle),
                            subtitle: [reviewText(d.reviewStatus), relativeTime(d.updatedAt)].compactMap { $0 }.joined(separator: " · ")) { // native-i18n-ignore: list separator
                        Image(systemName: "doc.text").foregroundStyle(.secondary)
                    }
                }
            }
        } header: {
            HStack {
                Text(model.reviewOnly ? "knowledge.needingReview" : "knowledge.recentlyTouched")
                Spacer()
                if !snapshot.home.needsReview.isEmpty {
                    Toggle(isOn: $model.reviewOnly) {
                        Text(verbatim: KT.format("native.knowledge.needsReviewCount", String(snapshot.home.needsReview.count)))
                    }
                    .toggleStyle(.button)
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .textCase(nil)
                    .accessibilityIdentifier("knowledge.home.needsReview")
                }
            }
        }
    }

    private func openRemote(_ url: String) {
        if let u = URL(string: url), u.scheme == "https" || u.scheme == "http" { UIApplication.shared.open(u) }
    }
}

/// The tree's sections: Personal (own folders, personal notes), Shared with org, Shared with me, Unfiled.
private struct TreeSections: View {
    let tree: KnowledgeTree
    let model: KnowledgeHomeModel

    var body: some View {
        Section("knowledge.personal") {
            if tree.personal.isEmpty { Text("knowledge.noPersonalNotesYet").foregroundStyle(.secondary) }
            rows(tree.personal, prefix: "p")
        }
        Section("knowledge.sharedWithOrg") {
            if tree.shared.isEmpty { Text("knowledge.noSharedKnowledgeYet").foregroundStyle(.secondary) }
            rows(tree.shared, prefix: "s")
        }
        let buckets = [tree.sharedWithMe, tree.unfiled].compactMap { $0 }
        if !buckets.isEmpty {
            Section { rows(buckets, prefix: "b") }
        }
    }

    private func rows(_ folders: [TreeFolder], prefix: String) -> some View {
        ForEach(tree.rows(folders: folders, open: model.open, depth: 0), id: \.key) { row in
            TreeRowView(row: row, model: model)
        }
    }
}

private struct TreeRowView: View {
    let row: any TreeRow_
    let model: KnowledgeHomeModel

    var body: some View {
        let indent = CGFloat(row.depth) * 20
        switch onEnum(of: row) {
        case .folder(let r):
            let f = r.folder
            let name = folderName(f)
            HStack(spacing: 12) {
                Group {
                    if f.isVirtual {
                        Button { withAnimation(.snappy) { model.toggle(f.id) } } label: { folderLabel(f, name: name, open: r.open) }
                            .buttonStyle(.plain)
                    } else {
                        NavigationLink(value: AppDestination.knowledgeFolder(id: f.id)) { folderLabel(f, name: name, open: r.open) }
                    }
                }
                .accessibilityIdentifier("knowledge.tree.folder.\(f.id)")
                if r.hasInside {
                    // Show or hide what is inside here (the row itself opens the folder).
                    Button { withAnimation(.snappy) { model.toggle(f.id) } } label: {
                        Image(systemName: r.open ? "minus.circle" : "plus.circle").frame(minWidth: 32, minHeight: 32)
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(Text(verbatim: KT.format(r.open ? "knowledge.closeFolder" : "knowledge.folderPage.showInside", name)))
                    .accessibilityIdentifier("knowledge.tree.folder.\(f.id).toggle")
                }
            }
            .padding(.leading, indent)
        case .page(let p):
            NavigationLink(value: AppDestination.knowledgeDocument(id: p.page.id)) {
                Label(untitled(p.page.title), systemImage: "doc.text")
            }
            .padding(.leading, indent)
            .accessibilityIdentifier("knowledge.tree.page.\(p.folderId).\(p.page.id)")
        }
    }

    private func folderLabel(_ f: TreeFolder, name: String, open: Bool) -> some View {
        HStack(spacing: 12) {
            Image(systemName: open ? "folder.fill" : "folder").foregroundStyle(.secondary).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: name).foregroundStyle(.primary)
                if f.synced { Text("knowledge.syncedCollection").font(.caption).foregroundStyle(.secondary) }
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
    }
}

/// Search results: hits with paging, per-source trouble with retry; a failure is never "No results".
private struct SearchSections: View {
    let search: SearchState
    let model: KnowledgeHomeModel
    let openRemote: (String) -> Void

    var body: some View {
        Section {
            if search.failed {
                ErrorState(title: "native.knowledge.searchFailed", id: "knowledge.search.failed") { model.searchHost.search.retry() }
            } else if search.loading {
                Text("knowledge.searching").foregroundStyle(.secondary).accessibilityIdentifier("knowledge.search.results")
            } else if search.empty {
                Text("knowledge.noResults").foregroundStyle(.secondary).accessibilityIdentifier("knowledge.search.empty")
            }
            ForEach(search.hits, id: \.self) { hit in hitRow(hit) }
            ForEach(search.trouble, id: \.source) { t in
                HStack {
                    Text(verbatim: KT.format("native.knowledge.sourceTrouble", sourceAppText(t.source))).foregroundStyle(.secondary)
                    Spacer()
                    if t.retryable {
                        Button("native.kit.retry") { model.searchHost.search.retrySource(source: t.source) }
                            .accessibilityIdentifier("knowledge.search.trouble.\(t.source)")
                    }
                }
            }
            if search.canLoadMore {
                Button("kernel.common.loadMore") { model.searchHost.search.loadMore() }
                    .disabled(search.loadingMore)
                    .accessibilityIdentifier("knowledge.search.more")
            }
        }
    }

    @ViewBuilder
    private func hitRow(_ hit: SearchKnowledgeDataHitsItem) -> some View {
        let id = "knowledge.search.hit.\(hit.source).\(hit.sourceEntityId)"
        let target = HitTargetCompanion.shared.of(hit: hit)
        switch onEnum(of: target) {
        case .page(let p):
            NavigationLink(value: AppDestination.knowledgeDocument(id: p.id)) { hitLabel(hit, remote: false) }.accessibilityIdentifier(id)
        case .sourceLink(let s):
            NavigationLink(value: AppDestination.knowledgeSource(id: s.id)) { hitLabel(hit, remote: false) }.accessibilityIdentifier(id)
        case .remote(let r):
            Button { if let u = r.url { openRemote(u) } } label: { hitLabel(hit, remote: true) }
                .buttonStyle(.plain)
                .accessibilityIdentifier(id)
        }
    }

    private func hitLabel(_ hit: SearchKnowledgeDataHitsItem, remote: Bool) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            if remote { Text(verbatim: sourceAppText(hit.source)).font(.caption).foregroundStyle(.secondary) }
            Label(untitled(hit.title), systemImage: remote ? "link" : "doc.text")
            if let s = hit.snippet { Text(verbatim: s).font(.subheadline).foregroundStyle(.secondary).lineLimit(3) }
        }
    }
}

// ---- trash -------------------------------------------------------------------------------

/// Trash (web `KnowledgeTrashView`): 30 days, Restore; Delete for good for an administrator, one confirm naming the page.
struct KnowledgeTrashScreen: View {
    let session: KnowledgeSession
    @State private var model: TrashModel
    @State private var confirm: ListKnowledgeTrashDataItem?

    init(session: KnowledgeSession) {
        self.session = session
        _model = State(initialValue: TrashModel(session: session))
    }

    var body: some View {
        Group {
            if let list = model.rows.value {
                List {
                    Section {
                        Text("knowledge.trash.intro").font(.subheadline).foregroundStyle(.secondary)
                    }
                    if list.isEmpty {
                        EmptyState(title: "knowledge.trash.empty", systemImage: "trash", id: "knowledge.trash.empty")
                    }
                    ForEach(list, id: \.id) { row in trashRow(row) }
                }
                .listStyle(.insetGrouped)
                .refreshable { await model.load() }
            } else if let p = model.rows.problem {
                ErrorState(title: LocalizedStringKey(loadProblemText(p, failed: "knowledge.trash.loadFailed")), id: "knowledge.trash.failed") { Task { await model.load() } }
            } else {
                SkeletonRows(id: "knowledge.trash.loading")
            }
        }
        .navigationTitle("knowledge.trash.title")
        .knowledgeChrome(session)
        .task { await model.load() }
        .alert(
            Text(verbatim: KT.format("knowledge.trash.deleteConfirmTitle", confirm?.title ?? "")),
            isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } }), presenting: confirm
        ) { row in
            Button("knowledge.trash.deleteForGood", role: .destructive) { model.deleteForGood(row) }
                .accessibilityIdentifier("knowledge.trash.delete.confirm")
            Button("kernel.common.cancel", role: .cancel) {}
        } message: { _ in
            Text("knowledge.trash.deleteConfirmBody")
        }
        .knowledgeScreen("knowledge.trash")
    }

    private func trashRow(_ row: ListKnowledgeTrashDataItem) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            NavigationLink(value: AppDestination.knowledgeDocument(id: row.id)) {
                ListRow(id: "knowledge.trash.row.\(row.id).open", title: untitled(row.title), subtitle: "\(trashWhen(row)) · \(daysLeft(row))") // native-i18n-ignore: list separator
            }
            HStack(spacing: 16) {
                Button("knowledge.trash.restore") { model.restore(row) }
                    .accessibilityIdentifier("knowledge.trash.row.\(row.id).restore")
                if model.admin {
                    Button("knowledge.trash.deleteForGood", role: .destructive) { confirm = row }
                        .accessibilityIdentifier("knowledge.trash.row.\(row.id).delete")
                }
            }
            .buttonStyle(.borderless)
            .disabled(model.busy.contains(row.id))
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("knowledge.trash.row.\(row.id)")
    }

    private func trashWhen(_ row: ListKnowledgeTrashDataItem) -> String {
        guard let at = row.trashedAt else { return KT.format("knowledge.trash.archivedBefore", relativeTime(row.archivedAt)) }
        if let name = row.trashedByName, !name.trimmingCharacters(in: .whitespaces).isEmpty {
            return KT.format("knowledge.trash.byName", name, relativeTime(at))
        }
        return relativeTime(at)
    }

    private func daysLeft(_ row: ListKnowledgeTrashDataItem) -> String {
        guard let d = row.daysLeft?.intValue else { return KT.text("knowledge.trash.kept") }
        return d <= 0 ? KT.text("knowledge.trash.lastDay") : KT.count("native.knowledge.daysLeft", d)
    }
}
