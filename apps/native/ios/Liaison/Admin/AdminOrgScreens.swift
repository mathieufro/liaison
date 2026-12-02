// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import UniformTypeIdentifiers
@preconcurrency import LiaisonCore

// ---- organization ---------------------------------------------------------------------------

/// Settings > Organization: one scrolling page of sections (web order), each loading and failing on its own.
struct OrgScreen: View {
    let app: AppModel
    let session: AdminSession
    @State private var model: OrgModel?

    var body: some View {
        Group {
            if let model { OrgBody(app: app, model: model) } else { ProgressView() }
        }
        .navigationTitle(Text("kernel.nav.section.org"))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AdminIds.org)
        .task {
            if model == nil { model = OrgModel(session: session) }
            await model?.start()
        }
        .onDisappear { model?.stop() }
    }
}

private struct OrgBody: View {
    let app: AppModel
    @Bindable var model: OrgModel
    @State private var confirm: AdminConfirm?
    @State private var file: DashExportedFile?
    @State private var preview: URL?

    private var writable: Bool { !model.session.isOffline }

    var body: some View {
        List {
            Section("kernel.nav.section.org") {
                if model.org.value != nil {
                    TextField("kernel.settingsUi.organizationName", text: $model.name).disabled(!writable).accessibilityIdentifier(AdminIds.orgField("name"))
                    TextField("kernel.timezone", text: $model.timezone)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .disabled(!writable).accessibilityIdentifier(AdminIds.orgField("timezone"))
                    TextField("kernel.settingsUi.defaultLocale", text: $model.locale)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .disabled(!writable).accessibilityIdentifier(AdminIds.orgField("locale"))
                    Button("kernel.common.save") { Task { await model.save() } }
                        .disabled(!writable || model.saving)
                        .accessibilityIdentifier(AdminIds.orgSave)
                } else {
                    AdminLoadState(load: model.org) { Task { await model.start() } }
                }
            }
            Section("kernel.orgUsage.storageEstimate") {
                if let u = model.usage.value {
                    if let e = u.storageEstimate {
                        let line = StorageLine.companion.of(e: e)
                        Text(verbatim: line.limitGb.map { ADT.format("kernel.orgUsage.storageEstimateValue", line.usedGb, $0) }
                            ?? ADT.format("kernel.orgUsage.storageEstimateValueUnlimited", line.usedGb))
                        // Calm: a word, never an alarm colour (S14 keeps no plan control here).
                        if line.over { Text("kernel.orgUsage.storageEstimateOver").font(.footnote).foregroundStyle(.secondary) }
                        Text(verbatim: ADT.format(line.partial ? "kernel.orgUsage.storageEstimatePartial" : "kernel.orgUsage.storageEstimateMeasured",
                                                  AdminFormat.date(line.measuredAt)))
                            .font(.footnote).foregroundStyle(.secondary)
                    } else {
                        Text("native.admin.none").foregroundStyle(.secondary)
                    }
                } else {
                    AdminLoadState(load: model.usage) { Task { await model.start() } }
                }
            }
            Section {
                Button(model.starting ? "kernel.orgExport.starting" : "kernel.orgExport.start") { Task { await model.startExport() } }
                    .disabled(!writable || model.starting)
                    .accessibilityIdentifier(AdminIds.exportStart)
                if let rows = model.exports.value {
                    if rows.isEmpty { Text("kernel.orgExport.empty").foregroundStyle(.secondary) }
                    ForEach(rows, id: \.id) { x in exportRow(x) }
                } else {
                    AdminLoadState(load: model.exports, notFound: "kernel.orgExport.loadFailed") { Task { await model.loadExports() } }
                }
            } header: {
                Text("kernel.orgExport.title")
            } footer: {
                Text("kernel.orgExport.help")
            }
            Section {
                if model.rights.runImports {
                    Button("kernel.imports.new.title") { app.push(.adminNewImport, on: .you) }
                        .disabled(!writable)
                        .accessibilityIdentifier(AdminIds.newImportButton)
                }
                if let runs = model.imports.value {
                    if runs.isEmpty { Text("kernel.imports.empty").foregroundStyle(.secondary) }
                    ForEach(runs, id: \.id) { r in importRow(r) }
                } else {
                    AdminLoadState(load: model.imports) { Task { await model.loadImports() } }
                }
            } header: {
                Text("kernel.imports.title")
            } footer: {
                Text("kernel.imports.help")
            }
        }
        .refreshable { await model.start() }
        .onAppear { Task { await model.loadImports() } }
        .adminConfirm($confirm) { c in
            if let run = model.imports.value?.first(where: { $0.id == c.id }) { Task { await model.undo(run) } }
        }
        .sheet(item: $file) { f in DashExportedSheet(file: f) { preview = f.url } }
        .quickLookPreview($preview)
    }

    private func exportRow(_ x: ExportRow) -> some View {
        let who = x.byOperator ? ADT.text("kernel.orgExport.operator") : (x.requester ?? "")
        var parts = [who, AdminFormat.size(x.bytes)]
        if let e = x.expiresAt { parts.append(ADT.text("kernel.orgExport.colExpires") + " " + AdminFormat.date(e)) }
        if let f = x.failureKey { parts.append(ADT.text(f == "kernel.orgExport.failedTooLarge" ? f : "kernel.orgExport.failedGeneric")) }
        return HStack {
            AdminRow(title: AdminFormat.date(x.createdAt), subtitle: parts.filter { !$0.isEmpty }.joined(separator: " · "), meta: AdminFormat.exportStatus(x.state))
                .accessibilityIdentifier(AdminIds.export(x.id))
            if x.canDownload {
                Button("kernel.orgExport.download") { Task { if let url = await model.download(x) { file = DashExportedFile(url: url) } } }
                    .buttonStyle(.borderless)
                    .disabled(!writable || model.downloading != nil)
                    .accessibilityIdentifier(AdminIds.exportDownload(x.id))
            }
        }
    }

    private func importRow(_ r: ImportRunRow) -> some View {
        HStack {
            AdminRow(
                title: r.sourceLabel,
                subtitle: ADT.format("kernel.imports.counts", String(r.created), String(r.skipped), String(r.failed)),
                meta: ADT.text(r.statusKey))
                .accessibilityIdentifier(AdminIds.importRun(r.id))
            if r.undoable && model.rights.undoImports {
                Button(model.undoing == r.id ? "kernel.imports.undoing" : "kernel.imports.undo") {
                    confirm = AdminConfirm(id: r.id, title: ADT.format("native.admin.undoTitle", r.sourceLabel),
                                           message: ADT.text("kernel.imports.undoConfirm"), action: ADT.text("kernel.imports.undoConfirmAction"))
                }
                .buttonStyle(.borderless)
                .disabled(!writable || model.undoing != nil)
                .accessibilityIdentifier(AdminIds.importUndo(r.id))
            }
        }
    }
}

// ---- new import -----------------------------------------------------------------------------

/// New import: a transform, the file (Files), a source label, a preview with counts, Start.
struct NewImportScreen: View {
    let app: AppModel
    let session: AdminSession
    @State private var model: NewImportModel?

    var body: some View {
        Group {
            if let model { NewImportForm(app: app, model: model) } else { ProgressView() }
        }
        .navigationTitle(Text("kernel.imports.new.title"))
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AdminIds.newImport)
        .task {
            if model == nil {
                let made = NewImportModel(session: session)
                model = made
                await made.start()
            }
        }
    }
}

private struct NewImportForm: View {
    let app: AppModel
    @Bindable var model: NewImportModel
    @State private var picking = false

    private var writable: Bool { !model.session.isOffline && !model.busy && model.progress == nil }

    var body: some View {
        Form {
            Section { Text("kernel.imports.new.help").font(.footnote).foregroundStyle(.secondary) }
            Section("kernel.imports.new.transform") {
                if let ts = model.transforms.value {
                    if ts.isEmpty { Text("kernel.imports.new.noTransforms").foregroundStyle(.secondary) }
                    ForEach(ts, id: \.id) { t in
                        Button { model.transformId = t.id } label: {
                            LabeledContent {
                                if model.transformId == t.id { Image(systemName: "checkmark").foregroundStyle(.tint) }
                            } label: {
                                Text(verbatim: t.name).foregroundStyle(.primary)
                            }
                        }
                        .disabled(!writable)
                        .accessibilityIdentifier(AdminIds.transform(t.id))
                        .accessibilityAddTraits(model.transformId == t.id ? .isSelected : [])
                    }
                } else {
                    AdminLoadState(load: model.transforms) { Task { await model.start() } }
                }
            }
            if model.needsFile {
                Section("kernel.imports.new.files") {
                    if let name = model.fileName { Text(verbatim: name) }
                    if let p = model.progress {
                        Text(verbatim: ADT.format("kernel.imports.new.uploading", model.fileName ?? "", String(Int(p * 100))))
                            .font(.footnote).foregroundStyle(.secondary)
                        ProgressView(value: p)
                    }
                    Button("native.admin.pickFile") { picking = true }
                        .disabled(!writable)
                        .accessibilityIdentifier(AdminIds.importPick)
                }
            }
            Section {
                TextField("kernel.imports.new.sourceLabel", text: $model.label).disabled(!writable).accessibilityIdentifier(AdminIds.importLabel)
                Toggle("kernel.imports.new.placeholders", isOn: $model.placeholders).disabled(!writable).accessibilityIdentifier(AdminIds.importPlaceholders)
            }
            if let problem = model.problem {
                Section { Text(verbatim: problem).foregroundStyle(.red) }
            }
            Section {
                Button(model.busy && model.preview == nil ? "kernel.imports.new.previewing" : "kernel.imports.new.preview") { Task { await model.makePreview() } }
                    .disabled(!model.canPreview || model.session.isOffline)
                    .accessibilityIdentifier(AdminIds.importPreview)
                if let p = model.preview {
                    ForEach(p.counts.keys.sorted(), id: \.self) { kind in
                        if let c = p.counts[kind] {
                            Text(verbatim: "\(kind): " + ADT.format("kernel.imports.counts", String(c.created), String(c.skipped), String(c.failed)))
                                .font(.footnote)
                        }
                    }
                    if model.tooManyRefused {
                        Text(verbatim: ADT.format("kernel.imports.new.tooManyRefused", String(Int(p.errorRate * 100)))).font(.footnote).foregroundStyle(.secondary)
                    }
                    Button(model.busy ? "kernel.imports.new.starting" : "kernel.imports.new.start") {
                        Task {
                            if await model.startImport() {
                                var path = app.path(for: .you)
                                if path.last == .adminNewImport { path.removeLast() }
                                app.setPath(path, for: .you)
                            }
                        }
                    }
                    .disabled(!writable || model.tooManyRefused)
                    .accessibilityIdentifier(AdminIds.importStart)
                }
            }
        }
        .fileImporter(isPresented: $picking, allowedContentTypes: [.item]) { result in
            guard case .success(let url) = result else { return }
            guard let picked = AdminPickedFile.copy(url) else { return model.session.notify(ADT.text("native.admin.uploadFailed")) }
            Task { await model.upload(picked) }
        }
    }
}

// ---- usage ----------------------------------------------------------------------------------

/// Settings > Usage: credits left on a managed workspace or the computed-spend note, activity
/// bars, transactions with Load more. S14: no plan, upgrade, top-up, billing or purchase
/// control or link; purchases are history, as text.
struct UsageScreen: View {
    let app: AppModel
    let session: AdminSession
    @State private var model: UsageModel?

    var body: some View {
        Group {
            if let model { UsageBody(app: app, model: model) } else { ProgressView() }
        }
        .navigationTitle(Text("kernel.usage.title"))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AdminIds.usage)
        .task {
            if model == nil {
                let made = UsageModel(session: session)
                model = made
                await made.start()
            }
        }
    }
}

private struct UsageBody: View {
    let app: AppModel
    let model: UsageModel
    @Environment(\.openURL) private var openURL

    var body: some View {
        List {
            Section { balance }
            Section("kernel.usage.activity") {
                Picker(selection: Binding(get: { model.range }, set: { r in Task { await model.setRange(r) } })) {
                    ForEach(UsageRange.allCases, id: \.self) { r in Text(verbatim: ADT.format("native.admin.lastDays", String(r.days))).tag(r) }
                } label: { EmptyView() }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier(AdminIds.ranges)
                if let u = model.activity.value {
                    let bars = UsageChart.shared.bars(usage: u)
                    if bars.isEmpty {
                        Text("kernel.usage.noUsageData").foregroundStyle(.secondary)
                    } else {
                        UsageBars(fractions: bars.map(\.fraction))
                            .accessibilityElement()
                            .accessibilityLabel(Text(verbatim: ADT.format("native.admin.chartDescription", String(bars.count))))
                    }
                } else {
                    AdminLoadState(load: model.activity) { Task { await model.start() } }
                }
            }
            Section("kernel.usage.transactions") {
                Picker(selection: Binding(get: { model.filters.type ?? "" }, set: { t in Task { await model.setType(t.isEmpty ? nil : t) } })) {
                    Text("kernel.usage.allTypes").tag("")
                    ForEach(TransactionKind.shared.FILTERS, id: \.first) { pair in
                        Text(verbatim: ADT.text((pair.second as String?) ?? "")).tag((pair.first as String?) ?? "")
                    }
                } label: { Text("kernel.usage.allTypes") }
                    .accessibilityIdentifier(AdminIds.types)
                if let pages = model.transactions.value {
                    if pages.rows.isEmpty { Text("kernel.usage.noTransactions").foregroundStyle(.secondary) }
                    ForEach(pages.rows, id: \.id) { t in
                        AdminRow(
                            title: [kindWord(t.type), t.model].compactMap { $0 }.joined(separator: " · "),
                            subtitle: [t.userName, AdminFormat.date(t.createdAt)].compactMap { $0 }.joined(separator: " · "),
                            meta: t.amount)
                            .accessibilityIdentifier(AdminIds.transaction(t.id))
                    }
                    if pages.hasMore {
                        SecondaryButton(title: "kernel.usage.loadMore", id: AdminIds.loadMore) { Task { await model.loadMore() } }
                            .disabled(model.loadingMore || model.session.isOffline)
                    }
                } else if model.transactions.problem != nil {
                    Text("kernel.usage.couldNotLoadTransactions")
                    Button("kernel.usage.retry") { Task { await model.start() } }
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
            Section {
                Button("kernel.usage.manageKeys") {
                    // The phone has no AI models screen: the router refuses the path, so open it in the browser.
                    if let origin = app.current?.origin, let url = URL(string: origin + "/settings/ai/models") { openURL(url) }
                }
                .accessibilityIdentifier(AdminIds.aiModels)
            }
        }
        .refreshable { await model.start() }
    }

    private func kindWord(_ type: String) -> String {
        if let key = SwiftAdmin.shared.transactionKindKey(type: type) { return ADT.text(key) }
        // `byok_usage` reads "BYOK" on the web (not a word to translate).
        return type == "byok_usage" ? "BYOK" : type
    }

    @ViewBuilder
    private var balance: some View {
        if let b = model.balance.value {
            if let card = SwiftAdmin.shared.credits(b: b, nowMs: adminNowMs()) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("kernel.usage.creditsLeft").font(.subheadline).foregroundStyle(.secondary)
                    Text(verbatim: ADT.format("kernel.usage.creditsAmount", card.total)).font(.title2.weight(.semibold))
                    Text(verbatim: ADT.format("kernel.usage.creditsBreakdown", card.included, card.purchased)).font(.subheadline)
                    ProgressView(value: min(max(card.usedPercent / 100, 0), 1))
                    Text(verbatim: ADT.format("kernel.usage.periodAvailable", card.used, card.available)).font(.footnote)
                    if let days = card.resetsInDays { Text(verbatim: ADT.format("kernel.usage.resetsInDays", String(days.intValue))).font(.footnote) }
                    // Calm UI: the level is a plain word, never an alarm colour or banner.
                    if let key = card.level.key { Text(verbatim: ADT.text(key)).font(.footnote) }
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier(AdminIds.credits)
            } else {
                Text("kernel.usage.computedUsageDisclaimer").font(.footnote).foregroundStyle(.secondary)
            }
        } else if model.balance.problem != nil {
            VStack(alignment: .leading, spacing: 6) {
                Text("kernel.usage.billingStateUnavailable").font(.headline)
                Text("kernel.usage.billingStateUnavailableHint").font(.footnote).foregroundStyle(.secondary)
                Button("kernel.usage.retry") { Task { await model.start() } }.buttonStyle(.borderless)
            }
        } else {
            ProgressView().frame(maxWidth: .infinity)
        }
    }
}

/// The activity bars (D23: drawn with shapes, no chart library).
private struct UsageBars: View {
    let fractions: [Double]

    var body: some View {
        GeometryReader { geo in
            let slot = geo.size.width / CGFloat(max(fractions.count, 1))
            HStack(alignment: .bottom, spacing: 0) {
                ForEach(Array(fractions.enumerated()), id: \.offset) { _, f in
                    RoundedRectangle(cornerRadius: 2)
                        .fill(.tint)
                        .frame(width: max(slot * 0.7, 1), height: max(geo.size.height * f, 1))
                        .frame(width: slot, alignment: .bottom)
                }
            }
            .frame(maxHeight: .infinity, alignment: .bottom)
        }
        .frame(height: 120)
        .padding(.vertical, 8)
    }
}

// ---- system ---------------------------------------------------------------------------------

/// Settings > System (self-hosted): running and latest version, channel, update availability,
/// release notes, update checks, health. No server update action from the phone.
struct SystemScreen: View {
    let session: AdminSession
    @State private var model: SystemModel?
    @Environment(\.openURL) private var openURL

    var body: some View {
        Group {
            if let model { content(model) } else { ProgressView() }
        }
        .navigationTitle(Text("kernel.settingsUi.system"))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AdminIds.system)
        .task {
            if model == nil {
                let made = SystemModel(session: session)
                model = made
                await made.start()
            }
        }
    }

    private func content(_ model: SystemModel) -> some View {
        List {
            Section {
                if let v = model.version.value {
                    LabeledContent { Text(verbatim: v.running) } label: { Text("kernel.settingsUi.running") }
                    LabeledContent { Text(v.channel == "nightly" ? "kernel.settingsUi.channelNightly" : "kernel.settingsUi.channelRelease") } label: {
                        Text("kernel.settingsUi.channel")
                    }
                    if let latest = v.latest {
                        LabeledContent {
                            Text(verbatim: latest + (v.stale?.boolValue == true ? " " + ADT.text("kernel.settingsUi.stale") : ""))
                        } label: { Text("kernel.settingsUi.latest") }
                    }
                    if v.updateAvailable {
                        LabeledContent {
                            Text(verbatim: v.latest ?? "")
                        } label: {
                            Text(v.securityUpdate ? "kernel.settingsUi.securityUpdateAvailable" : "kernel.settingsUi.updateAvailable")
                        }
                    }
                    if let link = v.latestUrl, let url = URL(string: link) {
                        Button("kernel.settingsUi.releaseNotes") { openURL(url) }.accessibilityIdentifier(AdminIds.releaseNotes)
                    }
                } else {
                    AdminLoadState(load: model.version) { Task { await model.start() } }
                }
            }
            if let on = model.updateChecks {
                Section {
                    Toggle("kernel.settingsUi.updateChecks", isOn: Binding(get: { on }, set: { v in Task { await model.setUpdateChecks(v) } }))
                        .disabled(model.session.isOffline || model.saving)
                        .accessibilityIdentifier(AdminIds.updateChecks)
                } footer: {
                    Text("kernel.settingsUi.periodicallyCheckGithubForNewerLiaison")
                }
            }
            if let h = model.health.value {
                Section("kernel.settingsUi.dependencies") {
                    dependency("db", h.dependencies.db.wire)
                    dependency("redis", h.dependencies.redis.wire)
                    dependency("meilisearch", h.dependencies.meilisearch.wire)
                    dependency("objectStorage", h.dependencies.objectStorage.wire)
                    Text(verbatim: ADT.text("kernel.settingsUi.migrationHead") + " " + h.migrationHead).font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
        .refreshable { await model.start() }
    }

    private func dependency(_ name: String, _ state: String) -> some View {
        LabeledContent { Text(verbatim: state) } label: { Text(verbatim: name) }
    }
}

// ---- documents ------------------------------------------------------------------------------

struct TemplatesScreen: View {
    let app: AppModel
    let session: AdminSession
    @State private var model: TemplatesModel?

    var body: some View {
        Group {
            if let model {
                if let ts = model.templates.value {
                    List {
                        Section { Text("kernel.documentsUi.intro").font(.footnote).foregroundStyle(.secondary) }
                        if ts.isEmpty { Text("kernel.documentsUi.empty").foregroundStyle(.secondary) }
                        ForEach(ts, id: \.id) { t in
                            Button { app.push(.admin(section: "documents", itemId: t.id), on: .you) } label: {
                                AdminRow(
                                    title: t.name,
                                    subtitle: [AdminFormat.kind(t.kind), t.recordType ?? ADT.text("kernel.documentsUi.noRecordType")].joined(separator: " · "),
                                    meta: AdminFormat.onOff(t.enabled))
                            }
                            .accessibilityIdentifier(AdminIds.template(t.id))
                        }
                    }
                    .refreshable { await model.start() }
                } else {
                    AdminLoadState(load: model.templates, notFound: "kernel.documentsUi.loadFailed") { Task { await model.start() } }
                }
            } else {
                ProgressView()
            }
        }
        .navigationTitle(Text("kernel.nav.section.documents"))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AdminIds.templates)
        .task {
            if model == nil { model = TemplatesModel(session: session) }
            await model?.start()
        }
    }
}

/// A template: kind, record type, status; Preview (Quick Look), Archive, Edit on desktop or web
/// (D22: no template body editor on the phone), and its rules.
struct TemplateScreen: View {
    let app: AppModel
    let session: AdminSession
    let templateId: String
    @State private var model: TemplateModel?

    var body: some View {
        Group {
            if let model { TemplateBody(app: app, model: model) } else { ProgressView() }
        }
        .navigationTitle(Text(verbatim: model?.template.value?.name ?? ADT.text("kernel.nav.section.documents")))
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AdminIds.templatePage)
        .task {
            if model == nil {
                let made = TemplateModel(session: session, templateId: templateId)
                model = made
                await made.start()
            }
        }
    }
}

private struct TemplateBody: View {
    let app: AppModel
    @Bindable var model: TemplateModel
    @State private var confirm: AdminConfirm?
    @State private var preview: URL?
    @Environment(\.openURL) private var openURL

    private var writable: Bool { !model.session.isOffline }

    var body: some View {
        if let t = model.template.value {
            content(t)
        } else {
            AdminLoadState(load: model.template, notFound: "kernel.documentsUi.loadFailed") { Task { await model.start() } }
        }
    }

    private func content(_ t: GetDocumentTemplateData) -> some View {
        List {
            Section {
                LabeledContent { Text(verbatim: AdminFormat.kind(t.kind)) } label: { Text("kernel.documentsUi.kind") }
                LabeledContent { Text(verbatim: t.recordType ?? ADT.text("kernel.documentsUi.noRecordType")) } label: { Text("kernel.documentsUi.recordType") }
                LabeledContent { Text(verbatim: AdminFormat.onOff(t.enabled)) } label: { Text("kernel.documentsUi.status") }
            } footer: {
                Text("kernel.documentsUi.previewSampleNote")
            }
            Section {
                Button("kernel.documentsUi.previewRun") {
                    Task { if let url = await model.preview() { preview = url } }
                }
                .disabled(!writable || model.previewing)
                .accessibilityIdentifier(AdminIds.preview)
                Button("kernel.documentsUi.archive", role: .destructive) {
                    confirm = AdminConfirm(id: "archive", title: ADT.format("native.admin.archiveTitle", t.name),
                                           message: ADT.text("kernel.documentsUi.archiveConfirm"), action: ADT.text("kernel.documentsUi.archive"))
                }
                .disabled(!writable)
                .accessibilityIdentifier(AdminIds.archive)
                Button {
                    if let origin = app.current?.origin, let url = URL(string: origin + "/settings/admin/documents/" + t.id) { openURL(url) }
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("native.admin.editOnWeb")
                        Text("native.admin.editOnWebHint").font(.footnote).foregroundStyle(.secondary)
                    }
                }
                .accessibilityIdentifier(AdminIds.editOnWeb)
            }
            Section {
                if t.recordType == nil {
                    Text("kernel.documentsUi.rulesNeedRecordType").foregroundStyle(.secondary)
                } else if let rules = model.rules.value {
                    if rules.isEmpty { Text("kernel.documentsUi.noRules").foregroundStyle(.secondary) }
                    ForEach(rules, id: \.id) { r in ruleRow(r) }
                    if let e = Binding($model.editing) {
                        RuleForm(editing: e, enabled: writable && !model.saving, save: { Task { await model.saveRule() } }, cancel: { model.editing = nil })
                    } else {
                        // Not keyed on the server: one create at a time, none while the list is re-read.
                        Button("kernel.documentsUi.addRule") { model.edit(nil) }
                            .disabled(!writable || model.rereading)
                            .accessibilityIdentifier(AdminIds.addRule)
                    }
                } else {
                    AdminLoadState(load: model.rules) { Task { await model.start() } }
                }
            } header: {
                Text("kernel.documentsUi.tabRules")
            } footer: {
                if t.recordType != nil { Text("kernel.documentsUi.rulesIntro") }
            }
        }
        .refreshable { await model.start() }
        .quickLookPreview($preview)
        .adminConfirm($confirm) { c in
            Task {
                if c.id == "archive" {
                    if await model.archive() {
                        var path = app.path(for: .you)
                        if !path.isEmpty { path.removeLast() }
                        app.setPath(path, for: .you)
                    }
                } else if let rule = model.rules.value?.first(where: { $0.id == c.id }) {
                    await model.deleteRule(rule)
                }
            }
        }
    }

    private func ruleRow(_ r: ListDocumentTemplateRulesDataItem) -> some View {
        let words = SwiftAdmin.shared.ruleWords(rule: r).map { ADT.format($0.key, $0.values) }.joined(separator: " · ")
        return VStack(alignment: .leading, spacing: 6) {
            Toggle(isOn: Binding(get: { r.enabled }, set: { v in Task { await model.setRuleEnabled(r, v) } })) {
                AdminRow(title: r.name, subtitle: words)
            }
            .disabled(!writable)
            .accessibilityIdentifier(AdminIds.ruleEnabled(r.id))
            HStack(spacing: 16) {
                Button("kernel.documentsUi.edit") { model.edit(r) }
                    .disabled(!writable || model.editing != nil)
                    .accessibilityIdentifier(AdminIds.ruleEdit(r.id))
                Button("kernel.documentsUi.delete", role: .destructive) {
                    confirm = AdminConfirm(id: r.id, title: ADT.format("native.admin.deleteRuleTitle", r.name), action: ADT.text("kernel.documentsUi.delete"))
                }
                .disabled(!writable)
                .accessibilityIdentifier(AdminIds.ruleDelete(r.id))
            }
            .buttonStyle(.borderless)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AdminIds.rule(r.id))
    }
}

/// A rule's form: name, SKUs, countries, carriers, note.
private struct RuleForm: View {
    @Binding var editing: TemplateModel.Editing
    let enabled: Bool
    let save: () -> Void
    let cancel: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField("kernel.documentsUi.ruleName", text: $editing.name).accessibilityIdentifier(AdminIds.ruleField("name"))
            TextField("kernel.documentsUi.ruleSku", text: $editing.sku).accessibilityIdentifier(AdminIds.ruleField("sku"))
            Text("kernel.documentsUi.ruleValuesHint").font(.caption).foregroundStyle(.secondary)
            TextField("kernel.documentsUi.ruleCountries", text: $editing.countries)
                .textInputAutocapitalization(.characters)
                .accessibilityIdentifier(AdminIds.ruleField("countries"))
            Text("kernel.documentsUi.ruleCountriesHint").font(.caption).foregroundStyle(.secondary)
            TextField("kernel.documentsUi.ruleCarriers", text: $editing.carriers).accessibilityIdentifier(AdminIds.ruleField("carriers"))
            TextField("kernel.documentsUi.ruleNote", text: $editing.note).accessibilityIdentifier(AdminIds.ruleField("note"))
            HStack(spacing: 16) {
                Button("kernel.documentsUi.cancel", action: cancel).accessibilityIdentifier(AdminIds.ruleCancel)
                Button("kernel.documentsUi.save", action: save).disabled(!enabled).accessibilityIdentifier(AdminIds.ruleSave)
            }
            .buttonStyle(.borderless)
        }
        .textFieldStyle(.roundedBorder)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AdminIds.ruleForm)
    }
}
