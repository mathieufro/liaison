// SPDX-License-Identifier: FSL-1.1-ALv2
@preconcurrency import LiaisonCore
import SwiftUI

/// The ticket composer, a full-height sheet: Reply or Note (each by scope), Cc, "Insert
/// saved reply", attachments (camera, photos, files through upload sessions with progress),
/// dictation from the keyboard, and "Send reply" / "Add note". What is sent is what the
/// sheet shows: a removed attachment never rides along, and the text survives a failed send.
struct TicketComposerSheet: View {
    let model: TicketModel
    let chat: ChatClient
    let initialMode: TicketModel.ComposeMode
    @State private var composer: ComposerModel?
    @State private var mode: TicketModel.ComposeMode = .reply
    @State private var cc = ""
    @State private var showCc = false
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Form {
                    if model.abilities.canReply, model.abilities.canWrite {
                        Picker("native.tickets.composeMode", selection: $mode) {
                            Text("tickets.reply").tag(TicketModel.ComposeMode.reply)
                            Text("tickets.internalNote").tag(TicketModel.ComposeMode.note)
                        }
                        .pickerStyle(.segmented)
                        .accessibilityIdentifier("ticket-composer-mode")
                    }
                    if mode == .reply {
                        if showCc {
                            TextField("native.tickets.ccAddresses", text: $cc)
                                .keyboardType(.emailAddress)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .accessibilityIdentifier("ticket-composer-cc")
                        } else {
                            Button("native.tickets.addCc", systemImage: "person.badge.plus") { showCc = true }
                                .accessibilityIdentifier("ticket-composer-add-cc")
                        }
                    }
                    if !model.templates.isEmpty {
                        Menu {
                            ForEach(model.templates) { template in
                                Button(template.name) { insert(template) }
                                    .accessibilityIdentifier("ticket-template-\(template.id)")
                            }
                        } label: {
                            Label("tickets.insertMacro", systemImage: "text.badge.plus")
                        }
                        .accessibilityIdentifier("ticket-composer-templates")
                    }
                    if mode == .reply, let signature = model.detail?.signature, !signature.isEmpty {
                        Section("native.tickets.signatureAdded") {
                            Text(signature).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
                .scrollDismissesKeyboard(.interactively)
                if let composer {
                    ChatComposer(
                        composer: composer,
                        placeholder: mode == .reply ? "tickets.replyToCustomer" : "tickets.internalNoteVisibleToAgentsOnly",
                        onSend: send,
                        onSaveEdit: {},
                        onCancelEdit: {},
                        focus: $focused)
                }
            }
            .navigationTitle(mode == .reply ? "tickets.reply" : "tickets.internalNote")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("native.tickets.cancel") { dismiss() }.accessibilityIdentifier("ticket-composer-cancel")
                }
                ToolbarItem(placement: .confirmationAction) {
                    if model.sending {
                        ProgressView()
                    } else {
                        Button(mode == .reply ? "tickets.sendReply" : "native.tickets.addNote", action: send)
                            .disabled(!(composer?.canSend ?? false) || (composer?.isUploading ?? true))
                            .accessibilityIdentifier("ticket-composer-send")
                    }
                }
            }
        }
        .presentationDetents([.large])
        .interactiveDismissDisabled(!(composer?.trimmed.isEmpty ?? true))
        .onAppear {
            mode = model.abilities.canReply ? initialMode : .note
            if !model.abilities.canWrite { mode = .reply }
            if composer == nil { composer = ComposerModel(chat: chat) }
            focused = true
        }
        .accessibilityIdentifier("ticket-composer")
    }

    private func insert(_ template: TicketTemplate) {
        guard let composer else { return }
        composer.text = composer.text.isEmpty ? template.body : composer.text + "\n\n" + template.body
    }

    private static func addresses(_ text: String) -> [String] {
        text.split(whereSeparator: { $0 == "," || $0 == ";" || $0 == " " || $0 == "\n" })
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { $0.contains("@") }
    }

    private func send() {
        guard let composer, composer.canSend, !composer.isUploading, !model.sending else { return }
        let taken = composer.take()
        let ccList = mode == .reply ? Self.addresses(cc) : []
        let sendMode = mode
        Task {
            let ok = await model.send(
                mode: sendMode, text: taken.text, cc: ccList, sessionId: taken.sessionId, fileIds: taken.attachments.map(\.id))
            if ok {
                dismiss()
            } else {
                composer.restore(taken.snapshot)
            }
        }
    }
}

/// "New ticket", a pushed screen: subject, contact, priority, inbox, first message. The
/// create carries an idempotency key kept until an answer arrives.
struct NewTicketScreen: View {
    let app: AppModel
    @State private var subject = ""
    @State private var contactEmail = ""
    @State private var contactName = ""
    @State private var priority = "normal"
    @State private var inboxId = ""
    @State private var message = ""
    @State private var inboxes: [TicketInboxRef] = []
    @State private var sending = false
    @State private var request = NewTicketRequest()
    @State private var toast: ToastMessage?

    var body: some View {
        Form {
            Section {
                TextField("native.tickets.subject", text: $subject)
                    .accessibilityIdentifier("new-ticket-subject")
            }
            Section("native.tickets.contact") {
                TextField("native.tickets.contactEmail", text: $contactEmail)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .accessibilityIdentifier("new-ticket-email")
                TextField("native.tickets.contactName", text: $contactName)
                    .accessibilityIdentifier("new-ticket-name")
            }
            Section {
                Picker("tickets.priority", selection: $priority) {
                    ForEach(TicketLabels.priorities, id: \.self) { Text(TicketLabels.priority($0)).tag($0) }
                }
                .accessibilityIdentifier("new-ticket-priority")
                if !inboxes.isEmpty {
                    Picker("native.tickets.inbox", selection: $inboxId) {
                        ForEach(inboxes) { Text($0.name).tag($0.id) }
                    }
                    .accessibilityIdentifier("new-ticket-inbox")
                }
            }
            Section("native.tickets.firstMessage") {
                TextField("native.tickets.firstMessage", text: $message, axis: .vertical)
                    .lineLimit(4...12)
                    .accessibilityIdentifier("new-ticket-message")
            }
        }
        .navigationTitle("native.tickets.newTicket")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if sending {
                    ProgressView()
                } else {
                    Button("native.tickets.create") { Task { await create() } }
                        .disabled(subject.trimmingCharacters(in: .whitespaces).isEmpty)
                        .accessibilityIdentifier("new-ticket-create")
                }
            }
        }
        .toast($toast)
        .task {
            guard inboxes.isEmpty, let client = app.client?.tickets else { return }
            inboxes = (try? await client.fetchInboxes()) ?? []
            inboxId = inboxes.first { $0.isDefaultForCreate }?.id ?? inboxes.first?.id ?? ""
        }
        .accessibilityIdentifier("new-ticket")
    }

    private func create() async {
        guard !sending, let client = app.client?.tickets else { return }
        sending = true
        defer { sending = false }
        func clean(_ s: String) -> String? {
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return t.isEmpty ? nil : t
        }
        do {
            let (outcome, ticketId) = try await request.create(
                client, subject: subject.trimmingCharacters(in: .whitespacesAndNewlines), contactEmail: clean(contactEmail),
                contactName: clean(contactName), priority: priority, inboxId: clean(inboxId), message: clean(message))
            switch outcome {
            case .pending:
                toast = ToastMessage(text: String(localized: "native.tickets.submittedForApproval"), systemImage: "checkmark.seal")
            case .done:
                var path = app.path(for: app.selectedTab)
                if path.last == .newTicket { path.removeLast() }
                if let ticketId { path.append(.ticket(id: ticketId)) }
                app.setPath(path, for: app.selectedTab)
            }
        } catch {
            toast = ToastMessage(text: TicketsInboxModel.message(error, fallback: "native.tickets.createFailed"), systemImage: "exclamationmark.triangle")
        }
    }
}

/// New ticket's create, with its idempotency key kept per content until an answer arrives
/// (the core's RequestKeys): Create pressed again after a lost answer, or while the first is
/// still running (409 `idempotency_in_flight`), reuses it, so one ticket is made; after an
/// answer, or a refusal that freed the key, the next press is a new request.
@MainActor
final class NewTicketRequest {
    private let keys = RequestKeys()
    private static let action = "create"

    func create(
        _ client: TicketsClient, subject: String, contactEmail: String?, contactName: String?, priority: String?, inboxId: String?,
        message: String?
    ) async throws(CoreFailure) -> (TicketWriteOutcome, ticketId: String?) {
        let payload = [subject, contactEmail ?? "", contactName ?? "", priority ?? "", inboxId ?? "", message ?? ""].joined(separator: "\u{0}")
        let key = keys.key(action: Self.action, payload: payload)
        do {
            let answer = try await client.create(
                subject: subject, contactEmail: contactEmail, contactName: contactName, priority: priority, inboxId: inboxId, message: message, key: key)
            keys.answered(action: Self.action)
            return answer
        } catch {
            keys.failed(Self.action, error)
            throw error
        }
    }
}
