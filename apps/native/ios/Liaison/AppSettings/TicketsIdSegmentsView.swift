// SPDX-License-Identifier: FSL-1.1-ALv2
import Observation
import SwiftUI
@preconcurrency import LiaisonCore

/// Tickets > ID segments (custom block `TicketsIdSegments`): the field whose value prefixes
/// ticket ids, and one code per value (`ticket-B2B-123`). Read and saved through the
/// `idSegment.get` / `idSegment.set` tools; the set re-indexes every ticket's id and may
/// wait for an approval.
@MainActor
@Observable
final class TicketsIdSegmentsModel {
    static let fields = ["none", "audience", "team", "category", "inbox"]
    struct Value: Equatable, Identifiable { let key: String; let label: String; var id: String { key } }

    let service: AppSettingsService
    private(set) var loaded = false
    private(set) var loadFailure: SettingsFailure?
    /// The setting being edited (core `IdSegmentDraft`: codes cleared on a field change, the checks, the params).
    private(set) var draft = IdSegmentDraft(by: .none, codes: [:])
    private(set) var values: [Value] = []
    private(set) var state: SettingsFieldState?
    /// Read live from the page's connectivity (setting it pins a value, for tests).
    var isOffline: Bool {
        get { offline() }
        set { offline = { newValue } }
    }
    private var offline: @MainActor () -> Bool

    init(service: AppSettingsService, isOffline: @escaping @MainActor () -> Bool) {
        self.service = service
        offline = isOffline
    }

    var by: String { draft.by.wire }
    var codes: [String: String] { draft.codes }

    func load() async {
        do throws(SettingsFailure) {
            if case .done(let data) = try await service.run(app: "tickets", tool: "idSegment.get", params: [:], write: false) {
                draft = SwiftAppSettings.shared.idSegment(dataText: data.compactText)
            }
            loadFailure = nil
            loaded = true
            await loadValues()
        } catch {
            loadFailure = error
            loaded = true
        }
    }

    private func loadValues() async {
        let field = draft.by
        var out: [IdSegmentValue] = []
        switch field {
        case .audience: out = IdSegmentDraft.companion.AUDIENCE_VALUES
        case .team:
            if case .done(let d)? = try? await service.run(app: "tickets", tool: "teams.list", params: [:], write: false) {
                out = SwiftAppSettings.shared.teamValues(dataText: d.compactText)
            }
        case .category, .inbox:
            let tool = field == .category ? "categories.list" : "inboxes.list"
            if case .done(let d)? = try? await service.run(app: "tickets", tool: tool, params: [:], write: false) {
                out = SwiftAppSettings.shared.namedValues(dataText: d.compactText)
            }
        default: out = []
        }
        if draft.by == field { values = out.map { Value(key: $0.key, label: $0.label) } }
    }

    func choose(_ field: String) async {
        let next = IdSegmentBy.companion.of(wire: field)
        guard next != draft.by else { return }
        draft = draft.withBy(next: next)
        values = []
        state = nil
        await loadValues()
    }

    func setCode(_ key: String, _ raw: String) {
        draft = draft.withCode(key: key, raw: raw)
        state = nil
    }

    var preview: String { draft.preview(values: values.map { IdSegmentValue(key: $0.key, label: $0.label) }) }

    var isValid: Bool { draft.problem == nil }

    func save() async {
        guard state != .saving else { return }
        guard !isOffline else { state = .failed(String(localized: "native.appSettings.notSavedOffline")); return }
        if let problem = draft.problem {
            state = .failed(problem == .duplicateCode ? String(localized: "native.appSettings.idSegmentDuplicate") : String(localized: "tickets.idSegment.invalid"))
            return
        }
        guard let params = JSONValue.parse(SwiftAppSettings.shared.idSegmentParams(draft: draft))?.object else { return }
        state = .saving
        do throws(SettingsFailure) {
            let out = try await service.run(app: "tickets", tool: "idSegment.set", params: params, write: true)
            state = out == .pending ? .pending : .saved
        } catch {
            state = .failed(error.text)
        }
    }
}

struct TicketsIdSegmentsView: View {
    @State var model: TicketsIdSegmentsModel
    let id = "tickets-id-segment"

    var body: some View {
        Group {
            // The block's tasks and presentations hang on one row that is always there: on a
            // Group inside a List they would be copied onto every row.
            BlockAnchor()
                .task { if !model.loaded { await model.load() } }
            if let failure = model.loadFailure {
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: failure.text).font(.footnote).foregroundStyle(.secondary)
                    Button("kernel.settingsPage.retry") { Task { await model.load() } }.accessibilityIdentifier("\(id)-retry")
                }
            } else if !model.loaded {
                ProgressView()
            } else {
                Text("tickets.idSegment.hint").font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Picker(selection: Binding(get: { model.by }, set: { f in Task { await model.choose(f) } })) {
                    ForEach(TicketsIdSegmentsModel.fields, id: \.self) { Text(verbatim: SettingsText.of("tickets.idSegment.field.\($0)", $0)).tag($0) }
                } label: { Text("tickets.idSegment.by") }
                .pickerStyle(.menu)
                .accessibilityIdentifier("\(id)-by")
                if model.by != "none" {
                    if model.values.isEmpty {
                        Text("tickets.idSegment.noValues").foregroundStyle(.secondary).accessibilityIdentifier("\(id)-empty")
                    }
                    ForEach(model.values) { v in
                        LabeledContent {
                            TextField(text: Binding(get: { model.codes[v.key] ?? "" }, set: { model.setCode(v.key, String($0.prefix(8))) })) {
                                Text("tickets.idSegment.codePlaceholder")
                            }
                            .textInputAutocapitalization(.characters)
                            .autocorrectionDisabled()
                            .font(.body.monospaced())
                            .multilineTextAlignment(.trailing)
                            .accessibilityIdentifier("\(id)-code-\(v.key)")
                        } label: {
                            Text(verbatim: v.label)
                        }
                    }
                }
                LabeledContent("tickets.idSegment.preview") {
                    Text(verbatim: model.preview).font(.body.monospaced())
                }
                .accessibilityIdentifier("\(id)-preview")
                Button {
                    Task { await model.save() }
                } label: {
                    Text(model.state == .saving ? "kernel.settingsPage.saving" : "kernel.settingsPage.save")
                }
                .disabled(model.state == .saving || model.isOffline)
                .accessibilityIdentifier("\(id)-save")
                FieldStateLine(state: model.state == .saving ? nil : model.state, id: id) { Task { await model.save() } }
            }
        }
    }
}
