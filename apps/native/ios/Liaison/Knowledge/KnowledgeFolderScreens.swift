// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// One folder (charter app-tab:knowledge:folder): where it is, its own text (or Write about
/// this folder), what is inside (folders first), the folder menu. A synced folder refuses
/// rename, move and delete; Delete says no page is deleted.
struct KnowledgeFolderScreen: View {
    let app: AppModel
    let session: KnowledgeSession
    @State private var model: FolderModel
    @State private var sheet: FolderSheet?
    @State private var deleting = false
    @State private var moveAcross: Bool?
    @Environment(\.dismiss) private var dismiss

    private enum FolderSheet: String, Identifiable {
        case newFolder, rename, move
        var id: String { rawValue }
    }

    init(app: AppModel, session: KnowledgeSession, folderId: String) {
        self.app = app
        self.session = session
        _model = State(initialValue: FolderModel(session: session, folderId: folderId))
    }

    private var data: GetKnowledgeFolderPageData? { model.folder.value }
    private var synced: Bool { data?.folder.synced == true }
    private var canWrite: Bool { model.permissions.write && !synced }

    var body: some View {
        content
            .navigationTitle(Text(verbatim: data?.folder.name ?? ""))
            .toolbar {
                if let data {
                    ToolbarItem(placement: .topBarTrailing) { menu(data) }
                }
            }
            .knowledgeChrome(session, stale: model.folder.stale)
            .task { await model.start() }
            .onChange(of: model.deleted) { _, d in if d { dismiss() } }
            .sheet(item: $sheet) { s in
                switch s {
                case .newFolder:
                    NameSheet(title: "knowledge.newFolder", submit: "kernel.common.create", name: "") { name in
                        model.newFolder(name: name) { app.push(.knowledgeFolder(id: $0)) }
                    }
                case .rename:
                    NameSheet(title: "knowledge.renameFolder", submit: "kernel.common.save", name: data?.folder.name ?? "") { model.rename($0) }
                case .move:
                    MoveSheet(tree: model.tree, excluding: data?.folder.id, forFolder: true, onPick: { target in
                        sheet = nil
                        model.move(parentId: target, personal: false)
                    }, onTop: { personal in
                        sheet = nil
                        let isPersonal = data?.folder.ownerUserId != nil
                        if personal != isPersonal { moveAcross = personal } else { model.move(parentId: nil, personal: personal) }
                    })
                }
            }
            .alert("knowledge.moveAcrossTitle", isPresented: Binding(get: { moveAcross != nil }, set: { if !$0 { moveAcross = nil } }), presenting: moveAcross) { personal in
                Button("knowledge.move") { model.move(parentId: nil, personal: personal) }
                    .accessibilityIdentifier("knowledge.move.confirm")
                Button("kernel.common.cancel", role: .cancel) {}
            } message: { personal in
                Text(personal ? "knowledge.moveFolderToPersonal" : "knowledge.moveFolderToShared")
            }
            .alert(Text(verbatim: KT.format("knowledge.confirmDeleteFolder", data?.folder.name ?? "")), isPresented: $deleting) {
                Button("knowledge.deleteFolder", role: .destructive) { model.delete() }
                    .accessibilityIdentifier("knowledge.folder.delete.confirm")
                Button("kernel.common.cancel", role: .cancel) {}
            } message: {
                if let parent = data?.folder.parentId.flatMap({ model.tree?.folder(id: $0)?.name }) {
                    Text(verbatim: KT.format("knowledge.deleteFolderIntoParent", parent))
                } else {
                    Text("knowledge.deleteFolderAtTop")
                }
            }
            .knowledgeScreen("knowledge.folder")
    }

    private func menu(_ data: GetKnowledgeFolderPageData) -> some View {
        Menu {
            if canWrite {
                Button("knowledge.renameFolder", systemImage: "pencil") { sheet = .rename }
                    .accessibilityIdentifier("knowledge.folder.rename")
                Button("knowledge.moveToEllipsis", systemImage: "folder") {
                    Task { await model.loadTree() }
                    sheet = .move
                }
                .accessibilityIdentifier("knowledge.folder.move")
                Button("knowledge.deleteFolder", systemImage: "trash", role: .destructive) { deleting = true }
                    .accessibilityIdentifier("knowledge.folder.delete")
            }
            Button("knowledge.copyLink", systemImage: "link") {
                copyToPasteboard(session.service.origin + "/knowledge/folders/\(model.folderId)")
                session.notify(.linkCopied)
            }
            .accessibilityIdentifier("knowledge.folder.copyLink")
        } label: {
            Label(title: { Text(verbatim: KT.format("knowledge.actionsFor", data.folder.name)) }, icon: { Image(systemName: "ellipsis.circle") })
        }
        .disabled(model.busy)
        .accessibilityIdentifier("knowledge.folder.actions")
    }

    @ViewBuilder
    private var content: some View {
        if let data {
            List {
                let path = Array((model.tree?.path(id: data.folder.id) ?? []).dropLast())
                if !path.isEmpty || synced {
                    Section {
                        if !path.isEmpty {
                            Text(verbatim: path.map(\.name).joined(separator: " / ")) // native-i18n-ignore: path separator
                                .font(.footnote).foregroundStyle(.secondary)
                                .accessibilityIdentifier("knowledge.folder.path")
                        }
                        if synced {
                            Label("knowledge.refusalSyncedFolder", systemImage: "arrow.triangle.2.circlepath")
                                .font(.subheadline)
                                .accessibilityIdentifier("knowledge.folder.synced")
                        }
                    }
                }
                Section { folderPage(data) }
                Section("knowledge.folderPage.inside") {
                    if canWrite {
                        Button { model.newPage(title: KT.text("knowledge.untitled")) { app.push(.knowledgeDocument(id: $0)) } } label: {
                            Label(title: { Text(verbatim: KT.format("knowledge.newPageIn", data.folder.name)) }, icon: { Image(systemName: "doc.badge.plus") })
                        }
                        .disabled(model.busy)
                        .accessibilityIdentifier("knowledge.folder.newPage")
                        Button("knowledge.newFolder", systemImage: "folder.badge.plus") { sheet = .newFolder }
                            .disabled(model.busy)
                            .accessibilityIdentifier("knowledge.folder.newFolder")
                    }
                    if data.folders.isEmpty && data.pages.isEmpty {
                        Text("knowledge.folderPage.nothingHere").foregroundStyle(.secondary).accessibilityIdentifier("knowledge.folder.empty")
                    }
                    ForEach(data.folders, id: \.id) { f in
                        NavigationLink(value: AppDestination.knowledgeFolder(id: f.id)) { Label(f.name, systemImage: "folder") }
                            .accessibilityIdentifier("knowledge.folder.inside.folder.\(f.id)")
                    }
                    ForEach(data.pages, id: \.id) { p in
                        NavigationLink(value: AppDestination.knowledgeDocument(id: p.id)) { Label(untitled(p.title), systemImage: "doc.text") }
                            .accessibilityIdentifier("knowledge.folder.inside.page.\(p.id)")
                    }
                    if data.more {
                        Text("knowledge.folderPage.more").font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("knowledge.folder.more")
                    }
                }
            }
            .listStyle(.insetGrouped)
            .refreshable { await model.load() }
        } else if model.folder.problem == .noAccess {
            KnowledgeNoAccess(title: "knowledge.folderPage.notFound", message: nil, systemImage: "folder", id: "knowledge.folder.gone") { dismiss() }
        } else if let p = model.folder.problem {
            ErrorState(title: LocalizedStringKey(loadProblemText(p, failed: "native.knowledge.folderFailed")), id: "knowledge.folder.failed") { model.retry() }
        } else {
            SkeletonRows(id: "knowledge.folder.loading")
        }
    }

    @ViewBuilder
    private func folderPage(_ data: GetKnowledgeFolderPageData) -> some View {
        if let page = data.page, !page.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                MarkdownView(markdown: page.body, links: knowledgeLinks(app, titles: [:]))
                if page.canEdit {
                    Button("native.kit.edit") { app.push(.knowledgeDocument(id: page.id)) }
                        .buttonStyle(.borderless)
                        .accessibilityIdentifier("knowledge.folder.page.edit")
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("knowledge.folder.page")
        } else if let page = data.page, page.canEdit {
            Button("knowledge.folderPage.writeAbout") { app.push(.knowledgeDocument(id: page.id)) }
                .accessibilityIdentifier("knowledge.folder.write")
        } else if data.page == nil && data.canStartPage && canWrite {
            Button("knowledge.folderPage.writeAbout") { model.startPage { app.push(.knowledgeDocument(id: $0)) } }
                .disabled(model.busy)
                .accessibilityIdentifier("knowledge.folder.write")
        }
        if model.startFailed {
            HStack {
                Text("knowledge.folderPage.newPageFailed").foregroundStyle(.secondary)
                Spacer()
                Button("knowledge.folderPage.startRetry") { model.startPage { app.push(.knowledgeDocument(id: $0)) } }
                    .accessibilityIdentifier("knowledge.folder.startFailed.retry")
            }
            .accessibilityIdentifier("knowledge.folder.startFailed")
        }
    }
}

// ---- source link -------------------------------------------------------------------------

/// A remote document linked in (charter app-tab:knowledge:source_link): title, source, Open
/// original (the system browser: never a web view holding the session), the remote-source note.
struct KnowledgeSourceScreen: View {
    let session: KnowledgeSession
    @State private var model: SourceLinkModel
    @State private var removing = false
    @Environment(\.dismiss) private var dismiss

    init(session: KnowledgeSession, linkId: String) {
        self.session = session
        _model = State(initialValue: SourceLinkModel(session: session, linkId: linkId))
    }

    var body: some View {
        Group {
            if let link = model.link.value {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        Text(verbatim: link.title.isEmpty ? KT.text("knowledge.untitledParens") : link.title)
                            .font(.title2.weight(.semibold)).accessibilityAddTraits(.isHeader)
                        Text(verbatim: ([KT.format("knowledge.syncedFromApp", sourceAppText(link.source))] + [model.updatedAt.map(relativeTime)].compactMap { $0 })
                            .joined(separator: " · ")) // native-i18n-ignore: list separator
                            .foregroundStyle(.secondary)
                        Text("knowledge.remoteSourceLiaisonAttachmentsAreNot").font(.footnote).foregroundStyle(.secondary)
                        if let raw = link.url, raw.hasPrefix("https://"), let url = URL(string: raw) {
                            PrimaryButton(title: "knowledge.openOriginal", systemImage: "arrow.up.forward.app", id: "knowledge.source.open") {
                                UIApplication.shared.open(url)
                            }
                        }
                        HStack(spacing: 16) {
                            Button("knowledge.copyLink") {
                                copyToPasteboard(session.service.origin + "/knowledge/sources/\(model.linkId)")
                                session.notify(.linkCopied)
                            }
                            .accessibilityIdentifier("knowledge.source.copyLink")
                            if model.canWrite {
                                Button("native.knowledge.removeLink", role: .destructive) { removing = true }
                                    .disabled(model.busy)
                                    .accessibilityIdentifier("knowledge.source.remove")
                            }
                        }
                        .buttonStyle(.bordered)
                    }
                    .padding(16)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            } else if model.link.problem == .noAccess {
                KnowledgeNoAccess(title: "knowledge.linkedSourceNotFound", message: nil, systemImage: "link", id: "knowledge.source.gone") { dismiss() }
            } else if let p = model.link.problem {
                ErrorState(title: LocalizedStringKey(loadProblemText(p, failed: "native.knowledge.pageFailed")), id: "knowledge.source.failed") { Task { await model.load() } }
            } else {
                SkeletonRows(id: "knowledge.source.loading")
            }
        }
        .navigationTitle(Text(verbatim: model.link.value?.title ?? ""))
        .navigationBarTitleDisplayMode(.inline)
        .knowledgeChrome(session)
        .task { await model.load() }
        .onChange(of: model.removed) { _, r in if r { dismiss() } }
        .alert(Text(verbatim: KT.format("native.knowledge.removeLinkConfirm", model.link.value?.title ?? "")), isPresented: $removing) {
            Button("kernel.common.remove", role: .destructive) { model.remove() }
                .accessibilityIdentifier("knowledge.source.remove.confirm")
            Button("kernel.common.cancel", role: .cancel) {}
        }
        .knowledgeScreen("knowledge.source")
    }
}

// ---- synced sources ----------------------------------------------------------------------

/// The synced sources settings section (charter app-settings:knowledge:synced-sources, D25):
/// each source with its app, who it is shared with, last sync and status; Sync now and Remove
/// (one confirm naming it); Add source.
struct KnowledgeSyncedSourcesScreen: View {
    let app: AppModel
    let session: KnowledgeSession
    @State private var model: SyncedSourcesModel
    @State private var removing: ListKnowledgeSyncedSourcesDataItem?

    init(app: AppModel, session: KnowledgeSession) {
        self.app = app
        self.session = session
        _model = State(initialValue: SyncedSourcesModel(session: session))
    }

    var body: some View {
        Group {
            if let list = model.rows.value {
                List {
                    Section {
                        Text("knowledge.settingsPage.syncedSources.description").font(.subheadline).foregroundStyle(.secondary)
                        if model.permissions.write {
                            Button("knowledge.addSource", systemImage: "plus") { app.push(.knowledgeSyncedSourceAdd) }
                                .accessibilityIdentifier("knowledge.syncedSources.add")
                        }
                    }
                    if list.isEmpty {
                        EmptyState(title: "knowledge.noSyncedSourcesYetAddOne", systemImage: "arrow.triangle.2.circlepath", id: "knowledge.syncedSources.empty")
                    }
                    ForEach(list, id: \.id) { row in sourceRow(row) }
                }
                .listStyle(.insetGrouped)
                .refreshable { await model.load() }
            } else if model.rows.problem != nil {
                ErrorState(title: "knowledge.failedToLoadSyncedSources", id: "knowledge.syncedSources.failed") { model.retry() }
            } else {
                SkeletonRows(id: "knowledge.syncedSources.loading")
            }
        }
        .navigationTitle("knowledge.settingsPage.syncedSources.title")
        .knowledgeChrome(session, stale: model.rows.stale)
        .task { await model.start() }
        .alert(Text(verbatim: KT.format("knowledge.confirmRemoveSync", removing?.displayName ?? "")),
               isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing) { row in
            Button("kernel.common.remove", role: .destructive) { model.remove(row) }
                .accessibilityIdentifier("knowledge.syncedSources.remove.confirm")
            Button("kernel.common.cancel", role: .cancel) {}
        }
        .knowledgeScreen("knowledge.syncedSources")
    }

    private func sourceRow(_ row: ListKnowledgeSyncedSourcesDataItem) -> some View {
        let shared = KT.text(row.ownerUserId == nil
            ? "knowledge.settingsPage.syncedSources.scopeValue.organization" : "knowledge.settingsPage.syncedSources.scopeValue.personal")
        let last = row.lastSyncAt.map(relativeTime) ?? KT.text("knowledge.neverSynced")
        return VStack(alignment: .leading, spacing: 6) {
            ListRow(id: "knowledge.syncedSources.row.\(row.id).info", title: row.displayName,
                    subtitle: [sourceAppText(row.appName), shared, last].joined(separator: " · ")) { // native-i18n-ignore: list separator
                Image(systemName: "arrow.triangle.2.circlepath").foregroundStyle(.secondary)
            } accessory: {
                Text(verbatim: syncStatusText(KnowledgeClient.companion.syncStatus(row: row)))
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(.secondary)
            }
            if !session.isOffline && model.canAct(row) {
                HStack(spacing: 16) {
                    Button("knowledge.syncNow") { model.syncNow(row) }
                        .accessibilityIdentifier("knowledge.syncedSources.row.\(row.id).sync")
                    Button("kernel.common.remove", role: .destructive) { removing = row }
                        .accessibilityIdentifier("knowledge.syncedSources.row.\(row.id).remove")
                }
                .buttonStyle(.borderless)
                .disabled(model.busy.contains(row.id))
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("knowledge.syncedSources.row.\(row.id)")
    }
}

/// "Add synced source" (charter app-tab:knowledge:synced-source-add): the Drive folder id
/// (the paste field, as on the web), name, interval, scope (Shared with org only with the
/// scope, with the line saying why), sensitivity; one keyed submit at a time.
struct KnowledgeAddSourceScreen: View {
    let session: KnowledgeSession
    @State private var model: AddSourceModel
    @State private var interval = "60"
    @Environment(\.dismiss) private var dismiss

    init(session: KnowledgeSession) {
        self.session = session
        _model = State(initialValue: AddSourceModel(session: session))
    }

    var body: some View {
        Form {
            Section {
                Text("knowledge.mountAnExternalFolderSoIts").font(.subheadline).foregroundStyle(.secondary)
                if model.noKinds {
                    Text("native.knowledge.noSourceKinds").accessibilityIdentifier("knowledge.addSource.noKinds")
                }
            }
            Section {
                TextField("knowledge.driveFolderId", text: binding({ $0.folderId }) { f, v in SwiftKnowledge.shared.form(form: f, folderId: v, displayName: nil, intervalMinutes: nil, shared: nil, sensitivity: nil) })
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .accessibilityIdentifier("knowledge.addSource.folderId")
            } footer: {
                Text(model.showProblem && model.form.problem == .folderId ? "native.knowledge.folderIdInvalid" : "native.knowledge.folderIdHelp")
                    .foregroundStyle(model.showProblem && model.form.problem == .folderId ? Color.red : .secondary)
            }
            Section {
                TextField("knowledge.displayName", text: binding({ $0.displayName }) { f, v in SwiftKnowledge.shared.form(form: f, folderId: nil, displayName: v, intervalMinutes: nil, shared: nil, sensitivity: nil) })
                    .accessibilityIdentifier("knowledge.addSource.name")
                TextField("knowledge.syncIntervalMinutes", text: $interval)
                    .keyboardType(.numberPad)
                    .onChange(of: interval) { _, v in
                        let digits = String(v.filter(\.isNumber).prefix(6))
                        if digits != v { interval = digits }
                        if let n = Int32(digits) {
                            model.edit { SwiftKnowledge.shared.form(form: $0, folderId: nil, displayName: nil, intervalMinutes: KotlinInt(int: n), shared: nil, sensitivity: nil) }
                        }
                    }
                    .accessibilityIdentifier("knowledge.addSource.interval")
            } footer: {
                Text("knowledge.effectiveMinimumIs2MinutesThe")
            }
            Section("knowledge.scope") {
                choice("knowledge.personal", selected: !model.form.shared, id: "knowledge.addSource.personal") { setShared(false) }
                if model.permissions.orgSources {
                    choice("knowledge.sharedWithOrg", selected: model.form.shared, id: "knowledge.addSource.shared") { setShared(true) }
                } else {
                    Text("knowledge.youDonTHaveKnowledgeSources").font(.footnote).foregroundStyle(.secondary)
                        .accessibilityIdentifier("knowledge.addSource.noOrgScope")
                }
            }
            if model.form.shared {
                Section("knowledge.sensitivity") {
                    ForEach(sensitivities, id: \.0) { s, label in
                        choice(label, selected: model.form.sensitivity == s, id: "knowledge.addSource.sensitivity.\(s.wire)") {
                            model.edit { SwiftKnowledge.shared.form(form: $0, folderId: nil, displayName: nil, intervalMinutes: nil, shared: nil, sensitivity: s) }
                        }
                    }
                }
            }
            Section {
                if let e = model.error {
                    Text(verbatim: e.isEmpty ? KT.text("knowledge.saveFailed") : e).foregroundStyle(.red)
                        .accessibilityIdentifier("knowledge.addSource.error")
                }
                PrimaryButton(title: model.submitting ? "knowledge.adding" : "knowledge.addSource2", id: "knowledge.addSource.submit", fullWidth: true) {
                    model.submit()
                }
                .disabled(model.submitting)
                .listRowBackground(Color.clear)
            }
        }
        .navigationTitle("knowledge.addSyncedSource")
        .knowledgeChrome(session)
        .task { await model.start() }
        .onChange(of: model.created) { _, c in if c { dismiss() } }
        .knowledgeScreen("knowledge.addSource")
    }

    private var sensitivities: [(CreateKnowledgeDocumentRequestSensitivity, LocalizedStringKey)] {
        [(.`public`, "knowledge.public"), (.internal, "knowledge.internal"), (.confidential, "knowledge.confidential"), (.restricted, "knowledge.restricted")]
    }

    private func setShared(_ shared: Bool) {
        model.edit { SwiftKnowledge.shared.form(form: $0, folderId: nil, displayName: nil, intervalMinutes: nil, shared: KotlinBoolean(bool: shared), sensitivity: nil) }
    }

    private func binding(_ get: @escaping (SyncedSourceForm) -> String, _ set: @escaping (SyncedSourceForm, String) -> SyncedSourceForm) -> Binding<String> {
        Binding(get: { get(model.form) }, set: { v in model.edit { set($0, v) } })
    }

    private func choice(_ label: LocalizedStringKey, selected: Bool, id: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Text(label).foregroundStyle(.primary)
                Spacer()
                if selected { Image(systemName: "checkmark").foregroundStyle(LiaisonColor.accent) }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? [.isSelected] : [])
        .accessibilityIdentifier(id)
    }
}
