// SPDX-License-Identifier: FSL-1.1-ALv2
import Observation
import SwiftUI
import UIKit
import UniformTypeIdentifiers
@preconcurrency import LiaisonCore

/// A list block: the rows the app's list tool answers, in the declared columns. Edits are
/// staged: Add puts a "New" row, Edit marks a row "Edited", Remove (confirmed) marks it
/// "Removed on Save"; ONE Save / Discard bar commits them (removals, then edits, then
/// creates) or puts the stored rows back. A create result's `revealOnCreate` key (a
/// generated secret) is shown ONCE and never kept; a create that waits for approval says so.
/// An op the server refuses stays staged with its message. Every create, update and removal
/// carries an Idempotency-Key kept until it has an answer (a lost answer never double-creates).
@MainActor
@Observable
final class SettingsListModel {
    struct StagedCreate: Identifiable, Equatable {
        let id: String
        var values: [String: JSONValue]
        var error: String?
    }

    let app: String
    let block: SettingsListBlock
    let service: AppSettingsService
    private(set) var rows: [[String: JSONValue]] = []
    private(set) var loaded = false
    private(set) var loadFailure: SettingsFailure?
    private(set) var creates: [StagedCreate] = []
    private(set) var edits: [String: [String: JSONValue]] = [:]
    private(set) var editErrors: [String: String] = [:]
    private(set) var removals: Set<String> = []
    private(set) var removalErrors: [String: String] = [:]
    private(set) var saving = false
    /// Something parked for approval on the last Save.
    private(set) var pending = false
    /// Generated secrets to show once; cleared by Done.
    private(set) var revealed: [String] = []
    /// A create succeeded but its answer carried no secret (a create sent again after a lost
    /// answer is answered with its id only): the key exists and can never be shown.
    private(set) var revealLost = false
    /// Read live from the page's connectivity (setting it pins a value, for tests).
    var isOffline: Bool {
        get { offline() }
        set { offline = { newValue } }
    }
    private var offline: @MainActor () -> Bool
    /// The clock relative times read (pinned in screenshots).
    var now: () -> Date = Date.init
    /// A toast for the page (the section screen shows it).
    var toast: ToastMessage? { didSet { if let toast { onToast?(toast) } } }
    var onToast: ((ToastMessage) -> Void)?

    init(app: String, block: SettingsListBlock, service: AppSettingsService, isOffline: @escaping @MainActor () -> Bool) {
        self.app = app
        self.block = block
        self.service = service
        offline = isOffline
    }

    static func rowId(_ row: [String: JSONValue]) -> String? {
        switch row["id"] {
        case .string(let s)?: s
        case .number(let n)?: SettingsFieldRow.number(n)
        default: nil
        }
    }

    var changeCount: Int { creates.count + edits.count + removals.count }

    func load() async {
        do throws(SettingsFailure) {
            switch try await service.run(app: app, tool: block.list, params: [:], write: false) {
            case .done(let data): rows = data.rows; loadFailure = nil
            case .pending: loadFailure = SettingsFailure(status: 202, code: "pending", message: String(localized: "kernel.settingsPage.waitingApproval"))
            }
        } catch {
            loadFailure = error
        }
        loaded = true
    }

    func stageCreate(_ values: [String: JSONValue]) {
        creates.append(StagedCreate(id: UUID().uuidString, values: values))
    }

    func stageEdit(_ rowId: String, _ values: [String: JSONValue]) {
        edits[rowId] = values
        editErrors[rowId] = nil
    }

    func stageRemoval(_ rowId: String) { removals.insert(rowId); removalErrors[rowId] = nil }

    func undo(rowId: String) {
        edits[rowId] = nil
        editErrors[rowId] = nil
        removals.remove(rowId)
        removalErrors[rowId] = nil
    }

    func undoCreate(_ id: String) { creates.removeAll { $0.id == id } }

    func discard() {
        creates = []
        edits = [:]
        editErrors = [:]
        removals = []
        removalErrors = [:]
    }

    func dismissReveal() { revealed = [] }

    func save() async {
        guard changeCount > 0, !saving else { return }
        guard !isOffline else { toast = AppSettingsPageModel.offlineToast(); return }
        saving = true
        pending = false
        revealLost = false
        defer { saving = false }
        var changed = false
        if let archive = block.archive {
            for id in removals.sorted() {
                let action = "archive:\(id)"
                switch await call(archive, ["id": .string(id)], action: action) {
                case .success(.pending): pending = true; removals.remove(id); changed = true
                case .success: removals.remove(id); changed = true
                case .failure(let f): removalErrors[id] = f.text
                }
            }
        }
        if let update = block.update {
            for (id, values) in edits.sorted(by: { $0.key < $1.key }) {
                var params = values
                params["id"] = .string(id)
                let action = "update:\(id)"
                switch await call(update, params, action: action) {
                case .success(.pending): pending = true; edits[id] = nil; changed = true
                case .success: edits[id] = nil; changed = true
                case .failure(let f): editErrors[id] = f.text
                }
            }
        }
        if let create = block.create {
            for staged in creates {
                let action = "create:\(staged.id)"
                switch await call(create, staged.values, action: action) {
                case .success(.pending):
                    pending = true
                    creates.removeAll { $0.id == staged.id }
                    changed = true
                case .success(.done(let data)):
                    if let key = block.revealOnCreate {
                        if let secret = data.at(path: key)?.string, !secret.isEmpty { revealed.append(secret) } else { revealLost = true }
                    }
                    creates.removeAll { $0.id == staged.id }
                    changed = true
                case .failure(let f):
                    if let i = creates.firstIndex(where: { $0.id == staged.id }) { creates[i].error = f.text }
                }
            }
        }
        if changed { await load() }
    }

    func runRowAction(_ action: SettingsRowAction, rowId: String) async {
        guard !isOffline else { toast = AppSettingsPageModel.offlineToast(); return }
        switch await call(action.tool, ["id": .string(rowId)], action: "row:\(action.tool):\(rowId)") {
        case .success(.pending): toast = ToastMessage(text: String(localized: "kernel.settingsPage.waitingApproval"), systemImage: "hourglass")
        case .success: toast = ToastMessage(text: String(localized: "kernel.settingsPage.actionDone")); await load()
        case .failure(let f): toast = ToastMessage(text: f.text, systemImage: "exclamationmark.circle")
        }
    }

    /// One write with its kept Idempotency-Key.
    private func call(_ tool: String, _ params: [String: JSONValue], action: String) async -> Result<SettingsToolOutcome, SettingsFailure> {
        do throws(SettingsFailure) {
            let out = try await service.run(app: app, tool: tool, params: params, write: true)
            return .success(out)
        } catch {
            return .failure(error)
        }
    }

    /// A cell as its column reads.
    func cell(_ row: [String: JSONValue], _ column: SettingsListColumn) -> String {
        let v = JSONValue.object(row).at(path: column.key)
        switch column.format {
        case .datetime:
            guard let s = v?.string, let date = ISO8601.parse(s) else { return String(localized: "kernel.settingsPage.never") }
            let f = RelativeDateTimeFormatter()
            f.dateTimeStyle = .named
            return f.localizedString(for: date, relativeTo: now())
        case .enum, .status:
            guard let v else { return "" }
            return column.options.first { $0.value == v }.map(SettingsText.option) ?? v.display
        case .basisPoints:
            guard let n = v?.double else { return "" }
            return (n / 10_000).formatted(.percent)
        case .text:
            guard let v else { return "" }
            switch v {
            case .null, .object: return ""
            case .bool(let b): return b ? "✓" : ""
            case .array(let a): return a.map(\.display).joined(separator: ", ")
            default: return v.display
            }
        }
    }
}

struct SettingsListBlockView: View {
    @State var model: SettingsListModel
    let id: String
    @State private var adding = false
    @State private var editing: String?
    @State private var confirmRemove: String?

    var body: some View {
        Group {
            // The block's tasks and presentations hang on one row that is always there: on a
            // Group inside a List they would be copied onto every row.
            BlockAnchor()
                .task { if !model.loaded { await model.load() } }
                .sheet(isPresented: $adding) {
                    ListRowForm(title: SettingsText.of(model.block.titleKey, model.block.title ?? String(localized: "kernel.settingsPage.newItem")),
                                fields: model.block.createFields, initial: [:], id: "\(id)-form") { model.stageCreate($0) }
                }
                .sheet(item: Binding(get: { editing.map(IdBox.init) }, set: { editing = $0?.id })) { box in
                    let row = model.rows.first { SettingsListModel.rowId($0) == box.id } ?? [:]
                    ListRowForm(title: String(localized: "kernel.settingsPage.edit"), fields: model.block.createFields,
                                initial: model.edits[box.id] ?? row, id: "\(id)-form") { model.stageEdit(box.id, $0) }
                }
                .sheet(isPresented: Binding(get: { !model.revealed.isEmpty }, set: { if !$0 { model.dismissReveal() } })) {
                    RevealOnceSheet(secrets: model.revealed, id: "\(id)-reveal") { model.dismissReveal() }
                        .interactiveDismissDisabled()
                }
            if let title = model.block.title {
                Text(verbatim: SettingsText.of(model.block.titleKey, title)).font(.headline)
                    .accessibilityAddTraits(.isHeader)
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
            } else if model.rows.isEmpty && model.creates.isEmpty {
                Text("kernel.settingsPage.empty").foregroundStyle(.secondary).accessibilityIdentifier("\(id)-empty")
            }
            ForEach(Array(model.rows.enumerated()), id: \.offset) { _, row in
                if let rowId = SettingsListModel.rowId(row) { storedRow(row, rowId) }
            }
            ForEach(model.creates) { staged in
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        StagedBadge(key: "kernel.settingsPage.stagedNew")
                        Text(verbatim: firstText(staged.values)).lineLimit(2)
                        Spacer()
                        Button("kernel.settingsPage.undo") { model.undoCreate(staged.id) }.buttonStyle(.borderless)
                    }
                    if let e = staged.error { Text(verbatim: e).font(.footnote).foregroundStyle(.secondary) }
                }
                .accessibilityIdentifier("\(id)-staged")
            }
            if model.block.create != nil {
                Button { adding = true } label: { Label("kernel.settingsPage.add", systemImage: "plus") }
                    .disabled(model.isOffline)
                    .accessibilityIdentifier("\(id)-add")
            }
            if model.pending {
                Label("kernel.settingsPage.waitingApproval", systemImage: "hourglass").font(.footnote).foregroundStyle(.secondary)
                    .accessibilityIdentifier("\(id)-pending")
            }
            if model.revealLost {
                Label("native.appSettings.revealLost", systemImage: "exclamationmark.circle").font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("\(id)-reveal-lost")
            }
            if model.changeCount > 0 {
                DirtyBar(count: model.changeCount, saving: model.saving, id: id,
                         save: { Task { await model.save() } }, discard: model.discard)
            }
        }
    }

    @ViewBuilder private func storedRow(_ row: [String: JSONValue], _ rowId: String) -> some View {
        let removed = model.removals.contains(rowId)
        let edited = model.edits[rowId]
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(Array(model.block.columns.enumerated()), id: \.offset) { index, column in
                        let shown = model.cell(edited.map { row.merging($0) { $1 } } ?? row, column)
                        if index == 0 {
                            Text(verbatim: shown.isEmpty ? "—" : shown).strikethrough(removed)
                        } else if !shown.isEmpty {
                            LabeledContent(SettingsText.of(column.labelKey, column.label)) { Text(verbatim: shown) }
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    if removed { StagedBadge(key: "kernel.settingsPage.stagedRemoval") }
                    else if edited != nil { StagedBadge(key: "kernel.settingsPage.stagedEdited") }
                }
                Spacer()
                if removed || edited != nil {
                    Button("kernel.settingsPage.undo") { model.undo(rowId: rowId) }.buttonStyle(.borderless)
                        .accessibilityIdentifier("\(id)-undo-\(rowId)")
                } else if hasMenu {
                    Menu {
                        if model.block.update != nil && !model.block.createFields.isEmpty {
                            Button("kernel.settingsPage.edit") { editing = rowId }
                        }
                        ForEach(model.block.rowActions, id: \.tool) { action in
                            Button(SettingsText.of(action.labelKey, action.label)) { Task { await model.runRowAction(action, rowId: rowId) } }
                        }
                        if model.block.archive != nil {
                            Button(archiveLabel, role: .destructive) { confirmRemove = rowId }
                        }
                    } label: {
                        Image(systemName: "ellipsis.circle").accessibilityLabel(Text("kernel.settingsPage.moreActions"))
                    }
                    .disabled(model.isOffline)
                    .accessibilityIdentifier("\(id)-menu-\(rowId)")
                }
            }
            if let e = model.editErrors[rowId] ?? model.removalErrors[rowId] {
                Text(verbatim: e).font(.footnote).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("\(id)-row-\(rowId)")
        .confirmationDialog(confirmTitle(row), isPresented: Binding(get: { confirmRemove == rowId }, set: { if !$0 { confirmRemove = nil } }),
                            titleVisibility: .visible) {
            Button(archiveLabel, role: .destructive) { model.stageRemoval(rowId) }
                .accessibilityIdentifier("\(id)-remove-confirm")
            Button("kernel.settingsPage.cancel", role: .cancel) {}
        }
    }

    private var hasMenu: Bool {
        model.block.archive != nil || !model.block.rowActions.isEmpty || (model.block.update != nil && !model.block.createFields.isEmpty)
    }

    private var archiveLabel: String {
        model.block.archiveLabel.map { SettingsText.of(model.block.archiveLabelKey, $0) } ?? String(localized: "kernel.settingsPage.archive")
    }

    private func confirmTitle(_ row: [String: JSONValue]) -> Text {
        let name = model.block.columns.first.map { model.cell(row, $0) } ?? ""
        return Text(verbatim: name.isEmpty
            ? String(format: String(localized: "kernel.settingsPage.archiveConfirmActionUnnamed"), archiveLabel)
            : String(format: String(localized: "kernel.settingsPage.archiveConfirmAction"), archiveLabel, name))
    }

    private func firstText(_ values: [String: JSONValue]) -> String {
        model.block.createFields.lazy.compactMap { values[$0.key]?.display }.first { !$0.isEmpty } ?? ""
    }
}

struct IdBox: Identifiable { let id: String }

/// "New", "Edited", "Removed on Save": a calm capsule.
struct StagedBadge: View {
    let key: LocalizedStringKey
    var body: some View {
        Text(key).font(.caption2.weight(.semibold))
            .padding(.horizontal, 6).padding(.vertical, 1)
            .background(Capsule().fill(Color.secondary.opacity(0.15)))
    }
}

/// ONE Save / Discard bar for a block's staged edits.
struct DirtyBar: View {
    let count: Int
    let saving: Bool
    let id: String
    let save: () -> Void
    let discard: () -> Void

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack { label; Spacer(); buttons }
            VStack(alignment: .leading, spacing: 8) { label; HStack { buttons } }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("\(id)-dirty")
    }

    private var label: some View {
        Text(verbatim: count == 1 ? String(localized: "kernel.settingsPage.unsavedOne")
            : String(format: String(localized: "kernel.settingsPage.unsaved"), String(count)))
            .font(.footnote).foregroundStyle(.secondary)
    }

    @ViewBuilder private var buttons: some View {
        Button("kernel.settingsPage.discard", action: discard).buttonStyle(.borderless).disabled(saving)
            .accessibilityIdentifier("\(id)-discard")
        Button(action: save) {
            if saving { ProgressView() } else { Text("kernel.settingsPage.save").bold() }
        }
        .buttonStyle(.borderless).disabled(saving)
        .accessibilityIdentifier("\(id)-save")
    }
}

/// A list row's create / edit form: the declared fields, Save stages the row.
struct ListRowForm: View {
    let title: String
    let fields: [SettingsField]
    let initial: [String: JSONValue]
    let id: String
    let stage: ([String: JSONValue]) -> Void
    @State private var values: [String: JSONValue] = [:]
    @State private var problems: [String: String] = [:]
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                ForEach(fields) { f in
                    SettingsFieldRow(
                        field: f, value: values[f.key] ?? initial[f.key] ?? f.defaultValue,
                        state: problems[f.key].map(SettingsFieldState.failed), id: "\(id)-\(f.key)"
                    ) { v in
                        values[f.key] = v
                        problems[f.key] = SettingsValidator.problem(f, v)
                    }
                }
            }
            .environment(\.settingsLiveCommit, true)
            .navigationTitle(Text(verbatim: title))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("kernel.settingsPage.cancel") { dismiss() }.accessibilityIdentifier("\(id)-cancel")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("kernel.settingsPage.done") { done() }.accessibilityIdentifier("\(id)-done")
                }
            }
        }
    }

    private func done() {
        var out: [String: JSONValue] = [:]
        var found: [String: String] = [:]
        for f in fields {
            let v = values[f.key] ?? initial[f.key] ?? f.defaultValue ?? .null
            if let p = SettingsValidator.problem(f, v) { found[f.key] = p }
            if v != .null { out[f.key] = v }
        }
        problems = found
        guard found.isEmpty else { return }
        stage(out)
        dismiss()
    }
}

/// A generated secret shown ONCE: hidden from the app switcher snapshot, copied to a
/// local-only pasteboard item that expires, forgotten on Done.
struct RevealOnceSheet: View {
    let secrets: [String]
    let id: String
    let done: () -> Void
    @Environment(\.scenePhase) private var scenePhase
    @State private var copied = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(secrets, id: \.self) { secret in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(verbatim: scenePhase == .active ? secret : String(repeating: "•", count: 24))
                                .font(.body.monospaced()).textSelection(.enabled)
                                .privacySensitive()
                                .accessibilityIdentifier("\(id)-secret")
                            Button {
                                SecretPasteboard.copy(secret)
                                copied = true
                            } label: {
                                Label(copied ? "kernel.settingsPage.copied" : "kernel.settingsPage.copy", systemImage: "doc.on.doc")
                            }
                            .accessibilityIdentifier("\(id)-copy")
                        }
                    }
                } footer: {
                    Text("native.appSettings.revealOnce")
                }
            }
            .navigationTitle(Text("kernel.settingsPage.revealTitle"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("kernel.settingsPage.done", action: done).accessibilityIdentifier("\(id)-done")
                }
            }
        }
    }
}

enum SecretPasteboard {
    /// A local-only (no Universal Clipboard) item that expires after two minutes.
    static func copy(_ secret: String) {
        UIPasteboard.general.setItems(
            [[UTType.plainText.identifier: secret]],
            options: [.localOnly: true, .expirationDate: Date.now.addingTimeInterval(120)])
    }
}

/// The always-present, invisible row a block's tasks and presentations hang on.
struct BlockAnchor: View {
    var body: some View {
        Color.clear
            .frame(height: 0)
            .listRowInsets(EdgeInsets())
            .listRowSeparator(.hidden)
            .accessibilityHidden(true)
    }
}
