// SPDX-License-Identifier: FSL-1.1-ALv2
@preconcurrency import LiaisonCore
import QuickLook
import SwiftUI
import UIKit

/// One ticket (charter `app-tab:tickets:ticket`).
struct TicketScreen: View {
    let app: AppModel
    let ticketId: String
    @State private var model: TicketModel?

    var body: some View {
        Group {
            if let model {
                TicketContent(app: app, model: model)
            } else {
                ProgressView().accessibilityIdentifier("ticket-loading")
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .task {
            guard model == nil, let client = app.client else { return }
            let made = TicketModel(client: client.tickets, ticketId: ticketId)
            model = made
            await made.start()
        }
        .onDisappear { model?.stop() }
    }
}

/// What the ticket screen presents over itself.
private enum TicketSheet: Identifiable {
    case compose(TicketModel.ComposeMode)
    case more
    case assign
    case status
    case priority
    case category
    case close
    case nudge
    case merge
    case move
    case convert
    case threadMap
    case editNote(TicketMessageItem)

    var id: String {
        switch self {
        case .compose(let mode): "compose-\(mode.rawValue)"
        case .editNote(let m): "edit-\(m.id)"
        default: String(describing: self)
        }
    }
}

private struct TicketContent: View {
    let app: AppModel
    @Bindable var model: TicketModel
    @State private var sheet: TicketSheet?
    @State private var previewURL: URL?
    @State private var confirmDelete: TicketMessageItem?
    @State private var opening: String?
    @State private var showReaders = false
    /// The message the thread map asked to show (the stream scrolls to it).
    @State private var jumpTo: String?

    var body: some View {
        content
            // The subject names the screen; the ticket's key sits under it (#14).
            .navigationTitle(model.info.map { TicketMetaStrip.subject($0) } ?? "")
            .navigationSubtitle(model.info.map { "#\($0.row.handle)" } ?? "")
            .toolbar {
                if model.info != nil, ThreadMap.shared.available(messages: Int32(model.messages.count)) {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { sheet = .threadMap } label: {
                            Label("kernel.threadMap.open", systemImage: "list.bullet")
                        }
                        .accessibilityIdentifier("ticket-thread-map")
                    }
                }
                if model.info != nil {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { sheet = .more } label: {
                            Label("native.tickets.ticketActions", systemImage: "ellipsis.circle")
                        }
                        .accessibilityIdentifier("ticket-actions")
                    }
                }
            }
            .toast($model.toast)
            .sheet(item: $sheet) { sheetView($0) }
            .quickLookPreview($previewURL)
            .alert("native.tickets.deleteNoteTitle", isPresented: deleteBinding, presenting: confirmDelete) { note in
                Button("native.tickets.cancel", role: .cancel) {}
                Button("native.tickets.delete", role: .destructive) { Task { await model.deleteNote(note) } }
                    .accessibilityIdentifier("note-delete-confirm")
            }
    }

    private var deleteBinding: Binding<Bool> {
        Binding(get: { confirmDelete != nil }, set: { if !$0 { confirmDelete = nil } })
    }

    @ViewBuilder
    private var content: some View {
        switch model.state {
        case .loading where model.detail == nil:
            ProgressView().accessibilityIdentifier("ticket-loading")
        case .unavailable:
            EmptyState(title: "native.tickets.cantOpen", systemImage: "lock", message: "native.tickets.cantOpenHint", id: "ticket-unavailable")
        case .failed(let failure) where model.detail == nil:
            if failure == .offline {
                EmptyState(title: "native.tickets.offlineTitle", systemImage: "icloud.slash", message: "native.tickets.offlineMessage", id: "ticket-offline")
            } else {
                ErrorState(title: "native.tickets.ticketLoadFailed", id: "ticket-error") { Task { await model.reload() } }
            }
        default:
            stream
        }
    }

    // ---- the stream ----------------------------------------------------------------------

    private var stream: some View {
        ScrollViewReader { proxy in
            // The header (subject, chips, people, the summary as one row), then the conversation;
            // the apps' panels fold into one row after it (D35 #7).
            List {
                if let info = model.info {
                    Section {
                        TicketMetaStrip(info: info)
                        summaryRow(info)
                    }
                }
                Section {
                    if model.detail?.olderCursor != nil {
                        Button {
                            Task { await model.loadOlder() }
                        } label: {
                            HStack {
                                Text(model.olderFailed ? "native.tickets.streamLoadFailed" : "native.tickets.loadMore")
                                if model.loadingOlder { Spacer(); ProgressView() }
                            }
                        }
                        .accessibilityIdentifier("ticket-load-more")
                    }
                    ForEach(model.messages) { message in
                        TicketMessageCard(
                            message: message,
                            canEdit: model.canEditNote(message),
                            opening: opening,
                            onOpen: { file in open(file) },
                            onShare: { file in Task { await share(file) } },
                            onPrint: { file in Task { await printFile(file) } },
                            onEdit: { sheet = .editNote(message) },
                            onDelete: { confirmDelete = message })
                            .id(message.id)
                    }
                } footer: {
                    if let info = model.info { readReceipts(info) }
                }
                // A draft is a card of its own: its own Section, never a card stacked under the
                // conversation's rounded group (two corners one over the other).
                if let drafts = model.detail?.pendingDrafts, !drafts.isEmpty {
                    Section {
                        ForEach(drafts) { draft in
                            draftCard(draft).id("draft-\(draft.approvalId)")
                        }
                    }
                }
                AddOnSlotCards(slot: "ticket:detail:panel", entityId: model.ticketId, hostKey: "ticketId", collapsed: true)
            }
            .listStyle(.insetGrouped)
            .refreshable { await model.reload() }
            .onChange(of: jumpTo) { _, id in
                guard let id else { return }
                withAnimation { proxy.scrollTo(id, anchor: .top) }
                jumpTo = nil
            }
            .onChange(of: model.detail?.pendingDrafts.first?.approvalId, initial: true) { _, first in
                // A pending agent draft is scrolled to on open, its foot (the Approve / Edit /
                // Deny row) just above the action bar: a draft taller than the screen centred
                // would leave its buttons under the bar (F127). The list places rows it has not
                // drawn at estimated heights, far off with large text: the first scroll lands
                // short, so it is repeated once the rows above the draft are laid out.
                guard let first else { return }
                proxy.scrollTo("draft-\(first)", anchor: .bottom)
                Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(300))
                    withAnimation { proxy.scrollTo("draft-\(first)", anchor: .bottom) }
                }
            }
            .addOnSlot("ticket:detail:panel")
            .accessibilityIdentifier("ticket-stream")
            // The bar insets the list itself, so scrolled to the end the last card's buttons
            // (an agent draft's Approve / Edit / Deny) always clear it, iPhone and iPad (F127).
            .safeAreaInset(edge: .bottom, spacing: 0) { actionBar }
        }
    }

    private func draftCard(_ draft: TicketPendingDraft) -> some View {
        let who = draft.agentName.map(DisplayName.of) ?? draft.requestedBy ?? String(localized: "kernel.agent")
        return ApprovalCard(
            id: "ticket-draft-\(draft.approvalId)",
            title: String(format: String(localized: "native.tickets.draftFrom"), who),
            summary: draft.text,
            isBusy: model.deciding == draft.approvalId,
            onApprove: { Task { await model.approve(draft) } },
            onDeny: { Task { await model.deny(draft) } },
            onEdit: { app.push(.approval(id: draft.approvalId), on: app.selectedTab) })
            .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 8, trailing: 0))
            .listRowBackground(Color.clear)
    }

    /// The summary inside the header: one "Summarise" row until there is one (no card saying
    /// there is none), then its text with Regenerate; a failure says so with Retry.
    @ViewBuilder
    private func summaryRow(_ info: TicketInfo) -> some View {
        let canRun = model.abilities.canWrite || model.abilities.canReply
        if model.summaryFailed || info.summaryStatus == "failed" {
            HStack(spacing: 8) {
                Label("tickets.failedToGenerateSummary", systemImage: "exclamationmark.triangle")
                    .foregroundStyle(.secondary)
                Spacer(minLength: 8)
                if model.summaryBusy {
                    ProgressView()
                } else if canRun {
                    Button("native.kit.retry") { Task { await model.generateSummary() } }
                        .buttonStyle(.borderless)
                        .accessibilityIdentifier("ticket-summary-retry")
                }
            }
            .font(.subheadline)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("ticket-summary")
        } else if let text = info.summaryText, !text.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Label("tickets.summary", systemImage: "sparkles")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Spacer()
                    if model.summaryBusy {
                        ProgressView()
                    } else if canRun {
                        Button("native.tickets.regenerate") { Task { await model.generateSummary() } }
                            .font(.subheadline)
                            .buttonStyle(.borderless)
                            .accessibilityIdentifier("ticket-summary-generate")
                    }
                }
                Text(text).fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("ticket-summary")
        } else if canRun {
            Button {
                Task { await model.generateSummary() }
            } label: {
                HStack {
                    Label("native.tickets.summarise", systemImage: "sparkles")
                    Spacer()
                    if model.summaryBusy { ProgressView() }
                }
            }
            .disabled(model.summaryBusy)
            .accessibilityIdentifier("ticket-summary-generate")
        }
    }

    @ViewBuilder
    private func readReceipts(_ info: TicketInfo) -> some View {
        Group {
            if info.readByCount > 0 {
                VStack(alignment: .leading, spacing: 2) {
                    Text(String(format: String(localized: "native.tickets.readByCount"), "\(info.readByCount)"))
                    ForEach(info.readers, id: \.self) { reader in
                        Text(reader.readAt.map { "\(reader.name) · \($0.formatted(.relative(presentation: .named)))" } ?? reader.name)
                    }
                }
            } else {
                Text("tickets.notYetReadByAnotherAgent")
            }
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        .accessibilityIdentifier("ticket-read-receipts")
    }

    // ---- the action bar ------------------------------------------------------------------

    @ViewBuilder
    private var actionBar: some View {
        if let info = model.info {
            VStack(spacing: 6) {
                if model.awaitingSecondApprover {
                    Text("tickets.awaitingSecondApprover")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 16)
                        .accessibilityIdentifier("ticket-second-approver")
                }
                GlassEffectContainer(spacing: 8) {
                    // The labels on one line when they fit; otherwise (large text in a narrow
                    // column, an iPad's detail beside its list) the icons, named for VoiceOver,
                    // rather than labels broken one letter per line over the stream.
                    ViewThatFits(in: .horizontal) {
                        actionButtons(info)
                        actionButtons(info).labelStyle(.iconOnly)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 6)
            }
        }
    }

    private func actionButtons(_ info: TicketInfo) -> some View {
        HStack(spacing: 8) {
            if model.abilities.canWrite {
                SecondaryButton(title: "tickets.internalNote", systemImage: "note.text", id: "ticket-note") { sheet = .compose(.note) }
            }
            if model.abilities.canReply, info.row.status != "closed" || model.abilities.canWrite {
                PrimaryButton(title: "tickets.reply", systemImage: "arrowshape.turn.up.left", id: "ticket-reply") { sheet = .compose(.reply) }
            }
            SecondaryButton(title: "native.tickets.more", systemImage: "ellipsis", id: "ticket-more") { sheet = .more }
        }
    }

    // ---- sheets ----------------------------------------------------------------------------

    @ViewBuilder
    private func sheetView(_ sheet: TicketSheet) -> some View {
        switch sheet {
        case .compose(let mode):
            if let chat = app.client?.chat {
                TicketComposerSheet(model: model, chat: chat, initialMode: mode)
            }
        case .threadMap:
            TicketThreadMapSheet(messages: model.messages) { id in
                self.sheet = nil
                Task {
                    try? await Task.sleep(for: .milliseconds(350))
                    jumpTo = id
                }
            }
        case .more:
            TicketMoreSheet(model: model) { next in
                // The next sheet opens once this one is gone.
                Task {
                    try? await Task.sleep(for: .milliseconds(450))
                    self.sheet = next
                }
            } openCustomer: { contactId in
                app.push(.attentionEntity(app: "kernel", entityType: "contact", entityId: contactId, threadId: nil, messageId: nil), on: app.selectedTab)
            }
        case .assign:
            TicketAssignSheet(members: model.members, meId: model.meId) { id in Task { await model.assign(to: id) } }
        case .status:
            TicketChoiceSheet(
                title: "native.tickets.status", options: TicketLabels.statuses.filter { $0 != "closed" }.map { ($0, TicketLabels.status($0)) },
                current: model.info?.row.status, id: "ticket-status-sheet"
            ) { value in Task { await model.setStatus(value) } }
        case .priority:
            TicketChoiceSheet(
                title: "tickets.priority", options: TicketLabels.priorities.map { ($0, TicketLabels.priority($0)) },
                current: model.info?.row.priority, id: "ticket-priority-sheet"
            ) { value in Task { await model.setPriority(value) } }
        case .category:
            TicketChoiceSheet(
                title: "tickets.category",
                options: [("", String(localized: "tickets.noCategory"))] + model.categories.map { ($0.id, $0.parentId == nil ? $0.name : "   \($0.name)") },
                current: model.info?.categoryId ?? "", id: "ticket-category-sheet"
            ) { value in Task { await model.setCategory(value.isEmpty ? nil : value) } }
        case .close:
            TicketCloseSheet(count: 1) { reason, reply in Task { await model.close(reason: reason, finalReply: reply) } }
        case .nudge:
            TicketTextSheet(
                title: "tickets.nudgeCustomer", label: "native.tickets.nudgeMessage", action: "tickets.sendNudge",
                initial: String(localized: "tickets.nudgeDefaultMessage"), id: "ticket-nudge"
            ) { text in Task { await model.nudge(text: text) } }
        case .merge:
            TicketTextSheet(
                title: "tickets.mergeTickets", label: "native.tickets.mergeInto", action: "tickets.merge", multiline: false, id: "ticket-merge"
            ) { text in Task { await model.merge(into: text) } }
        case .move:
            TicketChoiceSheet(
                title: "native.tickets.moveToInbox", options: model.inboxes.map { ($0.id, $0.name) },
                current: model.info?.row.inboxId, id: "ticket-move-sheet"
            ) { value in
                if let inbox = model.inboxes.first(where: { $0.id == value }) { Task { await model.move(to: inbox) } }
            }
        case .convert:
            TicketConvertSheet(model: model)
        case .editNote(let note):
            TicketTextSheet(title: "native.tickets.editNote", label: "tickets.internalNote", action: "native.tickets.save", initial: note.body, id: "note-edit") { text in
                Task { await model.editNote(note, text: text) }
            }
        }
    }

    // ---- attachments -----------------------------------------------------------------------

    private func open(_ file: TicketFile) {
        Task {
            opening = file.id
            defer { opening = nil }
            do {
                previewURL = try await model.client.download(file)
            } catch {
                model.toast = ToastMessage(text: TicketsInboxModel.message(error as? CoreFailure ?? .server, fallback: "native.tickets.downloadFailed"), systemImage: "exclamationmark.triangle")
            }
        }
    }

    private func share(_ file: TicketFile) async {
        opening = file.id
        defer { opening = nil }
        guard let url = try? await model.client.download(file) else {
            model.toast = ToastMessage(text: String(localized: "native.tickets.downloadFailed"), systemImage: "exclamationmark.triangle")
            return
        }
        SystemSheets.share(url)
    }

    private func printFile(_ file: TicketFile) async {
        opening = file.id
        defer { opening = nil }
        guard let url = try? await model.client.download(file) else {
            model.toast = ToastMessage(text: String(localized: "native.tickets.downloadFailed"), systemImage: "exclamationmark.triangle")
            return
        }
        SystemSheets.print(url, name: file.filename)
    }
}

/// The system share sheet and print panel, presented over the key window.
@MainActor
enum SystemSheets {
    static func share(_ url: URL) {
        guard let top = topController() else { return }
        let controller = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        controller.popoverPresentationController?.sourceView = top.view
        controller.popoverPresentationController?.sourceRect = CGRect(x: top.view.bounds.midX, y: top.view.bounds.midY, width: 1, height: 1)
        top.present(controller, animated: true)
    }

    static func print(_ url: URL, name: String) {
        let controller = UIPrintInteractionController.shared
        let info = UIPrintInfo.printInfo()
        info.jobName = name
        info.outputType = .general
        controller.printInfo = info
        controller.printingItem = url
        controller.present(animated: true)
    }

    static func topController() -> UIViewController? {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive }
        var top = scene?.keyWindow?.rootViewController
        while let presented = top?.presentedViewController { top = presented }
        return top
    }
}

/// The ticket's header: the subject, one row of chips (SLA, status dot, priority glyph,
/// category), the requester and assignee as small avatar chips, the follow-up.
struct TicketMetaStrip: View {
    let info: TicketInfo

    static func subject(_ info: TicketInfo) -> String {
        info.row.subject.isEmpty ? String(localized: "native.tickets.noSubject") : info.row.subject
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(Self.subject(info))
                .font(.title2.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("ticket-subject")
            WrapLayout(spacing: 6, lineSpacing: 6) { pills }
            WrapLayout(spacing: 6, lineSpacing: 6) { people }
            if let followup = info.followupAt {
                Label(followup.formatted(date: .abbreviated, time: .shortened), systemImage: "alarm")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("ticket-followup")
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("ticket-meta")
    }

    @ViewBuilder
    private var pills: some View {
        switch info.row.sla {
        case .breached: Pill(text: String(localized: "native.tickets.slaBreached"), tone: LiaisonColor.ticketPriority("urgent"))
        case .atRisk: Pill(text: String(localized: "native.tickets.slaRisk"), tone: LiaisonColor.ticketPriority("high"))
        case .none: EmptyView()
        }
        Pill(text: TicketLabels.status(info.row.status), dot: LiaisonColor.ticketStatus(info.row.status))
        Pill(
            text: TicketLabels.priority(info.row.priority), tone: LiaisonColor.ticketPriority(info.row.priority),
            glyph: BrandColours.shared.TICKET_PRIORITY_GLYPH[info.row.priority]
        )
        if let category = info.row.categoryName { Pill(text: category) }
    }

    @ViewBuilder
    private var people: some View {
        if let party = info.row.party {
            TicketPersonChip(
                name: party, seed: info.contactId,
                label: String(format: String(localized: "native.tickets.requesterLabel"), party), id: "ticket-requester")
        }
        if let assignee = info.row.assigneeName {
            TicketPersonChip(
                name: assignee, seed: info.row.assignedTo,
                label: String(format: String(localized: "native.tickets.assigneeLabel"), assignee), id: "ticket-assignee")
        } else {
            Pill(text: String(localized: "tickets.unassigned"))
                .accessibilityIdentifier("ticket-assignee")
        }
    }
}

/// A person on the ticket as a small chip: their avatar and name (the requester, the assignee).
struct TicketPersonChip: View {
    let name: String
    var seed: String?
    /// What VoiceOver reads: the role and the name ("Assignee: Lin Park").
    let label: String
    let id: String

    var body: some View {
        HStack(spacing: 6) {
            Avatar(name: name, seed: seed, baseSize: 18)
            Text(verbatim: name).lineLimit(1)
        }
        .font(.caption.weight(.medium))
        .padding(.leading, 3)
        .padding(.trailing, 8)
        .padding(.vertical, 3)
        .background(LiaisonColor.wellBackground, in: Capsule())
        .foregroundStyle(.primary)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: label))
        .accessibilityIdentifier(id)
    }
}

/// One message of the stream: its kind, author, time, To/Cc, body (quoted part collapsed),
/// attachments, and the sender check of inbound mail.
struct TicketMessageCard: View {
    let message: TicketMessageItem
    let canEdit: Bool
    var opening: String?
    let onOpen: (TicketFile) -> Void
    let onShare: (TicketFile) -> Void
    let onPrint: (TicketFile) -> Void
    let onEdit: () -> Void
    let onDelete: () -> Void
    @State private var showQuoted = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Avatar(name: message.author.display, isAgent: message.author.isAgent, baseSize: 28)
                VStack(alignment: .leading, spacing: 2) {
                    Text(authorLine)
                        .font(.subheadline.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("ticket-message-\(message.id)-author")
                    Text(kindLine)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    if let approverLine {
                        Text(approverLine)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier("ticket-message-\(message.id)-approver")
                    }
                }
                Spacer(minLength: 0)
                if canEdit {
                    Menu {
                        Button("native.tickets.edit", systemImage: "pencil", action: onEdit)
                            .accessibilityIdentifier("ticket-message-\(message.id)-edit")
                        Button("native.tickets.delete", systemImage: "trash", role: .destructive, action: onDelete)
                            .accessibilityIdentifier("ticket-message-\(message.id)-delete")
                    } label: {
                        Image(systemName: "ellipsis").frame(width: 32, height: 32)
                    }
                    .accessibilityLabel(Text("native.tickets.noteActions"))
                    .accessibilityIdentifier("ticket-message-\(message.id)-menu")
                }
            }
            if !message.to.isEmpty {
                Text(String(format: String(localized: "native.tickets.toLine"), message.to.joined(separator: ", ")))
                    .font(.caption).foregroundStyle(.secondary)
            }
            if !message.cc.isEmpty {
                Text(String(format: String(localized: "native.tickets.ccLine"), message.cc.joined(separator: ", ")))
                    .font(.caption).foregroundStyle(.secondary)
            }
            if message.kind == .inbound, let auth = message.senderAuth, auth != "pass", auth != "verified" {
                Label(
                    auth == "fail" || auth == "failed" ? "native.tickets.senderFailed" : "native.tickets.senderUnverified",
                    systemImage: "exclamationmark.shield"
                )
                .font(.caption)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier("ticket-message-\(message.id)-sender-check")
            }
            if !message.body.isEmpty {
                Text(message.body)
                    .font(.body)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let quoted = message.quoted {
                Button(showQuoted ? "native.tickets.hideQuoted" : "native.tickets.showQuoted") { showQuoted.toggle() }
                    .font(.caption)
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier("ticket-message-\(message.id)-quoted")
                if showQuoted {
                    Text(quoted).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
            ForEach(message.attachments) { file in
                attachmentRow(file)
            }
        }
        .padding(.vertical, 4)
        .listRowBackground(message.isNote ? LiaisonColor.accentWash : LiaisonColor.cardBackground)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("ticket-message-\(message.id)")
    }

    private var authorLine: String { message.author.display }

    /// "Approved by {name}" when the approver is not the author (an agent's or a gated send).
    private var approverLine: String? {
        guard let approver = message.approverName, approver != message.author.display else { return nil }
        return String(format: String(localized: "native.tickets.approvedBy"), approver)
    }

    private var kindLine: String {
        let kind: String =
            switch message.kind {
            case .inbound: String(localized: "native.tickets.fromCustomer")
            case .outbound: String(localized: "native.tickets.sentToCustomer")
            case .pending: String(localized: "native.tickets.notDeliveredYet")
            case .note: String(localized: "tickets.internalNote")
            }
        guard let at = message.at else { return kind }
        return "\(kind) · \(at.formatted(date: .abbreviated, time: .shortened))"
    }

    private func attachmentRow(_ file: TicketFile) -> some View {
        HStack(spacing: 10) {
            Image(systemName: file.isImage ? "photo" : "doc")
                .foregroundStyle(LiaisonColor.accent)
            VStack(alignment: .leading) {
                Text(file.filename).font(.subheadline).lineLimit(2)
                Text(ByteCountFormatter.string(fromByteCount: file.sizeBytes, countStyle: .file))
                    .font(.caption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            if opening == file.id { ProgressView() }
            Menu {
                Button("native.tickets.preview", systemImage: "eye") { onOpen(file) }
                    .accessibilityIdentifier("attachment-\(file.id)-preview")
                Button("native.tickets.share", systemImage: "square.and.arrow.up") { onShare(file) }
                    .accessibilityIdentifier("attachment-\(file.id)-share")
                Button("native.tickets.print", systemImage: "printer") { onPrint(file) }
                    .accessibilityIdentifier("attachment-\(file.id)-print")
            } label: {
                Image(systemName: "ellipsis.circle").frame(width: 32, height: 32)
            } primaryAction: {
                onOpen(file)
            }
            .accessibilityLabel(Text(file.filename))
            .accessibilityIdentifier("attachment-\(file.id)")
        }
        .padding(8)
        .background(LiaisonColor.wellBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous))
    }
}

/// The More sheet: every action the person's scopes allow.
private struct TicketMoreSheet: View {
    let model: TicketModel
    let then: (TicketSheet) -> Void
    let openCustomer: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if let contactId = model.info?.contactId {
                    Button("native.tickets.customer", systemImage: "person.text.rectangle") {
                        dismiss()
                        openCustomer(contactId)
                    }
                    .accessibilityIdentifier("more-customer")
                }
                if model.abilities.canWrite {
                    Section {
                        Button("native.tickets.assign", systemImage: "person.crop.circle.badge.plus") { go(.assign) }
                            .accessibilityIdentifier("more-assign")
                        if !model.isClosed {
                            Button("native.tickets.status", systemImage: "circle.dotted") { go(.status) }
                                .accessibilityIdentifier("more-status")
                        }
                        Button("tickets.priority", systemImage: "flag") { go(.priority) }
                            .accessibilityIdentifier("more-priority")
                        Button("tickets.category", systemImage: "folder") { go(.category) }
                            .accessibilityIdentifier("more-category")
                    }
                    Section("tickets.followUp") {
                        Button("tickets.followupTomorrow") { act { await model.setFollowup(.tomorrow) } }
                            .accessibilityIdentifier("more-followup-tomorrow")
                        Button("tickets.followupIn3Days") { act { await model.setFollowup(.inThreeDays) } }
                            .accessibilityIdentifier("more-followup-3days")
                        Button("tickets.followupNextWeek") { act { await model.setFollowup(.nextWeek) } }
                            .accessibilityIdentifier("more-followup-week")
                        if model.info?.followupAt != nil {
                            Button("tickets.clearFollowUp") { act { await model.setFollowup(nil) } }
                                .accessibilityIdentifier("more-followup-clear")
                        }
                    }
                }
                Section {
                    if let handle = model.info?.row.handle, let link = shareLink(handle) {
                        ShareLink(item: link) { Label("native.tickets.share", systemImage: "square.and.arrow.up") }
                            .accessibilityIdentifier("more-share")
                    }
                    if model.abilities.canReply, !model.isClosed {
                        Button("tickets.sendNudge", systemImage: "bell") { go(.nudge) }
                            .accessibilityIdentifier("more-nudge")
                    }
                    if model.abilities.canWrite {
                        Button("tickets.convertToMail", systemImage: "envelope") { go(.convert) }
                            .accessibilityIdentifier("more-convert")
                        Button("tickets.merge", systemImage: "arrow.triangle.merge") { go(.merge) }
                            .accessibilityIdentifier("more-merge")
                        Button("native.tickets.moveToInbox", systemImage: "tray.and.arrow.down") { go(.move) }
                            .accessibilityIdentifier("more-move")
                    }
                }
                // Reopen needs tickets:tickets:write (the tool's scope), Close tickets:tickets:close.
                if model.isClosed, model.abilities.canWrite {
                    Section {
                        Button("native.tickets.reopenTicket", systemImage: "arrow.uturn.backward") { act { await model.reopen() } }
                            .accessibilityIdentifier("more-reopen")
                    }
                } else if !model.isClosed, model.abilities.canClose {
                    Section {
                        Button("native.tickets.closeTicketEllipsis", systemImage: "checkmark.circle") { go(.close) }
                            .accessibilityIdentifier("more-close")
                    }
                }
            }
            .navigationTitle("native.tickets.ticketActions")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("native.tickets.done") { dismiss() }.accessibilityIdentifier("more-done")
                }
            }
        }
        .accessibilityIdentifier("ticket-more-sheet")
    }

    private func shareLink(_ handle: String) -> URL? {
        guard let origin = model.client.serverOrigin else { return nil }
        return URL(string: "\(origin)/tickets/\(handle)")
    }

    private func go(_ next: TicketSheet) {
        dismiss()
        then(next)
    }

    private func act(_ run: @escaping () async -> Void) {
        dismiss()
        Task { await run() }
    }
}

/// Convert to Mail: the person's own mail accounts.
private struct TicketConvertSheet: View {
    let model: TicketModel
    @Environment(\.dismiss) private var dismiss
    @State private var accounts: [TicketInboxRef]?

    var body: some View {
        NavigationStack {
            List {
                if let accounts {
                    if accounts.isEmpty {
                        Text("tickets.connectAPersonalMailAccountBefore")
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier("convert-no-account")
                    }
                    ForEach(accounts) { account in
                        Button(account.name) {
                            Task { await model.convertToMail(accountId: account.id) }
                            dismiss()
                        }
                        .accessibilityIdentifier("convert-\(account.id)")
                    }
                } else {
                    ProgressView()
                }
            }
            .navigationTitle("tickets.convertToMail")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("native.tickets.cancel") { dismiss() }.accessibilityIdentifier("convert-cancel")
                }
            }
        }
        .task { accounts = (try? await model.client.fetchMailAccounts()) ?? [] }
        .accessibilityIdentifier("convert-sheet")
    }
}

/// The thread map of a long conversation (web ThreadMapDrawer): "This conversation", how many
/// messages from when to when, one row per message (who, a note tag, the day, its first line);
/// a row jumps to its message.
struct TicketThreadMapSheet: View {
    let messages: [TicketMessageItem]
    let jump: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    private static func day(_ date: Date?) -> String {
        date.map { $0.formatted(.dateTime.day().month(.abbreviated)) } ?? ""
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(messages) { message in
                        Button { jump(message.id) } label: { row(message) }
                            .accessibilityIdentifier("thread-map-row-\(message.id)")
                    }
                } header: {
                    Text(verbatim: String(
                        format: String(localized: "kernel.threadMap.drawerSummary"),
                        "\(messages.count)", Self.day(messages.first?.at), Self.day(messages.last?.at)))
                        .accessibilityIdentifier("thread-map-summary")
                }
            }
            .navigationTitle("kernel.threadMap.drawerTitle")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("native.tickets.cancel") { dismiss() }
                }
            }
        }
        .accessibilityIdentifier("thread-map")
    }

    private func row(_ message: TicketMessageItem) -> some View {
        HStack(alignment: .top, spacing: 10) {
            RoundedRectangle(cornerRadius: 2)
                .fill(message.kind == .note ? Color.orange : message.kind == .inbound ? Color.secondary : Color.accentColor)
                .frame(width: 4)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline) { header(message) }
                    VStack(alignment: .leading) { header(message) }
                }
                Text(ThreadMap.shared.firstLine(text: message.body))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
        }
        .foregroundStyle(.primary)
    }

    @ViewBuilder
    private func header(_ message: TicketMessageItem) -> some View {
        Text(message.author.display).font(.subheadline.weight(.semibold))
        if message.kind == .note {
            Text("kernel.threadMap.noteTag").font(.caption).foregroundStyle(.secondary)
        }
        Spacer(minLength: 4)
        Text(Self.day(message.at)).font(.caption).foregroundStyle(.secondary)
    }
}
