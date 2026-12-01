// SPDX-License-Identifier: FSL-1.1-ALv2
import Observation
import SwiftUI
@preconcurrency import LiaisonCore

/// One tickets inbox (core `InboxSettings`: `inboxes.list` read in camel or snake case, its
/// health, and the `inboxes.update` params of the Configure form).
struct TicketInboxSettings: Equatable, Identifiable {
    let core: InboxSettings
    var id: String { core.id }
    var name: String { core.name }
    var isApi: Bool { core.isApi }
    var needsReconnect: Bool { core.health?.needsReconnect == true }
}

/// Tickets > Inboxes (custom block `TicketsInboxRouting`): every inbox with its kind and
/// health, Re-authorize / Reconnect (system browser), Configure as a pushed screen, Disconnect
/// behind a confirm, Create API inbox, an API inbox's ingest URL with Copy, and Generate API
/// key revealed once. Updates may wait for approval.
@MainActor
@Observable
final class TicketsInboxRoutingModel {
    static let defaultNudgeDays = Int(InboxSettings.companion.DEFAULT_NUDGE_DAYS)
    static let defaultCloseDays = Int(InboxSettings.companion.DEFAULT_CLOSE_DAYS)

    let service: AppSettingsService
    private(set) var inboxes: [TicketInboxSettings] = []
    private(set) var loaded = false
    private(set) var loadFailure: SettingsFailure?
    private(set) var revealed: String?
    /// Read live from the page's connectivity (setting it pins a value, for tests).
    var isOffline: Bool {
        get { offline() }
        set { offline = { newValue } }
    }
    private var offline: @MainActor () -> Bool
    /// A toast for the page (the section screen shows it).
    var toast: ToastMessage? { didSet { if let toast { onToast?(toast) } } }
    var onToast: ((ToastMessage) -> Void)?

    init(service: AppSettingsService, isOffline: @escaping @MainActor () -> Bool) {
        self.service = service
        offline = isOffline
    }

    var mailboxInboxes: [TicketInboxSettings] { inboxes.filter { !$0.isApi } }

    func load() async {
        do throws(SettingsFailure) {
            if case .done(let data) = try await service.run(app: "tickets", tool: "inboxes.list", params: [:], write: false) {
                inboxes = SwiftAppSettings.shared.inboxes(dataText: data.compactText).map(TicketInboxSettings.init(core:))
            }
            loadFailure = nil
        } catch {
            loadFailure = error
        }
        loaded = true
    }

    func ingestURL(_ inbox: TicketInboxSettings) -> String? {
        guard let origin = service.serverOrigin, let org = service.orgId else { return nil }
        return InboxSettings.companion.ingestUrl(serverOrigin: origin, orgId: org, inboxId: inbox.id)
    }

    /// A write with its kept Idempotency-Key; the error a person reads on failure.
    private func write(_ tool: String, _ params: [String: JSONValue], action: String) async -> Result<SettingsToolOutcome, SettingsFailure> {
        guard !isOffline else { return .failure(.offline) }
        do throws(SettingsFailure) {
            let out = try await service.run(app: "tickets", tool: tool, params: params, write: true)
            return .success(out)
        } catch {
            return .failure(error)
        }
    }

    /// Configure's Save: `inboxes.update` with the whole form.
    func update(_ edited: InboxSettings) async -> SettingsFieldState {
        guard let all = JSONValue.parse(SwiftAppSettings.shared.inboxUpdateParams(inbox: edited))?.object else { return .failed("") }
        switch await write("inboxes.update", all, action: "update:\(edited.id)") {
        case .success(.pending): return .pending
        case .success: await load(); return .saved
        case .failure(let f):
            if f.status == 403 { return .failed(String(localized: "tickets.inboxSaveForbidden")) }
            return .failed(String(format: String(localized: "tickets.inboxSaveFailed"), f.text))
        }
    }

    func disconnect(_ inbox: TicketInboxSettings) async {
        switch await write("inboxes.disconnect", ["id": .string(inbox.id)], action: "disconnect:\(inbox.id)") {
        case .success(.pending): toast = ToastMessage(text: String(localized: "kernel.settingsPage.waitingApproval"), systemImage: "hourglass")
        case .success: inboxes.removeAll { $0.id == inbox.id }; await load()
        case .failure(let f): toast = ToastMessage(text: f.text, systemImage: "exclamationmark.circle")
        }
    }

    /// Create API inbox; nil when created, else what to show under the form.
    func createApiInbox(name: String, replyVia: String?, replyFrom: String, team: String, sensitivity: String) async -> String? {
        guard !name.trimmingCharacters(in: .whitespaces).isEmpty else { return String(localized: "tickets.nameIsRequired") }
        let made = SwiftAppSettings.shared.apiInboxParams(
            name: name, replyViaInboxId: replyVia, replyFromEmail: replyFrom, defaultTeam: team, restricted: sensitivity == "restricted")
        guard var params = JSONValue.parse(made)?.object else { return nil }
        // The form offers every sensitivity the web does (internal = none, restricted, confidential).
        params["defaultSensitivity"] = sensitivity.isEmpty ? .null : .string(sensitivity)
        switch await write("inboxes.create", params, action: "create-api") {
        case .success(.pending): toast = ToastMessage(text: String(localized: "kernel.settingsPage.waitingApproval"), systemImage: "hourglass"); return nil
        case .success: await load(); return nil
        case .failure(let f): return f.text
        }
    }

    /// Generate API key: the key is shown once, never kept.
    func generateKey(_ inbox: TicketInboxSettings) async {
        let label = String(format: String(localized: "native.appSettings.inboxApiKeyLabel"), inbox.name)
        let params: [String: JSONValue] = ["label": .string(label), "inboxId": .string(inbox.id)]
        switch await write("apiKeys.create", params, action: "key:\(inbox.id)") {
        case .success(.pending): toast = ToastMessage(text: String(localized: "kernel.settingsPage.waitingApproval"), systemImage: "hourglass")
        case .success(.done(let d)): revealed = d.text("key")
        case .failure(let f): toast = ToastMessage(text: f.text, systemImage: "exclamationmark.circle")
        }
    }

    func dismissKey() { revealed = nil }

    /// A typed day count clamped to 1...90, else the default.
    static func days(_ raw: String, _ fallback: Int) -> Int { Int(InboxSettings.companion.parseDays(raw: raw, fallback: Int32(fallback))) }
}

struct TicketsInboxRoutingView: View {
    @State var model: TicketsInboxRoutingModel
    let openSettingsInBrowser: () -> Void
    let id = "tickets-inbox-routing"
    @State private var confirmDisconnect: TicketInboxSettings?
    @State private var creatingApi = false

    var body: some View {
        Group {
            // The block's tasks and presentations hang on one row that is always there: on a
            // Group inside a List they would be copied onto every row.
            BlockAnchor()
                .task { if !model.loaded { await model.load() } }
                .confirmationDialog(
                    Text(verbatim: String(format: String(localized: "native.appSettings.disconnectTitle"), confirmDisconnect?.name ?? "")),
                    isPresented: Binding(get: { confirmDisconnect != nil }, set: { if !$0 { confirmDisconnect = nil } }),
                    titleVisibility: .visible, presenting: confirmDisconnect
                ) { inbox in
                    Button("kernel.settingsPage.disconnect", role: .destructive) { Task { await model.disconnect(inbox) } }
                        .accessibilityIdentifier("\(id)-disconnect-confirm")
                    Button("kernel.settingsPage.cancel", role: .cancel) {}
                } message: { inbox in
                    Text(inbox.isApi ? "tickets.disconnectApiInboxConfirmBody" : "tickets.disconnectConfirmBody")
                }
                .sheet(isPresented: $creatingApi) { ApiInboxForm(model: model) }
                .sheet(isPresented: Binding(get: { model.revealed != nil }, set: { if !$0 { model.dismissKey() } })) {
                    RevealOnceSheet(secrets: model.revealed.map { [$0] } ?? [], id: "\(id)-key") { model.dismissKey() }
                        .interactiveDismissDisabled()
                }
            if let failure = model.loadFailure {
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: failure.text).font(.footnote).foregroundStyle(.secondary)
                    Button("kernel.settingsPage.retry") { Task { await model.load() } }.accessibilityIdentifier("\(id)-retry")
                }
                .accessibilityIdentifier("\(id)-failed")
            } else if !model.loaded {
                ProgressView()
            } else if model.inboxes.isEmpty {
                Text("tickets.connectAnEmailAccountFromThe").foregroundStyle(.secondary).accessibilityIdentifier("\(id)-empty")
            }
            ForEach(model.inboxes) { inbox in row(inbox) }
            Button { creatingApi = true } label: { Label("tickets.createApiInbox", systemImage: "plus") }
                .disabled(model.isOffline)
                .accessibilityIdentifier("\(id)-create-api")
        }
    }

    @ViewBuilder private func row(_ inbox: TicketInboxSettings) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(verbatim: inbox.name).font(.body.weight(.medium))
                StagedBadge(key: inbox.isApi ? "native.appSettings.api" : "tickets.mailbox")
                Spacer()
            }
            if inbox.needsReconnect, let health = inbox.core.health {
                let reauth = health.reason == .missingScopes
                Label(reauth ? "tickets.reconnectCopy.reauthBadge" : "tickets.reconnectCopy.badge", systemImage: "exclamationmark.triangle")
                    .font(.footnote)
                Text(verbatim: reconnectHint(health)).font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Button(reauth ? "tickets.reAuthorize" : "tickets.reconnect", action: openSettingsInBrowser)
                    .accessibilityIdentifier("\(id)-reconnect-\(inbox.id)")
            }
            if inbox.isApi, let url = model.ingestURL(inbox) {
                Text(verbatim: url).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(3).textSelection(.enabled)
                HStack {
                    Button("kernel.settingsPage.copy") {
                        UIPasteboard.general.string = url
                        model.toast = ToastMessage(text: String(localized: "kernel.settingsPage.copied"))
                    }
                    .accessibilityIdentifier("\(id)-copy-url-\(inbox.id)")
                    Button("tickets.generateApiKey") { Task { await model.generateKey(inbox) } }
                        .disabled(model.isOffline)
                        .accessibilityIdentifier("\(id)-generate-key-\(inbox.id)")
                }
                .buttonStyle(.borderless)
            }
            HStack {
                NavigationLink {
                    InboxConfigureScreen(model: model, inbox: inbox)
                } label: {
                    Text("tickets.configure")
                }
                .accessibilityIdentifier("\(id)-configure-\(inbox.id)")
                Spacer()
                Button("kernel.settingsPage.disconnect", role: .destructive) { confirmDisconnect = inbox }
                    .buttonStyle(.borderless)
                    .disabled(model.isOffline)
                    .accessibilityIdentifier("\(id)-disconnect-\(inbox.id)")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("\(id)-row-\(inbox.id)")
    }

    private func reconnectHint(_ health: InboxHealth) -> String {
        switch health.reason {
        case .missingScopes:
            return String(format: String(localized: "tickets.reconnectCopy.reauthHint"), health.missingScopes.joined(separator: ", "))
        case .expiredNoRefresh: return String(localized: "tickets.reconnectCopy.expiredHint")
        default: return health.statusMessage ?? String(localized: "tickets.reconnectCopy.revokedHint")
        }
    }
}

/// Create API inbox: name required, reply-via, reply-from, team, sensitivity.
struct ApiInboxForm: View {
    let model: TicketsInboxRoutingModel
    @State private var name = ""
    @State private var replyVia: String?
    @State private var replyFrom = ""
    @State private var team = ""
    @State private var sensitivity = ""
    @State private var error: String?
    @State private var busy = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                TextField(text: $name) { Text("tickets.bugReports") }.accessibilityIdentifier("api-inbox-name")
                ReplyViaPicker(model: model, selection: $replyVia)
                TextField(text: $replyFrom) { Text("tickets.replyFromEmailOptional") }
                    .keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                TextField(text: $team) { Text("tickets.defaultTeam") }
                SensitivityPicker(selection: $sensitivity, allowNone: true)
                if let error { Text(verbatim: error).font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("api-inbox-error") }
            }
            .navigationTitle(Text("tickets.createApiInbox"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("kernel.settingsPage.cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("kernel.settingsPage.create") {
                        busy = true
                        Task {
                            error = await model.createApiInbox(name: name, replyVia: replyVia, replyFrom: replyFrom, team: team, sensitivity: sensitivity)
                            busy = false
                            if error == nil { dismiss() }
                        }
                    }
                    .disabled(busy)
                    .accessibilityIdentifier("api-inbox-create")
                }
            }
        }
    }
}

struct ReplyViaPicker: View {
    let model: TicketsInboxRoutingModel
    @Binding var selection: String?
    var body: some View {
        Picker(selection: $selection) {
            Text("tickets.noReplyViaInternalOnly").tag(String?.none)
            ForEach(model.mailboxInboxes) { Text(verbatim: $0.name).tag(String?.some($0.id)) }
        } label: { Text("native.appSettings.replyVia") }
    }
}

struct SensitivityPicker: View {
    @Binding var selection: String
    var allowNone = false
    var body: some View {
        Picker(selection: $selection) {
            if allowNone { Text("tickets.internal").tag("") } else { Text("tickets.internal").tag("internal") }
            Text("tickets.restricted").tag("restricted")
            Text("tickets.confidential").tag("confidential")
        } label: { Text("tickets.sensitivity") }
    }
}

/// Configure: the inbox's routing and reply identity, one Save (`inboxes.update`).
struct InboxConfigureScreen: View {
    let model: TicketsInboxRoutingModel
    let inbox: TicketInboxSettings
    @State private var name = ""
    @State private var team = ""
    @State private var sensitivity = "internal"
    @State private var fromName = ""
    @State private var replyTo = ""
    @State private var replyVia: String?
    @State private var replyFrom = ""
    @State private var signatureHtml = ""
    @State private var signatureText = ""
    @State private var ackEnabled = true
    @State private var slaPromise = ""
    @State private var ackBody = ""
    @State private var isDefault = false
    @State private var monitoring = false
    @State private var notify = false
    @State private var slaExempt = false
    @State private var closeSilent = false
    @State private var nudgeDays = ""
    @State private var closeDays = ""
    @State private var nudgeText = ""
    @State private var state: SettingsFieldState?
    @State private var filled = false
    let id = "inbox-configure"

    var body: some View {
        Form {
            Section {
                TextField(text: $name) { Text("native.appSettings.inboxName") }.accessibilityIdentifier("\(id)-name")
                TextField(text: $team) { Text("tickets.defaultTeam") }.accessibilityIdentifier("\(id)-team")
                SensitivityPicker(selection: $sensitivity)
                TextField(text: $fromName) { Text("tickets.fromDisplayName") }
                TextField(text: $replyTo) { Text("tickets.replyToBaseAddressEG") }
                    .keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                if inbox.isApi {
                    ReplyViaPicker(model: model, selection: $replyVia)
                    TextField(text: $replyFrom) { Text("tickets.replyFromEmailOptional") }
                        .keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                }
            }
            Section {
                labeled("tickets.signatureHtml", $signatureHtml)
                labeled("tickets.signaturePlainText", $signatureText)
            }
            Section {
                Toggle("tickets.sendAcknowledgementEmailOnNewTicket", isOn: $ackEnabled).accessibilityIdentifier("\(id)-ack")
                if ackEnabled {
                    TextField(text: $slaPromise) { Text("tickets.within2BusinessDays") }
                    labeled("tickets.acknowledgementBodyTextOptional", $ackBody)
                }
            }
            Section {
                Toggle("tickets.defaultForNewTickets", isOn: $isDefault)
                toggle("tickets.monitoringInboxKeepOutOfThe", "tickets.ticketsFromThisInboxRaiseNo", $monitoring)
                toggle("tickets.notifyOnNewTicket", "tickets.eachNewTicketInThisInboxRaises", $notify)
                toggle("tickets.noSlaExemptThisInboxS", "tickets.ticketsCreatedInThisInboxGet", $slaExempt)
            }
            Section {
                toggle("tickets.closeSilent.toggle", "tickets.closeSilent.help", $closeSilent)
                if closeSilent {
                    LabeledContent("tickets.closeSilent.nudgeAfter") {
                        TextField(text: $nudgeDays) { Text(verbatim: String(TicketsInboxRoutingModel.defaultNudgeDays)) }
                            .keyboardType(.numberPad).multilineTextAlignment(.trailing).frame(maxWidth: 80)
                    }
                    LabeledContent("tickets.closeSilent.closeAfter") {
                        TextField(text: $closeDays) { Text(verbatim: String(TicketsInboxRoutingModel.defaultCloseDays)) }
                            .keyboardType(.numberPad).multilineTextAlignment(.trailing).frame(maxWidth: 80)
                    }
                    labeled("tickets.closeSilent.nudgeText", $nudgeText)
                    Text("tickets.closeSilent.nudgeTextHelp").font(.footnote).foregroundStyle(.secondary)
                }
            }
            Section {
                FieldStateLine(state: state == .saving ? nil : state, id: id)
                if state == .pending {
                    Text("tickets.inboxSaveAwaitingSecondApprover").font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
        .navigationTitle(Text(verbatim: inbox.name))
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button {
                    Task { await save() }
                } label: {
                    if state == .saving { ProgressView() } else { Text("kernel.settingsPage.save") }
                }
                .disabled(state == .saving || model.isOffline)
                .accessibilityIdentifier("\(id)-save")
            }
        }
        .onAppear(perform: fill)
    }

    private func labeled(_ key: LocalizedStringKey, _ text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(key).font(.subheadline)
            TextField(text: text, axis: .vertical) { Text(key) }.lineLimit(2...8)
        }
    }

    private func toggle(_ title: LocalizedStringKey, _ help: LocalizedStringKey, _ on: Binding<Bool>) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Toggle(title, isOn: on)
            Text(help).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func fill() {
        guard !filled else { return }
        filled = true
        let c = inbox.core
        name = c.name
        team = c.defaultTeam ?? ""
        sensitivity = c.defaultSensitivity ?? "internal"
        fromName = c.fromDisplayName ?? ""
        replyTo = c.replyToEmail ?? ""
        replyVia = c.replyViaInboxId
        replyFrom = c.replyFromEmail ?? ""
        signatureHtml = c.signatureHtml ?? ""
        signatureText = c.signatureText ?? ""
        ackEnabled = c.ackEnabled
        slaPromise = c.slaPromisePhrase
        ackBody = c.ackBodyText ?? ""
        isDefault = c.isDefaultForCreate
        monitoring = c.suppressAttention
        notify = c.notifyNewTicket
        slaExempt = c.slaExempt
        closeSilent = c.closeSilentEnabled
        nudgeDays = String(c.closeSilentNudgeDays)
        closeDays = String(c.closeSilentCloseDays)
        nudgeText = c.closeSilentNudgeText ?? ""
    }

    private func save() async {
        let c = inbox.core
        let trimmedName = name.trimmingCharacters(in: .whitespaces)
        let edited = InboxSettings(
            id: c.id, name: trimmedName.isEmpty ? c.name : trimmedName, isApi: c.isApi, emailAddress: c.emailAddress,
            isDefaultForCreate: isDefault, defaultTeam: team, defaultSensitivity: sensitivity, fromDisplayName: fromName,
            replyToEmail: replyTo, replyViaInboxId: replyVia, replyFromEmail: replyFrom, signatureHtml: signatureHtml,
            signatureText: signatureText, ackEnabled: ackEnabled, ackBodyText: ackBody, slaPromisePhrase: slaPromise,
            suppressAttention: monitoring, notifyNewTicket: notify, slaExempt: slaExempt, closeSilentEnabled: closeSilent,
            closeSilentNudgeDays: Int32(TicketsInboxRoutingModel.days(nudgeDays, TicketsInboxRoutingModel.defaultNudgeDays)),
            closeSilentCloseDays: Int32(TicketsInboxRoutingModel.days(closeDays, TicketsInboxRoutingModel.defaultCloseDays)),
            closeSilentNudgeText: nudgeText, health: c.health)
        state = .saving
        state = await model.update(edited)
    }
}
