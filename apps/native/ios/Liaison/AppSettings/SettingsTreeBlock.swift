// SPDX-License-Identifier: FSL-1.1-ALv2
import Observation
import SwiftUI
@preconcurrency import LiaisonCore

/// A tree block (categories, labels) over the core's `TreeEditor` (the moves, their depth
/// rules, the change count and the reorder payload both apps share). The phone path is a row
/// menu (Rename, Add inside, Move up / Move down, Move to…, Archive behind a confirm). Edits
/// are staged behind ONE Save / Discard bar and saved as the reorder tool's one payload; a
/// conflict says someone else saved first and reloads.
@MainActor
@Observable
final class SettingsTreeModel {
    let app: String
    let block: SettingsTreeBlock
    let service: AppSettingsService
    private(set) var editor: TreeEditor?
    private(set) var loaded = false
    private(set) var loadFailure: SettingsFailure?
    private(set) var saving = false
    private(set) var conflict = false
    private(set) var saveError: String?
    private(set) var pending = false
    var collapsed: Set<String> = []
    /// Read live from the page's connectivity (setting it pins a value, for tests).
    var isOffline: Bool {
        get { offline() }
        set { offline = { newValue } }
    }
    private var offline: @MainActor () -> Bool
    /// A toast for the page (the section screen shows it).
    var toast: ToastMessage? { didSet { if let toast { onToast?(toast) } } }
    var onToast: ((ToastMessage) -> Void)?

    init(app: String, block: SettingsTreeBlock, service: AppSettingsService, isOffline: @escaping @MainActor () -> Bool) {
        self.app = app
        self.block = block
        self.service = service
        offline = isOffline
    }

    func load() async {
        do throws(SettingsFailure) {
            switch try await service.run(app: app, tool: block.list, params: [:], write: false) {
            case .done(let data):
                editor = SwiftAppSettings.shared.tree(dataText: data.compactText, maxDepth: Int32(block.maxDepth))
                loadFailure = nil
                saveError = nil
            case .pending:
                loadFailure = SettingsFailure(status: 202, code: "pending", message: String(localized: "kernel.settingsPage.waitingApproval"))
            }
        } catch {
            loadFailure = error
        }
        conflict = false
        loaded = true
    }

    var rows: [TreeRow] { editor?.rows ?? [] }

    /// The rows on screen: a collapsed node hides its subtree.
    var shownRows: [TreeRow] {
        var hiddenUnder: Set<String> = []
        return rows.filter { row in
            if let p = row.parentKey, hiddenUnder.contains(p) || collapsed.contains(p) {
                hiddenUnder.insert(row.node.key)
                return false
            }
            return true
        }
    }

    var changeCount: Int { Int(editor?.changeCount ?? 0) }

    func row(_ key: String) -> TreeRow? { rows.first { $0.node.key == key } }

    func canAddInside(_ key: String) -> Bool { (row(key).map { Int($0.depth) } ?? block.maxDepth) < block.maxDepth }

    func moveTargets(_ key: String) -> [TreeMoveTarget] { editor?.moveTargets(key: key) ?? [] }

    private func apply(_ next: TreeEditor?) -> Bool {
        guard let next else { return false }
        editor = next
        return true
    }

    func rename(_ key: String, _ name: String) { _ = apply(editor?.rename(key: key, name: name)) }

    func add(_ name: String, inside parent: String?) {
        if apply(editor?.add(parentKey: parent, name: name)) {
            if let parent { collapsed.remove(parent) }
        } else if parent != nil, !name.trimmingCharacters(in: .whitespaces).isEmpty {
            toast = ToastMessage(text: String(format: String(localized: "kernel.settingsPage.tooDeep"), String(block.maxDepth)))
        }
    }

    func shift(_ key: String, by delta: Int) { _ = apply(editor?.shift(key: key, delta: Int32(delta))) }

    func move(_ key: String, to parent: String?) { _ = apply(editor?.moveTo(key: key, parentKey: parent)) }

    func archive(_ key: String) { _ = apply(editor?.archive(key: key)) }

    func discard() { Task { await load() } }

    func save() async {
        guard let editor, changeCount > 0, !saving else { return }
        guard !isOffline else { toast = AppSettingsPageModel.offlineToast(); return }
        guard let params = JSONValue.parse(SwiftAppSettings.shared.reorderParams(editor: editor))?.object else { return }
        saving = true
        defer { saving = false }
        saveError = nil
        pending = false
        do throws(SettingsFailure) {
            let out = try await service.run(app: app, tool: block.reorder, params: params, write: true)
            if case .pending = out { pending = true; return }
            toast = ToastMessage(text: String(localized: "kernel.settingsPage.savedToast"))
            await load()
        } catch {
            if error.isConflict { conflict = true } else { saveError = error.text }
        }
    }
}

struct SettingsTreeBlockView: View {
    @State var model: SettingsTreeModel
    let id: String
    @State private var prompt: Prompt?
    @State private var text = ""
    @State private var moving: String?
    @State private var confirmArchive: String?

    enum Prompt: Identifiable, Equatable {
        case rename(String), add(String?)
        var id: String { switch self { case .rename(let k): "r-\(k)"; case .add(let k): "a-\(k ?? "")" } }
    }

    var body: some View {
        Group {
            // The block's tasks and presentations hang on one row that is always there: on a
            // Group inside a List they would be copied onto every row.
            BlockAnchor()
                .task { if !model.loaded { await model.load() } }
                .alert(promptTitle, isPresented: Binding(get: { prompt != nil }, set: { if !$0 { prompt = nil } })) {
                    TextField(text: $text) { Text("kernel.settingsPage.newItem") }.accessibilityIdentifier("\(id)-name")
                    Button("kernel.settingsPage.cancel", role: .cancel) { prompt = nil }
                    Button("kernel.settingsPage.done") {
                        switch prompt {
                        case .rename(let k)?: model.rename(k, text)
                        case .add(let parent)?: model.add(text, inside: parent)
                        case nil: break
                        }
                        prompt = nil
                    }
                    .accessibilityIdentifier("\(id)-name-done")
                }
                .confirmationDialog(archiveTitle, isPresented: Binding(get: { confirmArchive != nil }, set: { if !$0 { confirmArchive = nil } }),
                                    titleVisibility: .visible) {
                    Button("kernel.settingsPage.archive", role: .destructive) { if let k = confirmArchive { model.archive(k) } }
                        .accessibilityIdentifier("\(id)-archive-confirm")
                    Button("kernel.settingsPage.cancel", role: .cancel) {}
                }
                .sheet(item: Binding(get: { moving.map(IdBox.init) }, set: { moving = $0?.id })) { box in
                    NavigationStack {
                        List {
                            ForEach(Array(model.moveTargets(box.id).enumerated()), id: \.offset) { _, target in
                                Button {
                                    model.move(box.id, to: target.parentKey)
                                    moving = nil
                                } label: {
                                    Text(verbatim: target.path.isEmpty ? String(localized: "kernel.settingsPage.topLevel") : target.path.joined(separator: " › "))
                                }
                                .accessibilityIdentifier("\(id)-move-\(target.parentKey ?? "top")")
                            }
                        }
                        .navigationTitle(Text("kernel.settingsPage.moveTo"))
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("kernel.settingsPage.cancel") { moving = nil } } }
                    }
                    .presentationDetents([.medium, .large])
                }
            if let failure = model.loadFailure {
                VStack(alignment: .leading, spacing: 4) {
                    Text("kernel.settingsPage.listFailed").foregroundStyle(.secondary)
                    Text(verbatim: failure.text).font(.footnote).foregroundStyle(.secondary)
                    Button("kernel.settingsPage.retry") { Task { await model.load() } }.accessibilityIdentifier("\(id)-retry")
                }
                .accessibilityIdentifier("\(id)-failed")
            } else if !model.loaded {
                ProgressView().accessibilityIdentifier("\(id)-loading")
            } else if model.rows.isEmpty {
                Text("kernel.settingsPage.empty").foregroundStyle(.secondary).accessibilityIdentifier("\(id)-empty")
            }
            ForEach(model.shownRows, id: \.node.key) { row in rowView(row) }
            Button { text = ""; prompt = .add(nil) } label: { Label("kernel.settingsPage.newItem", systemImage: "plus") }
                .disabled(model.isOffline || !model.loaded || model.loadFailure != nil)
                .accessibilityIdentifier("\(id)-add")
            if model.conflict {
                VStack(alignment: .leading, spacing: 4) {
                    Text("kernel.settingsPage.conflict").font(.footnote)
                    Button("kernel.settingsPage.reload") { Task { await model.load() } }.accessibilityIdentifier("\(id)-reload")
                }
                .accessibilityIdentifier("\(id)-conflict")
            }
            if let e = model.saveError {
                Text(verbatim: String(format: String(localized: "native.appSettings.saveFailed"), e)).font(.footnote).foregroundStyle(.secondary)
                    .accessibilityIdentifier("\(id)-error")
            }
            if model.pending {
                Label("kernel.settingsPage.waitingApproval", systemImage: "hourglass").font(.footnote).foregroundStyle(.secondary)
                    .accessibilityIdentifier("\(id)-pending")
            }
            if model.changeCount > 0 {
                DirtyBar(count: model.changeCount, saving: model.saving, id: id,
                         save: { Task { await model.save() } }, discard: model.discard)
            }
        }
    }

    private var promptTitle: Text {
        switch prompt {
        case .rename?: Text("kernel.settingsPage.rename")
        case .add(_?)?: Text("kernel.settingsPage.addInside")
        default: Text("kernel.settingsPage.newItem")
        }
    }

    private var archiveTitle: Text {
        let name = confirmArchive.flatMap { model.row($0)?.node.name } ?? ""
        return Text(verbatim: String(format: String(localized: "kernel.settingsPage.archiveConfirmAction"),
                                     String(localized: "kernel.settingsPage.archive"), name))
    }

    @ViewBuilder private func rowView(_ row: TreeRow) -> some View {
        let key = row.node.key
        let hasChildren = !row.node.children.isEmpty
        HStack(spacing: 8) {
            if hasChildren {
                Button {
                    if model.collapsed.contains(key) { model.collapsed.remove(key) } else { model.collapsed.insert(key) }
                } label: {
                    Image(systemName: model.collapsed.contains(key) ? "chevron.right" : "chevron.down")
                        .accessibilityLabel(Text(model.collapsed.contains(key) ? "kernel.settingsPage.expand" : "kernel.settingsPage.collapse"))
                }
                .buttonStyle(.borderless)
                .accessibilityIdentifier("\(id)-toggle-\(key)")
            }
            Text(verbatim: row.node.name)
            if row.change.name == "NEW" {
                StagedBadge(key: "kernel.settingsPage.stagedNew")
            } else if row.change.name == "EDITED" {
                StagedBadge(key: "kernel.settingsPage.stagedEdited")
            }
            Spacer()
            Menu {
                Button("kernel.settingsPage.rename") { text = row.node.name; prompt = .rename(key) }
                if model.canAddInside(key) {
                    Button("kernel.settingsPage.addInside") { text = ""; prompt = .add(key) }
                }
                Button("kernel.settingsPage.moveUp") { model.shift(key, by: -1) }.disabled(row.index == 0)
                Button("kernel.settingsPage.moveDown") { model.shift(key, by: 1) }.disabled(row.index + 1 >= row.siblingCount)
                if !model.moveTargets(key).isEmpty {
                    Button("kernel.settingsPage.moveTo") { moving = key }
                }
                Button("kernel.settingsPage.archive", role: .destructive) { confirmArchive = key }
            } label: {
                Image(systemName: "ellipsis.circle").accessibilityLabel(Text("kernel.settingsPage.moreActions"))
            }
            .disabled(model.isOffline)
            .accessibilityIdentifier("\(id)-menu-\(key)")
        }
        .padding(.leading, CGFloat(Int(row.depth) - 1) * 20)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("\(id)-node-\(key)")
    }
}
