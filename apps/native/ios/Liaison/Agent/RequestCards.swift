// SPDX-License-Identifier: FSL-1.1-ALv2
import AuthenticationServices
import SwiftUI

// ---- access requests (ui:scope-request-card) -------------------------------------------

/// An access request under the agent's request_scope call: shown only to a user who may grant
/// access, and only while it waits. Grant / Deny go through the same Undo window as approvals.
struct ScopeRequestCard: View {
    let requestId: String
    let desk: AgentDesk

    var body: some View {
        Group {
            if let request = desk.visibleScopeRequests.first(where: { $0.id == requestId }) {
                ScopeRequestRow(request: request, desk: desk)
            }
        }
        .task(id: requestId) {
            if !desk.loaded { await desk.refresh() }
        }
    }
}

struct ScopeRequestRow: View {
    let request: ScopeRequestItem
    let desk: AgentDesk
    @Environment(\.dynamicTypeSize) private var typeSize

    private var testId: String { "scope-request-\(request.id)" }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: title)
                .font(.headline)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("\(testId).title")
            if !request.access.isEmpty {
                Text(verbatim: L10n.t("kernel.accessRequestRow.allows", request.access.joined(separator: ", ")))
                    .font(.subheadline)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let reason = request.reason, !reason.isEmpty {
                Text(verbatim: L10n.t("kernel.accessRequestRow.why", reason))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text(verbatim: L10n.t(
                "kernel.accessRequestRow.provenance", request.requesterName,
                (request.createdAt ?? Date()).formatted(.relative(presentation: .named))))
                .font(.footnote)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if let failure = desk.failure(scope: request.id) {
                Text(LocalizedStringKey(failure.key)).font(.subheadline).foregroundStyle(.secondary)
                    .accessibilityIdentifier("\(testId).failure")
            }
            // As the approval card's row: one line each at its own width, stacked when large.
            let stacked = ApprovalCardView.stacksDecideRow(typeSize: typeSize, width: .infinity)
            let layout = stacked ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(spacing: 8))
            layout {
                PrimaryButton(title: "kernel.accessRequestRow.grant", systemImage: "checkmark", id: "\(testId).grant", fullWidth: stacked, singleLine: !stacked) {
                    desk.grant(request)
                }
                .fixedSize(horizontal: !stacked, vertical: false)
                SecondaryButton(title: "kernel.accessRequestRow.deny", id: "\(testId).deny", fullWidth: stacked, singleLine: !stacked) {
                    desk.deny(request)
                }
                .fixedSize(horizontal: !stacked, vertical: false)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LiaisonColor.cardBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.card, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(testId)
    }

    private var title: String {
        if let app = request.appName { return L10n.t("kernel.accessRequestRow.titleApp", request.requesterName, app) }
        return L10n.t("kernel.accessRequestRow.title", request.requesterName)
    }
}

// ---- secrets (ui:secret-request-card) --------------------------------------------------

/// A secret the agent asked for, typed here: the agent never sees it. Secret fields are
/// SecureFields (no autocorrect, suggestions or autofill learning); typed values live only in
/// this view's state, are never logged, cached or echoed, and are cleared once taken. Save
/// submits them in one call (POST /api/secret-requests/:id/submit), once per tap; a refusal
/// says in words what happened and that nothing was stored. A member's personal account is
/// replaced only after "Replace it". An API key card is finished on the web (it is minted
/// through routes a native session cannot call). A connect card opens the provider's consent
/// in the system browser session (D15) and updates from the server's event.
struct SecretRequestCard: View {
    let requestId: String
    let desk: AgentDesk

    /// Kept by the desk, not the view: a lazy list rebuilds this row as it scrolls, and a
    /// card that came back empty and then grew would keep moving the list under the reader.
    private var request: SecretRequestItem? { desk.secretRequests[requestId] }
    /// The submit in flight, its refusal and a pending takeover: the desk's too, so a rebuilt
    /// row cannot submit twice.
    private var submission: SecretSubmission { desk.submission(secret: requestId) }
    private var client: AgentClient { desk.client }
    @State private var values: [String: String] = [:]
    @State private var shop = ""
    @State private var busy = false
    @State private var connecting = false
    @State private var missing = false
    @State private var failureKey: String?
    @Environment(\.webAuthenticationSession) private var webAuthentication

    private var testId: String { "secret-request-\(requestId)" }

    var body: some View {
        Group {
            if let request {
                card(request)
            } else {
                ProgressView().accessibilityIdentifier("\(testId).loading")
            }
        }
        .task(id: requestId) {
            if request == nil { await reload() }
            for await event in client.events() {
                if event == .secretRequestChanged(id: requestId) || event == .resync { await reload() }
            }
        }
    }

    private func reload() async {
        if let fresh = try? await client.secretRequest(id: requestId) { desk.cache(secret: fresh) }
    }

    private func card(_ r: SecretRequestItem) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Label {
                Text(verbatim: title(r)).font(.headline).fixedSize(horizontal: false, vertical: true)
            } icon: {
                Image(systemName: r.kind == "oauth_connect" ? "link" : "key").foregroundStyle(LiaisonColor.accent)
            }
            .accessibilityIdentifier("\(testId).title")
            Text("secret-request.subtitle").font(.subheadline).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if let asked = askedLine(r) {
                Text(verbatim: asked).font(.footnote).foregroundStyle(.secondary)
            }
            if !r.destination.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(r.destination.enumerated()), id: \.offset) { _, row in
                        LabeledContent {
                            Text(verbatim: row.value).fixedSize(horizontal: false, vertical: true)
                        } label: {
                            Text(verbatim: destinationName(row.name))
                        }
                        .font(.subheadline)
                    }
                }
                .padding(10)
                .background(LiaisonColor.wellBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous))
                .accessibilityIdentifier("\(testId).destination")
            }
            state(r)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LiaisonColor.cardBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.card, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(testId)
    }

    @ViewBuilder private func state(_ r: SecretRequestItem) -> some View {
        switch r.status {
        case "saved":
            line(r.hint.map { L10n.t(r.kind == "oauth_connect" ? "secret-request.connectedWithHint" : "secret-request.savedWithHint", $0) }
                ?? L10n.t(r.kind == "oauth_connect" ? "secret-request.connected" : "secret-request.saved"), id: "saved")
            if submission.reconnectToMove > 0 {
                line(L10n.t("secret-request.reconnectToMove", "\(submission.reconnectToMove)"), id: "reconnect")
            }
        case "cancelled":
            line(L10n.t("secret-request.cancelled"), id: "cancelled")
        case "expired":
            line(L10n.t("secret-request.expired"), id: "expired")
        default:
            if !r.canSubmit {
                line(waitingLine(r), id: "waiting")
            } else if r.kind == "oauth_connect" {
                connectForm(r)
            } else if r.kind == "api_key" {
                // Minted through routes a native session cannot call: said up front, no form.
                VStack(alignment: .leading, spacing: 10) {
                    line(L10n.t("native.agent.secretOnWeb"), id: "onWeb")
                    failureLine
                    if r.canCancel {
                        SecondaryButton(title: "secret-request.cancel", id: "\(testId).cancel") { Task { await cancel(r) } }
                            .disabled(busy)
                    }
                }
            } else {
                form(r)
            }
        }
    }

    private func line(_ text: String, id: String) -> some View {
        Text(verbatim: text).font(.subheadline).fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("\(testId).\(id)")
    }

    private func form(_ r: SecretRequestItem) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(r.fields) { field in
                let binding = Binding(get: { values[field.name] ?? "" }, set: { values[field.name] = $0 })
                let label = Text(verbatim: fieldLabel(field))
                Group {
                    if field.secret {
                        SecureField(text: binding) { label }
                    } else {
                        TextField(text: binding) { label }
                    }
                }
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .privacySensitive()
                .padding(10)
                .background(LiaisonColor.wellBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous))
                .accessibilityIdentifier("\(testId).field-\(field.name)")
            }
            if missing { Text("secret-request.missing").font(.footnote).foregroundStyle(.secondary) }
            if let refusal = submission.refusal {
                Text(verbatim: Self.sentence(refusal))
                    .font(.subheadline)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("\(testId).refusal")
            }
            failureLine
            buttons(r) {
                PrimaryButton(title: "secret-request.save", id: "\(testId).save", fullWidth: true) { save(r) }
            }
            if let pending = submission.takeover { takeover(r, pending) }
        }
    }

    /// "This replaces {member}'s personal account": nothing is stored until "Replace it".
    private func takeover(_ r: SecretRequestItem, _ pending: SecretSubmission.Takeover) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: pending.member.map { L10n.t("secret-request.takeoverNotice", $0) } ?? L10n.t("native.agent.secretTakeoverUnnamed"))
                .font(.subheadline)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 10) {
                PrimaryButton(title: "secret-request.takeoverConfirm", id: "\(testId).takeoverConfirm", fullWidth: true) {
                    Task { if await submission.submit(r, entered: pending.entered, takeOver: true, desk: desk) { values = [:] } }
                }
                SecondaryButton(title: "secret-request.cancel", id: "\(testId).takeoverCancel") { submission.dismissTakeover() }
            }
            .disabled(submission.busy)
        }
        .padding(10)
        .background(LiaisonColor.wellBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("\(testId).takeover")
    }

    /// A refusal in the person's words: what happened and that nothing was stored, and for a
    /// refused value the server's own reason (worded without the value).
    static func sentence(_ refusal: SecretRefusal) -> String {
        switch refusal {
        case .busy: L10n.t("native.agent.secretBusy")
        case .settled: L10n.t("native.agent.secretSettled")
        case .noPermission: L10n.t("native.agent.secretNoPermission")
        case .gone: L10n.t("native.agent.secretGone")
        case .hostNotAllowed: L10n.t("native.agent.secretHostNotAllowed")
        case .refused(let reason?): L10n.joined(L10n.t("native.agent.secretRefused"), reason)
        case .refused(nil): L10n.t("native.agent.secretRefused")
        case .unreachable: L10n.t("native.agent.secretUnreachable")
        case .offline: L10n.t("native.agent.secretOffline")
        case .failed: L10n.t("secret-request.failed")
        }
    }

    private func connectForm(_ r: SecretRequestItem) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if r.connectProvider == "shopify" {
                TextField(text: $shop, prompt: Text(verbatim: L10n.t("secret-request.shopPlaceholder"))) {
                    Text("secret-request.field.shop")
                }
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .keyboardType(.URL)
                .padding(10)
                .background(LiaisonColor.wellBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous))
                .accessibilityIdentifier("\(testId).field-shop")
            }
            if connecting { Text("secret-request.connecting").font(.footnote).foregroundStyle(.secondary) }
            failureLine
            buttons(r) {
                PrimaryButton(title: LocalizedStringKey(stringLiteral: connectTitle(r)), id: "\(testId).connect", fullWidth: true) {
                    Task { await connect(r) }
                }
            }
        }
    }

    @ViewBuilder private var failureLine: some View {
        if let failureKey {
            Text(LocalizedStringKey(failureKey)).font(.subheadline).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("\(testId).failure")
        }
    }

    private func buttons<Primary: View>(_ r: SecretRequestItem, @ViewBuilder primary: () -> Primary) -> some View {
        HStack(spacing: 10) {
            primary()
            if r.canCancel {
                SecondaryButton(title: "secret-request.cancel", id: "\(testId).cancel") { Task { await cancel(r) } }
            }
        }
        .disabled(busy || connecting || submission.busy)
    }

    // ---- actions ----------------------------------------------------------------------

    /// Save: one submit per tap (the submission is busy from the tap on, before any await).
    private func save(_ r: SecretRequestItem) {
        var entered: [String: String] = [:]
        for field in r.fields {
            let value = values[field.name] ?? ""
            entered[field.name] = field.secret ? value : value.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if r.fields.contains(where: { $0.required && (entered[$0.name] ?? "").isEmpty }) {
            missing = true
            return
        }
        missing = false
        failureKey = nil
        guard !submission.busy else { return }
        let submission = submission
        submission.begin()
        Task {
            if await submission.submit(r, entered: entered, takeOver: false, desk: desk, begun: true) { values = [:] }
        }
    }

    private func cancel(_ r: SecretRequestItem) async {
        busy = true
        defer { busy = false }
        values = [:]
        submission.dismissTakeover()
        do { desk.cache(secret: try await client.cancelSecret(id: r.id)) } catch { failureKey = Self.failureKey(error) }
    }

    private func connect(_ r: SecretRequestItem) async {
        failureKey = nil
        connecting = true
        defer { connecting = false }
        let url: URL
        do {
            url = try await client.authorizeSecret(id: r.id, shop: shop.isEmpty ? nil : shop)
        } catch {
            if case .rejected(_, let code?) = error, code.hasPrefix("connect_") {
                failureKey = "secret-request.connectRefused.\(code)"
            } else {
                failureKey = "secret-request.connectFailed"
            }
            return
        }
        // The provider's consent in the system browser session, never an embedded web view; the
        // server finishes the connection and the card updates from its event.
        _ = try? await webAuthentication.authenticate(
            using: url, callbackURLScheme: "liaison", preferredBrowserSession: .shared)
        await reload()
    }

    static func failureKey(_ error: CoreFailure) -> String { "secret-request.failed" }

    // ---- copy -------------------------------------------------------------------------

    private func title(_ r: SecretRequestItem) -> String {
        let app = r.target("appName") ?? r.target("app") ?? ""
        switch r.kind {
        case "byok":
            let provider = r.target("provider").map { NSLocalizedString("secret-request.provider.\($0)", comment: "") } ?? ""
            return L10n.t("secret-request.title.byok", provider)
        case "api_key": return L10n.t("secret-request.title.api_key", r.target("label") ?? "")
        case "google_integration_client": return L10n.t("secret-request.title.google_integration_client")
        case "connection_credentials", "oauth_client", "oauth_connect", "app_secret":
            return L10n.t("secret-request.titleOneConnection.\(r.kind)", app)
        default: return L10n.t("secret-request.subtitle")
        }
    }

    private func askedLine(_ r: SecretRequestItem) -> String? {
        guard let requester = r.requesterName else { return nil }
        if let agent = r.agentName { return L10n.t("secret-request.askedByFor", agent, requester) }
        return L10n.t("secret-request.askedFor", requester)
    }

    private func waitingLine(_ r: SecretRequestItem) -> String {
        if r.kind == "oauth_connect" {
            if let requester = r.requesterName { return L10n.t("secret-request.waitingForRequester", requester) }
            return L10n.t("secret-request.waitingForConnect")
        }
        return L10n.t("secret-request.waiting")
    }

    private func connectTitle(_ r: SecretRequestItem) -> String {
        guard let provider = r.connectProvider else { return L10n.t("secret-request.connect") }
        return L10n.t("secret-request.connectWith", NSLocalizedString("secret-request.connectProvider.\(provider)", comment: ""))
    }

    private func destinationName(_ name: String) -> String {
        let key = "secret-request.destination.\(name)"
        let text = NSLocalizedString(key, comment: "")
        return text == key ? name : text
    }

    private func fieldLabel(_ field: SecretField) -> String {
        if let label = field.label { return label }
        let key = "secret-request.field.\(field.name)"
        let text = NSLocalizedString(key, comment: "")
        return text == key ? field.name : text
    }
}

/// One secret card's submit: busy from the tap until the server answers (one call per Save,
/// even when the row is rebuilt meanwhile), its refusal, and a takeover waiting for "Replace
/// it" (it holds what was typed until then; nothing else does).
@MainActor
@Observable
final class SecretSubmission {
    struct Takeover: Equatable {
        let member: String?
        let entered: [String: String]
    }

    private(set) var busy = false
    private(set) var refusal: SecretRefusal?
    private(set) var takeover: Takeover?
    private(set) var reconnectToMove = 0
    /// Submits that reached the client (tests: one per Save).
    @ObservationIgnored private(set) var calls = 0

    func begin() { busy = true }

    func dismissTakeover() { takeover = nil }

    /// Submits; true when what was typed is taken (saved, or the card is settled and shows its
    /// state) and the fields should clear. `begun`: the caller already set busy in the tap.
    func submit(_ r: SecretRequestItem, entered: [String: String], takeOver: Bool, desk: AgentDesk, begun: Bool = false) async -> Bool {
        guard begun || !busy else { return false }
        busy = true
        defer { busy = false }
        refusal = nil
        calls += 1
        switch await desk.client.submitSecret(id: r.id, values: entered, takeOver: takeOver) {
        case .saved(let item, let reconnect):
            takeover = nil
            reconnectToMove = reconnect
            desk.cache(secret: item)
            return true
        case .takeover(let member):
            // Already confirmed once: a second "held" answer is a failure, not another prompt.
            if takeOver {
                takeover = nil
                refusal = .failed
            } else {
                takeover = Takeover(member: member, entered: entered)
            }
            return false
        case .refused(let why):
            takeover = nil
            refusal = why
            guard why.cardIsSettled else { return false }
            // Saved, cancelled or gone meanwhile: the card shows its state, nothing typed is kept.
            if let fresh = try? await desk.client.secretRequest(id: r.id) { desk.cache(secret: fresh) }
            return true
        }
    }
}

// ---- the agent's bug report draft (ui:agent-draft-card) --------------------------------

/// A bug report the agent prepared for the Liaison team, shown to the reporter only: exactly
/// what the team receives, read-only, sent only by the reporter's own tap on Send.
struct BugDraftCard: View {
    let draftId: String
    let desk: AgentDesk

    typealias Phase = BugDraftPhase

    /// Kept by the desk, so a row the lazy list rebuilds draws at its full size at once.
    private var phase: Phase {
        get { desk.bugDrafts[draftId] ?? .loading }
        nonmutating set { desk.cache(draft: draftId, newValue) }
    }
    private var client: AgentClient { desk.client }
    @State private var busy = false
    @State private var failureKey: String?
    @State private var showFull = false

    private var testId: String { "bug-draft-\(draftId)" }

    private var sending: Bool { if case .sending = phase { true } else { false } }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label {
                Text("kernel.bugReport.draftTitle").font(.headline).fixedSize(horizontal: false, vertical: true)
            } icon: {
                Image(systemName: "ladybug").foregroundStyle(LiaisonColor.accent)
            }
            switch phase {
            case .loading:
                ProgressView()
            case .gone:
                Text("kernel.bugReport.draftGone").font(.subheadline).accessibilityIdentifier("\(testId).gone")
            case .sent(let reference):
                Text(verbatim: L10n.t("kernel.bugReport.draftSent", reference))
                    .font(.subheadline)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("\(testId).sent")
            case .ready(let draft), .sending(let draft):
                Text("kernel.bugReport.draftHelp").font(.subheadline).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                BugDraftFields(draft: draft, compact: true, id: testId)
                SecondaryButton(title: "native.agent.showFullReport", id: "\(testId).full") { showFull = true }
                if let failureKey {
                    Text(LocalizedStringKey(failureKey)).font(.subheadline).foregroundStyle(.secondary)
                        .accessibilityIdentifier("\(testId).failure")
                }
                HStack(spacing: 10) {
                    PrimaryButton(title: "kernel.bugReport.draftSend", id: "\(testId).send", fullWidth: true) {
                        Task { await send(draft) }
                    }
                    SecondaryButton(title: "kernel.bugReport.draftDiscard", id: "\(testId).discard") {
                        Task { await discard() }
                    }
                }
                .disabled(busy || sending)
                .sheet(isPresented: $showFull) {
                    NavigationStack {
                        ScrollView {
                            BugDraftFields(draft: draft, compact: false, id: "\(testId).sheet").padding(16)
                        }
                        .navigationTitle("kernel.bugReport.draftFieldReport")
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .confirmationAction) {
                                Button("kernel.common.continue") { showFull = false }
                                    .accessibilityIdentifier("\(testId).sheet.close")
                            }
                        }
                    }
                    .presentationDetents([.large])
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LiaisonColor.cardBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.card, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(testId)
        .task(id: draftId) { if desk.bugDrafts[draftId] == nil { await load() } }
    }

    private func load() async {
        do {
            let draft = try await client.bugDraft(id: draftId)
            phase = draft.sentMessageId.map(Phase.sent) ?? .ready(draft)
        } catch {
            phase = .gone
        }
    }

    private func send(_ draft: BugDraftItem) async {
        failureKey = nil
        failureKey = await desk.sendBugDraft(draft)
    }

    private func discard() async {
        busy = true
        defer { busy = false }
        do {
            try await client.discardBugDraft(id: draftId)
            phase = .gone
        } catch {
            if case .rejected(404, _) = error { phase = .gone } else { failureKey = "kernel.bugReport.draftDiscardFailed" }
        }
    }
}

/// Every field the team receives, read-only and in full: Send sends nothing the card did not show.
struct BugDraftFields: View {
    let draft: BugDraftItem
    let compact: Bool
    let id: String

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            field("kernel.bugReport.draftFieldReport", draft.description, key: "report")
            field("kernel.bugReport.draftFieldPage", draft.page, key: "page")
            field("kernel.bugReport.draftFieldSentFrom", draft.userAgent, key: "sentFrom")
            if let email = draft.reporterEmail { field("kernel.bugReport.draftFieldReporter", email, key: "reporter") }
            if !draft.attachments.isEmpty {
                field("kernel.bugReport.draftFieldAttachments", draft.attachments.joined(separator: ", "), key: "attachments")
            }
            if !draft.attachmentsNotSent.isEmpty {
                field("kernel.bugReport.draftFieldNotSent", draft.attachmentsNotSent.joined(separator: ", "), key: "notSent")
            }
            if !draft.serverErrors.isEmpty {
                field("kernel.bugReport.draftFieldServerErrors", draft.serverErrors.joined(separator: "\n"), key: "errors")
            }
            if !draft.logs.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    field("kernel.bugReport.draftFieldLogs", draft.logs.joined(separator: "\n"), key: "logs", mono: true)
                    if draft.logsTruncated {
                        Text("kernel.bugReport.draftLogsTruncated").font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        }
    }

    private func field(_ label: LocalizedStringKey, _ value: String, key: String, mono: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            Text(verbatim: value)
                .font(mono ? .caption.monospaced() : .subheadline)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("\(id).field-\(key)")
    }
}
