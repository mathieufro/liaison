// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// Approvals (tab:kernel:approvals): what waits on this user, in the server's order — the
/// approvals they may decide and the access requests they may grant. Urgency changes the order
/// and the muted expiry line only. Requests decided elsewhere leave the list live.
struct ApprovalsScreen: View {
    let desk: AgentDesk
    var workspaceName: String?

    var body: some View {
        List {
            Section {
                header
            }
            .listRowBackground(Color.clear)
            ForEach(desk.visibleScopeRequests) { request in
                ScopeRequestRow(request: request, desk: desk)
                    .listRowSeparator(.hidden)
                    .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
            }
            ForEach(desk.visibleApprovals) { item in
                ApprovalCardView(item: item, desk: desk)
                    .listRowSeparator(.hidden)
                    .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
                    .listRowBackground(Color.clear)
            }
        }
        .listStyle(.plain)
        .overlay { placeholder }
        .refreshable { await desk.refresh() }
        .task { if !desk.loaded { await desk.refresh() } }
        .navigationTitle("kernel.approvalsTitle")
        .accessibilityIdentifier("approvals-list")
    }

    /// "25 minutes", "3 hours": the largest unit of the time left (the copy says "in").
    static func timeLeft(until date: Date, now: Date = Date()) -> String {
        let seconds = max(60, date.timeIntervalSince(now))
        return Duration.seconds(seconds).formatted(.units(allowed: [.days, .hours, .minutes], width: .wide, maximumUnitCount: 1))
    }

    @ViewBuilder private var header: some View {
        if desk.loadedOnce || desk.waitingCount > 0 { headerContent }
    }

    private var headerContent: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: L10n.t("kernel.approvalsPending", "\(desk.waitingCount)"))
                .font(.headline)
                .accessibilityIdentifier("approvals-count")
            if let soonest = desk.soonestExpiry {
                Text(verbatim: L10n.t("kernel.approvalsNextExpiry", Self.timeLeft(until: soonest)))
                    .font(.subheadline).foregroundStyle(.secondary)
            } else {
                Text("kernel.approvalsNoExpiry").font(.subheadline).foregroundStyle(.secondary)
            }
            if let workspaceName {
                Text(verbatim: workspaceName).font(.footnote).foregroundStyle(.tertiary)
            }
            if desk.failure != nil {
                // A stale list after a failed refresh says so, calmly.
                Text("native.shell.loadFailed").font(.footnote).foregroundStyle(.secondary)
                    .accessibilityIdentifier("approvals-stale")
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("approvals-header")
    }

    @ViewBuilder private var placeholder: some View {
        if desk.waitingCount == 0 {
            if !desk.loaded {
                ProgressView().accessibilityIdentifier("approvals-loading")
            } else if desk.failure != nil {
                // Offline or refused: never "Nothing waiting on you", which would be a false empty.
                ErrorState(title: "native.shell.loadFailed", id: "approvals-error") { Task { await desk.refresh() } }
            } else {
                EmptyState(title: "kernel.approvalsEmpty", systemImage: "checkmark.seal", id: "approvals-empty")
            }
        }
    }
}

/// Home's decision queue: the first requests waiting on the user, decided in place, and a row
/// to the whole list.
struct HomeDecisionQueue: View {
    let desk: AgentDesk
    let openAll: () -> Void

    var body: some View {
        if desk.failure != nil && desk.visibleApprovals.isEmpty {
            // The approvals could not be read: say so with Retry, never an empty queue.
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    Text("native.agent.approvalsLoadFailed")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    SecondaryButton(title: "native.kit.retry", id: "home-decisions-retry") {
                        Task { await desk.refresh() }
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("home-decisions-failed")
            } header: {
                Text("kernel.approvalsTitle")
            }
        }
        if desk.waitingCount > 0 {
            Section {
                ForEach(desk.visibleScopeRequests.prefix(2)) { request in
                    // A card of its own, never inside the row's rounded background.
                    ScopeRequestRow(request: request, desk: desk)
                        .listRowInsets(EdgeInsets(top: 6, leading: 0, bottom: 6, trailing: 0))
                        .listRowBackground(Color.clear)
                }
                ForEach(desk.visibleApprovals.prefix(3)) { item in
                    ApprovalCardView(item: item, desk: desk)
                        .listRowInsets(EdgeInsets(top: 6, leading: 0, bottom: 6, trailing: 0))
                        .listRowBackground(Color.clear)
                }
            } header: {
                // The count is the header's trailing link, never a row of its own: a rounded row
                // stacked on the first card drew two corners one over the other.
                HStack(alignment: .firstTextBaseline) {
                    Text("kernel.approvalsTitle").accessibilityIdentifier("home-decisions")
                    Spacer(minLength: 8)
                    Button(action: openAll) {
                        HStack(spacing: 2) {
                            Text(verbatim: L10n.t("kernel.approvalsPending", "\(desk.waitingCount)"))
                            Image(systemName: "chevron.forward").imageScale(.small)
                        }
                        .font(.subheadline)
                        .foregroundStyle(LiaisonColor.accent)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .textCase(nil)
                    .accessibilityIdentifier("home-decisions-all")
                }
            }
        }
    }
}

/// Edit a request's payload (full-height sheet): its editable fields, Save and Cancel. Save
/// posts only the fields the person changed, each in its own type, over the version the sheet
/// opened (the server refuses it when the request changed meanwhile: nothing is overwritten,
/// and Reload shows the current version). The card then shows and binds to the new version.
struct EditPayloadScreen: View {
    let item: ApprovalItem
    let desk: AgentDesk

    @State private var values: [String: String] = [:]
    @State private var saving = false
    @State private var failure: DecideFailure?
    @State private var invalid = false
    @State private var changedMeanwhile = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Form {
            Section {
                Text(verbatim: item.title).font(.headline).fixedSize(horizontal: false, vertical: true)
            }
            ForEach(item.editableFields) { field in
                Section {
                    editor(field)
                } header: {
                    Text(verbatim: field.label)
                }
            }
            if changedMeanwhile {
                Section {
                    Text("native.agent.editChanged").fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("edit-payload-changed")
                    Button("native.agent.editReload") { Task { await reload() } }
                        .accessibilityIdentifier("edit-payload-reload")
                }
            } else if invalid {
                Section {
                    Text("native.agent.editInvalid").foregroundStyle(.secondary)
                        .accessibilityIdentifier("edit-payload-invalid")
                }
            } else if let failure {
                Section {
                    Text(LocalizedStringKey(failure.key)).foregroundStyle(.secondary)
                        .accessibilityIdentifier("edit-payload-failure")
                }
            }
        }
        .navigationTitle("kernel.approvalEdit")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button("kernel.common.cancel") { dismiss() }.accessibilityIdentifier("edit-payload-cancel")
            }
            ToolbarItem(placement: .confirmationAction) {
                Button("secret-request.save") { Task { await save() } }
                    .disabled(saving || changedMeanwhile)
                    .accessibilityIdentifier("edit-payload-save")
            }
        }
        .onAppear { fill(force: false) }
        // Reloaded at a new version: the fields show it.
        .onChange(of: item.payloadHash) { _, _ in fill(force: true) }
        .accessibilityIdentifier("edit-payload")
    }

    private func fill(force: Bool) {
        for field in item.editableFields where force || values[field.field] == nil {
            values[field.field] = Self.initialText(item, field.field)
        }
    }

    /// A field's text in the editor (a yes/no reads "true"/"false", an object its JSON).
    static func initialText(_ item: ApprovalItem, _ field: String) -> String {
        switch item.value(field) {
        case .bool(let b)?: b ? "true" : "false"
        case .object?: item.value(field)?.pretty ?? ""
        case let value?: value.display
        case nil: ""
        }
    }

    @ViewBuilder private func editor(_ field: ApprovalEditableField) -> some View {
        let binding = Binding(get: { values[field.field] ?? "" }, set: { values[field.field] = $0 })
        switch field.widget {
        case "textarea", "markdown", "html":
            TextEditor(text: binding)
                .frame(minHeight: 160)
                .accessibilityLabel(Text(verbatim: field.label))
                .accessibilityIdentifier("edit-payload-field-\(field.field)")
        default:
            TextField(text: binding, axis: .vertical) { Text(verbatim: field.label) }
                .keyboardType(field.widget == "number" ? .decimalPad : field.widget.contains("email") ? .emailAddress : .default)
                .textInputAutocapitalization(field.widget.contains("email") ? .never : .sentences)
                .accessibilityIdentifier("edit-payload-field-\(field.field)")
        }
    }

    private func save() async {
        invalid = false
        failure = nil
        let fields: [String: JSONValue]
        do {
            fields = try Self.changedFields(item, values: values)
        } catch {
            invalid = true
            return
        }
        guard !fields.isEmpty else {
            dismiss()
            return
        }
        saving = true
        defer { saving = false }
        do {
            try await desk.save(item, fields: fields)
            dismiss()
        } catch {
            switch error {
            case .rejected(409, "payload_changed"): changedMeanwhile = true
            case .rejected(_, EditField.invalidCode?): invalid = true
            case .offline: failure = DecideFailure(status: 0, code: nil)
            case .rejected(let status, let code): failure = DecideFailure(status: status, code: code)
            default: failure = DecideFailure(status: 500, code: nil)
            }
        }
    }

    /// "Reload": the current version of the request, in the sheet.
    private func reload() async {
        await desk.load(approvalId: item.id)
        if let fresh = desk.item(item.id) { desk.editing = fresh }
        changedMeanwhile = false
    }

    struct InvalidField: Error, Equatable { let field: String }

    /// The fields the person changed, each in the type the request holds: a number stays a
    /// number, a list a list, a yes/no a boolean, an object an object. A field whose text
    /// cannot be read as its type fails the save (never sent as something else).
    static func changedFields(_ item: ApprovalItem, values: [String: String]) throws(InvalidField) -> [String: JSONValue] {
        var fields: [String: JSONValue] = [:]
        for field in item.editableFields {
            let original = item.value(field.field)
            let text = values[field.field] ?? initialText(item, field.field)
            guard text != initialText(item, field.field) else { continue }
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            switch (field.widget, original) {
            case ("number", _), (_, .number?):
                guard let number = Double(trimmed.replacingOccurrences(of: ",", with: ".")) else { throw InvalidField(field: field.field) }
                fields[field.field] = .number(number)
            case ("email-list", _), ("list", _), (_, .array?):
                fields[field.field] = .array(text.split(separator: ",").map { .string($0.trimmingCharacters(in: .whitespaces)) }
                    .filter { $0 != .string("") })
            case (_, .bool?):
                switch trimmed.lowercased() {
                case "true": fields[field.field] = .bool(true)
                case "false": fields[field.field] = .bool(false)
                default: throw InvalidField(field: field.field)
                }
            case (_, .object?):
                guard case .object? = JSONValue.parse(trimmed), let parsed = JSONValue.parse(trimmed) else {
                    throw InvalidField(field: field.field)
                }
                fields[field.field] = parsed
            default:
                fields[field.field] = .string(text)
            }
        }
        return fields
    }
}

/// One approval opened from a notification or a link: its card, back returns to its list.
struct ApprovalDetailScreen: View {
    let approvalId: String
    let desk: AgentDesk
    @State private var viewerScopes: [String] = []

    var body: some View {
        let item = desk.item(approvalId)
        let toolName = item?.toolName
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                InlineApprovalCard(approvalId: approvalId, desk: desk)
                // The panels apps contribute for this tool (D30: each opens in a pushed screen),
                // given the request as the web gives it.
                if let toolName, let item {
                    AddOnSlotCards(
                        slot: "approval:detail:panel", entityId: approvalId, forTool: toolName,
                        panelProps: ApprovalPanelPropsJSON.of(item, canDecide: desk.isDecidable(approvalId), viewerScopes: viewerScopes))
                }
            }
            .padding(16)
        }
        .task { viewerScopes = await desk.client.viewerScopes() }
        .addOnSlot("approval:detail:panel", forTool: toolName)
        .navigationTitle("kernel.approvalsUi.approvalRequest")
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityIdentifier("approval-detail")
    }
}

/// The props an approval card gives its tool's panels (`approval:detail:panel`), as the web's
/// ApprovalDetailPanels.tsx does: the request and whether this viewer may decide it.
enum ApprovalPanelPropsJSON {
    static func of(_ item: ApprovalItem, canDecide: Bool, viewerScopes: [String]) -> String? {
        var payload: [String: Any] = [:]
        for field in item.payload { payload[field.key] = field.value.any }
        let props: [String: Any] = [
            "approvalId": item.id, "toolName": item.toolName, "status": item.status, "payload": payload,
            "payloadHash": item.payloadHash, "threadId": item.threadId, "canDecide": canDecide, "viewerScopes": viewerScopes,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: props, options: [.sortedKeys]) else { return nil }
        return String(data: data, encoding: .utf8)
    }
}
