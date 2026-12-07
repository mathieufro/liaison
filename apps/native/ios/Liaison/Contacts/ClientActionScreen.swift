// SPDX-License-Identifier: FSL-1.1-ALv2
import Observation
import SwiftUI

/// Read and sign for the signed-in signer (charter `tab:kernel:client_action`): the screen
/// asks for its own link, then Read, Who you are, and the decision, with Decline at each
/// step. The token stays in this model's memory. A decision is never sent offline, never
/// twice: a retry after an unanswered decision reads the request's state first.
@Observable
@MainActor
final class ClientActionModel {
    enum Step: Equatable { case loading, read, identify, decide, done(SignOutcome), closed(SignFrame), failed(CoreFailure) }

    let client: SigningClient
    let actionId: String
    let isOffline: () -> Bool
    private(set) var step: Step = .loading
    private(set) var request: SignRequest?
    private(set) var text: String?
    private(set) var reachedEnd = false
    private(set) var codeSentTo: String?
    private(set) var proof: String?
    private(set) var busy = false
    var code = ""
    var name = ""
    var capacity = ""
    var typedName = ""
    var typedPhrase = ""
    /// The last refusal, as a localization key.
    private(set) var problem: String?
    /// A decision went out and no answer came back: the next try checks the state first.
    private var decisionUnanswered = false
    private var token: String?

    init(client: SigningClient, actionId: String, isOffline: @escaping () -> Bool) {
        self.client = client
        self.actionId = actionId
        self.isOffline = isOffline
    }

    func start() async {
        step = .loading
        do {
            let t: String
            if let token { t = token } else { t = try await client.myLink(actionId: actionId) }
            token = t
            try await apply(client.open(token: t))
        } catch let failure {
            step = .failed(failure)
            if case .rejected(_, let code) = failure { problem = Self.problemKey(code) }
        }
    }

    private func apply(_ frame: SignFrame) async throws(CoreFailure) {
        switch frame {
        case .open(let r):
            request = r
            if text == nil, let token { text = try await client.documentText(token: token) }
            step = .read
        case .signed, .closed:
            step = .closed(frame)
        }
    }

    /// The reader reached the last line: Continue turns on, the server records it once.
    func didReachEnd() {
        guard !reachedEnd, let token else { return }
        reachedEnd = true
        Task { try? await client.markReachedEnd(token: token) }
    }

    func continueToIdentify() {
        guard reachedEnd else { return }
        step = .identify
    }

    func sendCode() async {
        guard let token, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            codeSentTo = try await client.sendCode(token: token)
            problem = nil
        } catch {
            problem = error == .offline ? "native.contacts.offlineWrite" : Self.problemKey(Self.code(error))
        }
    }

    var canVerify: Bool {
        code.filter(\.isNumber).count == 6 && !name.trimmingCharacters(in: .whitespaces).isEmpty && !busy
    }

    func verify() async {
        guard let token, canVerify else { return }
        busy = true
        defer { busy = false }
        do {
            let trimmedCapacity = capacity.trimmingCharacters(in: .whitespaces)
            proof = try await client.verify(
                token: token, code: code.filter(\.isNumber), name: name.trimmingCharacters(in: .whitespaces),
                capacity: trimmedCapacity.isEmpty ? nil : trimmedCapacity)
            problem = nil
            typedName = ""
            step = .decide
        } catch {
            problem = error == .offline ? "native.contacts.offlineWrite" : Self.problemKey(Self.code(error))
        }
    }

    var canSign: Bool {
        guard let request, !busy else { return false }
        let nameOK = typedName.trimmingCharacters(in: .whitespaces).lowercased() == name.trimmingCharacters(in: .whitespaces).lowercased()
            && !typedName.isEmpty
        let phraseOK = request.phrase.map { typedPhrase.trimmingCharacters(in: .whitespaces).lowercased() == $0.lowercased() } ?? true
        return nameOK && phraseOK
    }

    /// Sends the decision once. Offline: refused with a message. After an unanswered try,
    /// the request's state is read first, so a decision that did land is never sent again.
    func decide(_ decision: String) async {
        guard let token, !busy, let request else { return }
        if isOffline() {
            problem = "native.sign.offline"
            return
        }
        busy = true
        defer { busy = false }
        if decisionUnanswered {
            if let frame = try? await client.open(token: token) {
                decisionUnanswered = false
                if case .signed(_, let copyTo) = frame {
                    step = .done(SignOutcome(state: "signed", copyTo: copyTo))
                    return
                }
                if case .closed = frame {
                    step = .closed(frame)
                    return
                }
            }
        }
        do {
            let outcome = try await client.decide(
                token: token, proof: proof, decision: decision == "decline" ? "decline" : request.kind,
                typedName: decision == "decline" ? nil : typedName.trimmingCharacters(in: .whitespaces),
                typedPhrase: decision == "decline" ? nil : request.phrase.map { _ in typedPhrase.trimmingCharacters(in: .whitespaces) })
            problem = nil
            step = .done(outcome)
        } catch {
            if error == .offline { decisionUnanswered = true }
            problem = error == .offline ? "native.sign.unanswered" : Self.problemKey(Self.code(error))
        }
    }

    static func code(_ failure: CoreFailure) -> String? {
        if case .rejected(_, let code) = failure { return code }
        if case .rateLimited = failure { return "rate_limited" }
        return nil
    }

    /// The refusal in words (never a raw code).
    static func problemKey(_ code: String?) -> String {
        switch code {
        case "wrong_code": "native.sign.wrongCode"
        case "code_ended": "native.sign.codeEnded"
        case "session_required": "native.sign.sessionRequired"
        case "not_decidable": "native.sign.notDecidable"
        case "VERSION_CHANGED": "native.sign.versionChanged"
        case "name_mismatch", "phrase_mismatch", "name_not_drawable": "native.sign.nameMismatch"
        case "DOCUMENT_NOT_SHOWN": "native.sign.readFirst"
        case "paused", "rate_limited": "native.sign.paused"
        case "not_found": "native.sign.nothingToSign"
        // A member's own link refused (my-link, web `kernel.staffSign.*`, Android SignRefusal):
        // an earlier signer first, already answered, or a session that may not sign here.
        case "not_your_turn": "kernel.staffSign.not_your_turn"
        case "answered": "kernel.staffSign.answered"
        case "session_restricted": "kernel.staffSign.session_restricted"
        default: "native.sign.failed"
        }
    }
}

struct ClientActionScreen: View {
    let app: AppModel
    let actionId: String
    @State private var model: ClientActionModel?

    var body: some View {
        Group {
            if let model { ClientActionBody(model: model) } else { ProgressView() }
        }
        .navigationTitle("native.sign.title")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            guard model == nil, let client = app.client else { return }
            let made = ClientActionModel(client: client.signing, actionId: actionId) { [weak app] in app?.isOffline ?? true }
            model = made
            await made.start()
        }
    }
}

private struct ClientActionBody: View {
    @Bindable var model: ClientActionModel
    @State private var confirmDecline = false
    @State private var confirmSign = false

    var body: some View {
        Group {
            switch model.step {
            case .loading:
                ProgressView().accessibilityIdentifier("sign-loading")
            case .failed(let failure):
                if failure == .offline {
                    EmptyState(title: "native.contacts.offlineTitle", systemImage: "icloud.slash", message: "native.sign.offline", id: "sign-offline")
                } else if let problem = model.problem, problem != "native.sign.failed" {
                    EmptyState(title: LocalizedStringKey(problem), systemImage: "signature", id: "sign-refused")
                } else {
                    ErrorState(title: "native.sign.failed", id: "sign-error") { Task { await model.start() } }
                }
            case .closed(let frame):
                closed(frame)
            case .done(let outcome):
                done(outcome)
            case .read, .identify, .decide:
                steps
            }
        }
        .confirmationDialog("native.sign.declineConfirm", isPresented: $confirmDecline, titleVisibility: .visible) {
            Button("native.sign.decline", role: .destructive) { Task { await model.decide("decline") } }
                .accessibilityIdentifier("sign-decline-confirm")
            Button("contacts.cancel", role: .cancel) {}
        }
        .confirmationDialog(signTitle, isPresented: $confirmSign, titleVisibility: .visible) {
            Button(signTitle) { Task { await model.decide("sign") } }
                .accessibilityIdentifier("sign-confirm")
            Button("contacts.cancel", role: .cancel) {}
        } message: {
            Text("native.sign.onlyYou")
        }
    }

    private var signTitle: LocalizedStringKey {
        switch model.request?.kind {
        case "accept": "native.sign.accept"
        case "approve": "native.sign.approve"
        default: "native.sign.sign"
        }
    }

    @ViewBuilder
    private var steps: some View {
        if let request = model.request {
            List {
                Section {
                    Text(String(format: String(localized: "native.sign.yourTurn"), request.org))
                        .font(.headline)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(request.title).fixedSize(horizontal: false, vertical: true)
                    LabeledContent("native.sign.reference", value: request.ref)
                    if let until = request.validUntil {
                        Text(String(format: String(localized: "native.sign.openUntil"), until.formatted(date: .long, time: .omitted)))
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    ForEach(request.summary, id: \.self) { line in LabeledContent(line.label, value: line.value) }
                }
                .accessibilityIdentifier("sign-header")
                switch model.step {
                case .read: read
                case .identify: identify
                default: decide(request)
                }
                if let problem = model.problem {
                    Section {
                        Text(LocalizedStringKey(problem)).foregroundStyle(.secondary).accessibilityIdentifier("sign-problem")
                    }
                }
                Section {
                    Button("native.sign.decline", role: .destructive) { confirmDecline = true }
                        .disabled(model.busy)
                        .accessibilityIdentifier("sign-decline")
                }
            }
            .listStyle(.insetGrouped)
            .accessibilityIdentifier("sign-steps")
        }
    }

    @ViewBuilder
    private var read: some View {
        Section {
            Text("native.sign.readAsText").font(.footnote).foregroundStyle(.secondary)
            if let text = model.text {
                Text(text)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("sign-document")
            }
            // The end of the document: reaching it turns Continue on.
            Color.clear.frame(height: 1)
                .onAppear { model.didReachEnd() }
                .accessibilityIdentifier("sign-document-end")
        } header: {
            Text("native.sign.stepRead")
        }
        Section {
            Button("native.sign.continue") { model.continueToIdentify() }
                .disabled(!model.reachedEnd)
                .accessibilityIdentifier("sign-continue")
        } footer: {
            if !model.reachedEnd { Text("native.sign.scrollToEnd") }
        }
    }

    @ViewBuilder
    private var identify: some View {
        Section {
            if let sent = model.codeSentTo {
                Text(String(format: String(localized: "native.sign.codeSent"), sent)).font(.footnote).foregroundStyle(.secondary)
            }
            Button(model.codeSentTo == nil ? "native.sign.sendCode" : "native.sign.sendNewCode") { Task { await model.sendCode() } }
                .disabled(model.busy)
                .accessibilityIdentifier("sign-send-code")
            SignField(title: "native.sign.code", text: $model.code, id: "sign-code").keyboardType(.numberPad)
            SignField(title: "native.sign.fullName", text: $model.name, id: "sign-name")
            SignField(title: "native.sign.capacity", text: $model.capacity, id: "sign-capacity")
            Button("native.sign.continue") { Task { await model.verify() } }
                .disabled(!model.canVerify)
                .accessibilityIdentifier("sign-verify")
        } header: {
            Text("native.sign.stepWho")
        }
    }

    @ViewBuilder
    private func decide(_ request: SignRequest) -> some View {
        Section {
            if let phrase = request.phrase {
                Text(String(format: String(localized: "native.sign.typeWords"), phrase)).fixedSize(horizontal: false, vertical: true)
                SignField(title: "native.sign.words", text: $model.typedPhrase, id: "sign-phrase")
            }
            SignField(title: "native.sign.typeName", text: $model.typedName, id: "sign-typed-name")
            Text("native.sign.onlyYou").font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Text("native.sign.recorded").font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Button(signTitle) { confirmSign = true }
                .disabled(!model.canSign)
                .accessibilityIdentifier("sign-submit")
        } header: {
            Text(signTitle)
        }
    }

    private func done(_ outcome: SignOutcome) -> some View {
        EmptyState(
            title: outcome.state == "declined" ? "native.sign.declinedTitle" : "native.sign.signedTitle",
            systemImage: outcome.state == "declined" ? "xmark.circle" : "checkmark.seal",
            message: LocalizedStringKey(String(format: String(localized: "native.sign.copyTo"), outcome.copyTo)),
            id: "sign-done")
    }

    @ViewBuilder
    private func closed(_ frame: SignFrame) -> some View {
        switch frame {
        case .signed(_, let copyTo):
            EmptyState(
                title: "native.sign.alreadyAnswered", systemImage: "checkmark.seal",
                message: LocalizedStringKey(String(format: String(localized: "native.sign.copyTo"), copyTo)), id: "sign-closed-signed")
        case .closed(let state, _):
            EmptyState(title: Self.closedKey(state), systemImage: "signature", id: "sign-closed-\(state)")
        case .open:
            EmptyView()
        }
    }

    static func closedKey(_ state: String) -> LocalizedStringKey {
        switch state {
        case "expired": "native.sign.closedExpired"
        case "declined": "native.sign.alreadyAnswered"
        case "used": "native.sign.alreadyAnswered"
        case "replaced": "native.sign.closedReplaced"
        case "attempts": "native.sign.closedAttempts"
        default: "native.sign.closedRevoked"
        }
    }
}

/// A sign field: no autofill, autocorrect, dictation assist or writing tools (charter).
private struct SignField: View {
    let title: LocalizedStringKey
    @Binding var text: String
    let id: String

    var body: some View {
        TextField(title, text: $text)
            .textContentType(nil)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .writingToolsBehavior(.disabled)
            .privacySensitive()
            .accessibilityIdentifier(id)
    }
}
