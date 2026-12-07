// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import UniformTypeIdentifiers
@preconcurrency import LiaisonCore

/// Import from Notion (charter app-tab:knowledge:import): Upload, Preview, Import, Report.
/// The zip is picked from Files (S19), copied into the app's own folder and read by parts,
/// never unzipped on the device.
struct KnowledgeImportScreen: View {
    let app: AppModel
    let session: KnowledgeSession
    @State private var model: ImportModel
    @State private var picking = false
    @State private var confirmUndo = false

    init(app: AppModel, session: KnowledgeSession) {
        self.app = app
        self.session = session
        _model = State(initialValue: ImportModel(session: session))
    }

    var body: some View {
        Group {
            if !model.ready {
                SkeletonRows(id: "knowledge.import.loading", rows: 4)
            } else if !model.permissions.importRun {
                EmptyState(title: "knowledge.notionImport.noScope", systemImage: "lock", id: "knowledge.import.noScope")
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        steps
                        switch model.step {
                        case .upload: uploadStep
                        case .preview: previewStep
                        case .run, .report: runStep
                        }
                    }
                    .padding(16)
                    .frame(maxWidth: 760, alignment: .leading)
                    .frame(maxWidth: .infinity)
                }
            }
        }
        .navigationTitle("knowledge.notionImport.title")
        .knowledgeChrome(session)
        .task { await model.start() }
        .onDisappear { model.stop() }
        .fileImporter(isPresented: $picking, allowedContentTypes: [.zip, .data], allowsMultipleSelection: false) { result in
            guard case .success(let urls) = result, let url = urls.first, let file = PickedImportFile.copy(url) else { return }
            model.choose(file)
        }
        .alert("knowledge.notionImport.undo", isPresented: $confirmUndo) {
            Button("knowledge.notionImport.undoConfirmAction", role: .destructive) { model.undo() }
                .accessibilityIdentifier("knowledge.import.undo.confirm")
            Button("knowledge.notionImport.undoCancel", role: .cancel) {}
                .accessibilityIdentifier("knowledge.import.undo.cancel")
        } message: {
            Text("knowledge.notionImport.undoConfirm")
        }
        .knowledgeScreen("knowledge.import")
    }

    private var steps: some View {
        let names: [(ImportStep, String)] = [
            (.upload, "knowledge.notionImport.stepUpload"), (.preview, "knowledge.notionImport.stepPreview"),
            (.run, "knowledge.notionImport.stepImport"), (.report, "knowledge.notionImport.stepReport"),
        ]
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) { stepLabels(names) }
            VStack(alignment: .leading, spacing: 4) { stepLabels(names) }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("knowledge.import.steps")
    }

    private func stepLabels(_ names: [(ImportStep, String)]) -> some View {
        ForEach(Array(names.enumerated()), id: \.offset) { i, pair in
            let current = pair.0 == model.step
            Text(verbatim: KT.format("native.knowledge.step", String(i + 1), KT.text(pair.1)))
                .font(.footnote.weight(current ? .semibold : .regular))
                .foregroundStyle(current ? LiaisonColor.accent : .secondary)
        }
    }

    @ViewBuilder
    private var uploadStep: some View {
        Text("knowledge.notionImport.howTitle").font(.headline).accessibilityAddTraits(.isHeader)
        Text("knowledge.notionImport.how1")
        Text("knowledge.notionImport.how2")
        Text("knowledge.notionImport.how3")
        if let p = model.progress {
            VStack(alignment: .leading, spacing: 6) {
                Text(verbatim: KT.format("knowledge.notionImport.uploading", model.fileName ?? "", String(Int(p * 100))))
                ProgressView(value: p)
            }
            .accessibilityIdentifier("knowledge.import.progress")
        } else if model.reading {
            HStack { ProgressView(); Text("knowledge.notionImport.reading") }
                .accessibilityIdentifier("knowledge.import.progress")
        } else {
            PrimaryButton(title: "knowledge.notionImport.choose", systemImage: "doc.zipper", id: "knowledge.import.choose") {
                if session.isOffline { session.notify(.offline) } else { picking = true }
            }
        }
        if let r = model.refusal {
            Text(verbatim: notionRefusalText(r)).foregroundStyle(.red).accessibilityIdentifier("knowledge.import.refusal")
        }
        if model.uploadFailed {
            Text("knowledge.notionImport.uploadFailed").foregroundStyle(.red).accessibilityIdentifier("knowledge.import.refusal")
        }
        Text("knowledge.notionImport.nothingYet").font(.footnote).foregroundStyle(.secondary)
    }

    @ViewBuilder
    private var previewStep: some View {
        if let p = model.preview {
            Text(verbatim: KT.format("knowledge.notionImport.previewIntro", model.fileName ?? "", formatBytes(model.fileSize)))
                .accessibilityIdentifier("knowledge.import.preview")
            Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 6) {
                count(p.folders, "knowledge.notionImport.folders")
                count(p.pages, "knowledge.notionImport.pages")
                count(p.files, "knowledge.notionImport.files")
                count(p.already, "knowledge.notionImport.alreadyThere")
            }
            Text("knowledge.notionImport.willNotCome").font(.headline).accessibilityAddTraits(.isHeader)
            Losses(summary: p.losses, emptyText: "knowledge.notionImport.allComes")
            Text("knowledge.notionImport.whoTitle").font(.headline).accessibilityAddTraits(.isHeader)
            ForEach([
                (ImportAccess.`private`, "knowledge.notionImport.whoPrivate", "knowledge.notionImport.whoPrivateHelp"),
                (.view, "knowledge.notionImport.whoView", "knowledge.notionImport.whoViewHelp"),
                (.edit, "knowledge.notionImport.whoEdit", "knowledge.notionImport.whoEditHelp"),
            ], id: \.0) { access, title, help in
                Button { model.setAccess(access) } label: {
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: model.access == access ? "largecircle.fill.circle" : "circle")
                            .foregroundStyle(model.access == access ? LiaisonColor.accent : .secondary)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(LocalizedStringKey(title)).foregroundStyle(.primary)
                            Text(LocalizedStringKey(help)).font(.footnote).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 0)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(model.checking)
                .accessibilityAddTraits(model.access == access ? [.isSelected] : [])
                .accessibilityIdentifier("knowledge.import.access.\(access.wire)")
            }
            if model.checking { Text("knowledge.notionImport.checking").foregroundStyle(.secondary) }
            if p.tooManyRefused {
                Text(verbatim: KT.format("knowledge.notionImport.tooManyRefused", String(Double(Int(p.errorRate * 1000)) / 10))).foregroundStyle(.red)
            }
            if p.nothingNew { Text("knowledge.notionImport.nothingNew") }
            if model.startFailed { Text("knowledge.notionImport.startFailed").foregroundStyle(.red) }
            if !p.nothingNew && !p.tooManyRefused {
                let n = Int(p.pagesToCreate)
                PrimaryButton(
                    title: LocalizedStringKey(model.starting ? KT.text("knowledge.notionImport.starting") : KT.count("native.knowledge.importPages", n)),
                    id: "knowledge.import.start"
                ) { model.startImport() }
                .disabled(model.starting || model.checking)
            }
            Button("knowledge.notionImport.chooseAnother") { model.chooseAnother() }
                .accessibilityIdentifier("knowledge.import.chooseAnother")
        }
    }

    private func count(_ n: Int64, _ label: LocalizedStringKey) -> some View {
        GridRow {
            Text(verbatim: n.formatted()).font(.title3.weight(.semibold)).monospacedDigit()
            Text(label).foregroundStyle(.secondary)
        }
    }

    @ViewBuilder
    private var runStep: some View {
        if let run = model.run {
            VStack(alignment: .leading, spacing: 10) {
                if model.undone != nil || run.status == "undone" {
                    Text(verbatim: KT.format("knowledge.notionImport.undoneTitle", String(model.undone.map { $0.records?.int64Value ?? $0.deleted } ?? 0))).font(.headline)
                    if model.undone?.refused.isEmpty ?? true { Text("knowledge.notionImport.undoneAll") }
                } else if run.active {
                    Text(verbatim: runningText(run)).font(.headline)
                    ProgressView(value: total.map { min(Double(run.done) / Double($0), 1) } ?? 0)
                    Text("native.knowledge.leaveHint").font(.footnote).foregroundStyle(.secondary)
                } else {
                    Text(run.status == "done" ? "knowledge.notionImport.doneTitle" : run.status == "failed" ? "knowledge.notionImport.failedTitle" : "knowledge.notionImport.cancelledTitle")
                        .font(.headline)
                    let created = Int(run.created.values.reduce(0) { $0 + $1.int64Value })
                    Text(verbatim: KT.count("native.knowledge.createdCount", created))
                    if run.losses.total == 0 {
                        Text("knowledge.notionImport.everythingCame")
                    } else {
                        Text(verbatim: KT.count("native.knowledge.lostCount", Int(run.losses.total)))
                        Losses(summary: run.losses, emptyText: nil)
                        Button("knowledge.notionImport.copy") { copyToPasteboard(lossList(run.losses)) }
                            .accessibilityIdentifier("knowledge.import.copy")
                    }
                    if model.permissions.importUndo {
                        SecondaryButton(title: "knowledge.notionImport.undo", systemImage: "arrow.uturn.backward", id: "knowledge.import.undo") { confirmUndo = true }
                            .disabled(model.undoing)
                    } else {
                        Text("knowledge.notionImport.undoNoScope").font(.footnote).foregroundStyle(.secondary)
                    }
                    if model.undoFailed { Text("knowledge.notionImport.undoFailed").foregroundStyle(.red) }
                }
                if run.finished {
                    HStack(spacing: 16) {
                        Button("knowledge.notionImport.openKnowledge") { app.popTo(.knowledgeHome) }
                            .accessibilityIdentifier("knowledge.import.openKnowledge")
                        Button("knowledge.notionImport.another") { model.another() }
                            .accessibilityIdentifier("knowledge.import.another")
                    }
                    .buttonStyle(.bordered)
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(run.active ? "knowledge.import.run" : "knowledge.import.report")
        }
    }

    /// What the run will make, as the preview counted it (unknown when the screen opened on a run).
    private var total: Int64? { model.preview.map(\.pagesToCreate).flatMap { $0 > 0 ? $0 : nil } }

    private func runningText(_ run: ImportRunView) -> String {
        if run.status == "queued" { return KT.text("knowledge.notionImport.queued") }
        if run.status == "undoing" { return KT.text("knowledge.notionImport.undoing") }
        if let total { return KT.format("knowledge.notionImport.running", String(run.done), String(total)) }
        return KT.format("knowledge.notionImport.runningNoTotal", String(run.done))
    }

    private func lossList(_ s: LossSummary) -> String {
        s.groups.flatMap { g in (g.second as? [LossItem] ?? []).map { "\(lossGroupText(g.first! as LossGroup)): \(lossLine($0))" } }.joined(separator: "\n") // native-i18n-ignore: list layout
    }
}

/// What will not come across (or did not), grouped.
private struct Losses: View {
    static let maxShown = 20
    let summary: LossSummary
    let emptyText: LocalizedStringKey?

    var body: some View {
        if summary.total == 0, let emptyText {
            Text(emptyText).foregroundStyle(.secondary)
        }
        ForEach(Array(summary.groups.enumerated()), id: \.offset) { _, pair in
            if let group = pair.first, let items = pair.second as? [LossItem] {
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: lossGroupText(group as LossGroup)).font(.subheadline.weight(.semibold))
                    ForEach(Array(items.prefix(Self.maxShown).enumerated()), id: \.offset) { _, item in
                        Text(verbatim: lossLine(item)).font(.footnote).foregroundStyle(.secondary)
                    }
                    if items.count > Self.maxShown {
                        Text(verbatim: KT.format("knowledge.notionImport.notListed", String(items.count - Self.maxShown))).font(.footnote)
                    }
                }
            }
        }
        if summary.notListed > 0 {
            Text(verbatim: KT.format("knowledge.notionImport.notListed", String(summary.notListed))).font(.footnote).foregroundStyle(.secondary)
        }
    }
}

private func lossLine(_ item: LossItem) -> String {
    if item.group == .rowsPast, let count = item.count {
        return KT.format("knowledge.notionImport.rowsPastDetail", count.stringValue, String(item.max?.int64Value ?? 0)) + " · " + item.where // native-i18n-ignore: list separator
    }
    if let d = item.detail { return item.where + " · " + d } // native-i18n-ignore: list separator
    return item.where
}

private func lossGroupText(_ g: LossGroup) -> String {
    switch g {
    case .alreadyImported: KT.text("knowledge.notionImport.group.alreadyImported")
    case .inTrash: KT.text("knowledge.notionImport.group.inTrash")
    case .importedDeleted: KT.text("knowledge.notionImport.group.importedDeleted")
    case .importedHidden: KT.text("knowledge.notionImport.group.importedHidden")
    case .webImage: KT.text("knowledge.notionImport.group.webImage")
    case .embed: KT.text("knowledge.notionImport.group.embed")
    case .deadLink: KT.text("knowledge.notionImport.group.deadLink")
    case .fileMissing: KT.text("knowledge.notionImport.group.fileMissing")
    case .fileNotCarried: KT.text("knowledge.notionImport.group.fileNotCarried")
    case .pageTooLarge: KT.text("knowledge.notionImport.group.pageTooLarge")
    case .storageFull: KT.text("knowledge.notionImport.group.storageFull")
    case .rowsPast: KT.text("knowledge.notionImport.group.rowsPast")
    case .databaseRows: KT.text("knowledge.notionImport.group.databaseRows")
    case .relationColumn: KT.text("knowledge.notionImport.group.relationColumn")
    case .unknownBlock: KT.text("knowledge.notionImport.group.unknownBlock")
    case .failed: KT.text("knowledge.notionImport.group.failed")
    case .other: KT.text("knowledge.notionImport.group.other")
    }
}

func notionRefusalText(_ r: NotionRefusal) -> String {
    switch r {
    case .pdf: KT.text("knowledge.notionImport.refusal.pdf")
    case .html: KT.text("knowledge.notionImport.refusal.html")
    case .notZip: KT.text("knowledge.notionImport.refusal.notZip")
    case .htmlExport: KT.text("knowledge.notionImport.refusal.htmlExport")
    case .noPages: KT.text("knowledge.notionImport.refusal.noPages")
    case .encrypted: KT.text("knowledge.notionImport.refusal.encrypted")
    case .zipBomb: KT.text("knowledge.notionImport.refusal.zipBomb")
    case .tooManyEntries: KT.text("knowledge.notionImport.refusal.tooManyEntries")
    case .unsafeEntry: KT.text("knowledge.notionImport.refusal.unsafeEntry")
    case .unsupportedMethod: KT.text("knowledge.notionImport.refusal.unsupportedMethod")
    case .tooLarge: KT.text("knowledge.notionImport.refusal.tooLarge")
    case .nestedTooDeep: KT.text("knowledge.notionImport.refusal.nestedTooDeep")
    case .forbidden: KT.text("knowledge.notionImport.refusal.forbidden")
    case .other: KT.text("knowledge.notionImport.refusal.other")
    }
}

/// A picked export copied into the app's own temporary folder (the security-scoped URL does
/// not outlive the pick), read by parts by the core.
enum PickedImportFile {
    static func copy(_ url: URL) -> ImportFile? {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("knowledge-import", isDirectory: true)
        try? FileManager.default.removeItem(at: dir)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let dest = dir.appendingPathComponent(url.lastPathComponent)
        do { try FileManager.default.copyItem(at: url, to: dest) } catch { return nil }
        let size = (try? FileManager.default.attributesOfItem(atPath: dest.path)[.size] as? NSNumber)?.int64Value ?? 0
        let mime = UTType(filenameExtension: dest.pathExtension)?.preferredMIMEType ?? "application/zip"
        return PathImportFile(path: dest.path, name: dest.lastPathComponent, size: size, mimeType: mime)
    }

    /// The copies go (sign-out).
    static func wipe() {
        try? FileManager.default.removeItem(at: FileManager.default.temporaryDirectory.appendingPathComponent("knowledge-import", isDirectory: true))
    }
}
