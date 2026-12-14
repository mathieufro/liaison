// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// The tickets inbox (charter `app-tab:tickets:inbox`).
struct TicketsInboxScreen: View {
    let app: AppModel
    @State private var model: TicketsInboxModel?

    var body: some View {
        Group {
            if let model {
                TicketsInboxList(app: app, model: model)
            } else {
                ProgressView().accessibilityIdentifier("tickets-loading")
            }
        }
        .navigationTitle("native.tickets.title")
        .task {
            guard model == nil, let client = app.client else { return }
            let made = TicketsInboxModel(client: client.tickets)
            model = made
            await made.start()
        }
        .onDisappear { model?.stop() }
    }
}

/// A sheet the inbox shows (assign, close, priority, audience, move, merge).
private enum InboxSheet: Identifiable {
    case navigator
    case assign([String])
    case close([String])
    case priority([String])
    case audience([String])
    case move([String])
    case merge([String])

    var id: String {
        switch self {
        case .navigator: "navigator"
        case .assign(let ids): "assign-\(ids.joined())"
        case .close(let ids): "close-\(ids.joined())"
        case .priority(let ids): "priority-\(ids.joined())"
        case .move(let ids): "move-\(ids.joined())"
        case .audience(let ids): "audience-\(ids.joined())"
        case .merge(let ids): "merge-\(ids.joined())"
        }
    }
}

private struct TicketsInboxList: View {
    let app: AppModel
    @Bindable var model: TicketsInboxModel
    @State private var sheet: InboxSheet?
    @Environment(\.inListColumn) private var inListColumn

    var body: some View {
        List {
            if !model.selecting {
                Section {
                    chips
                        .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
                        .listRowBackground(Color.clear)
                }
            }
            if model.query.isSearch {
                Section {
                    Text("tickets.searchAllScopeHint")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("tickets-search-hint")
                }
            }
            Section {
                ForEach(model.rows) { row in
                    rowView(row)
                        .onAppear {
                            if row.id == model.rows.last?.id { Task { await model.loadMore() } }
                        }
                }
                if model.loadingMore {
                    ProgressView().frame(maxWidth: .infinity).accessibilityIdentifier("tickets-more")
                }
            }
        }
        .listStyle(.insetGrouped)
        .animation(.default, value: model.rows.map(\.id))
        // On the list itself: set on the whole screen, it replaced the bulk bar's own ids.
        .accessibilityIdentifier("tickets-list")
        .overlay { placeholder }
        .searchable(text: $model.searchText, prompt: Text("tickets.searchTickets"))
        .onSubmit(of: .search) { Task { await model.submitSearch() } }
        .refreshable {
            await model.reload()
            await model.refreshCounts()
        }
        .toolbar { toolbar }
        .safeAreaInset(edge: .bottom) { selectionBar }
        .toast($model.toast)
        .sheet(item: $sheet) { sheet in
            sheetView(sheet)
        }
        .navigationTitle(model.scopeTitle.map { Text($0) } ?? Text("native.tickets.title"))
    }

    // ---- chips -------------------------------------------------------------------------

    private var chips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(TicketView.allCases, id: \.self) { view in
                    let selected = model.query.view == view && model.query.inboxId == nil && model.query.categoryId == nil && !model.query.isSearch
                    Button {
                        Task { await model.select(view: view) }
                    } label: {
                        HStack(spacing: 6) {
                            Text(LocalizedStringKey(view.titleKey))
                            if let count = model.counts[view] {
                                Text(count, format: .number)
                                    .monospacedDigit()
                                    .foregroundStyle(selected ? LiaisonColor.onAccent : .secondary)
                            }
                        }
                        .font(.subheadline.weight(selected ? .semibold : .regular))
                        .padding(.horizontal, 12)
                        .padding(.vertical, 7)
                        .background(selected ? LiaisonColor.accent : LiaisonColor.wellBackground, in: Capsule())
                        .foregroundStyle(selected ? LiaisonColor.onAccent : .primary)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .accessibilityIdentifier("tickets-chip-\(view.rawValue)")
                }
            }
            .padding(.horizontal, 16)
        }
        .accessibilityIdentifier("tickets-chips")
    }

    // ---- rows --------------------------------------------------------------------------

    @ViewBuilder
    private func rowView(_ row: TicketRow) -> some View {
        let content = TicketRowView(row: row, inboxName: model.inboxes.first { $0.id == row.inboxId }?.name, selecting: model.selecting, selected: model.selection.contains(row.id))
        Group {
            if model.selecting {
                Button { model.toggle(row.id) } label: { content }
                    .buttonStyle(.plain)
            } else {
                NavigationLink(value: AppDestination.ticket(id: row.id)) { content }
            }
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if model.abilities.canClose, row.status != "closed" {
                Button { sheet = .close([row.id]) } label: { Label("native.tickets.close", systemImage: "checkmark.circle") }
                    .tint(LiaisonColor.accent)
                    .accessibilityIdentifier("ticket-\(row.id)-swipe-close")
            }
            if model.abilities.canWrite {
                Button { sheet = .assign([row.id]) } label: { Label("native.tickets.assign", systemImage: "person.crop.circle.badge.plus") }
                    .tint(.gray)
                    .accessibilityIdentifier("ticket-\(row.id)-swipe-assign")
            }
        }
    }

    // ---- toolbar and selection -------------------------------------------------------------

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            if inListColumn, model.abilities.canWrite, !model.selecting {
                // The narrow list column keeps its title readable: Select folds into the view
                // navigator's menu there, leaving the title, New ticket and the sidebar button.
                Menu {
                    Button("native.tickets.chooseView", systemImage: "line.3.horizontal.decrease.circle") { sheet = .navigator }
                        .accessibilityIdentifier("tickets-choose-view")
                    Button("native.tickets.select", systemImage: "checkmark.circle") { model.selecting = true }
                        .accessibilityIdentifier("tickets-select")
                } label: {
                    Label("native.tickets.chooseView", systemImage: "line.3.horizontal.decrease.circle")
                }
                .accessibilityIdentifier("tickets-navigator")
            } else {
                Button {
                    sheet = .navigator
                } label: {
                    Label("native.tickets.chooseView", systemImage: "line.3.horizontal.decrease.circle")
                }
                .accessibilityIdentifier("tickets-navigator")
            }
        }
        if model.abilities.canWrite {
            if !inListColumn || model.selecting {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(model.selecting ? "native.tickets.done" : "native.tickets.select") {
                        if model.selecting { model.clearSelection() } else { model.selecting = true }
                    }
                    .accessibilityIdentifier("tickets-select")
                }
            }
            // While selecting in the narrow column, Done takes New ticket's place.
            if !(inListColumn && model.selecting) {
                ToolbarItem(placement: .topBarTrailing) {
                    NavigationLink(value: AppDestination.newTicket) {
                        Label("native.tickets.newTicket", systemImage: "square.and.pencil")
                    }
                    .accessibilityIdentifier("tickets-new")
                }
            }
        }
    }

    @ViewBuilder
    private var selectionBar: some View {
        if model.selecting, !model.selection.isEmpty {
            let ids = Array(model.selection)
            HStack(spacing: 12) {
                Text(String(format: String(localized: "native.tickets.selectedCount"), "\(ids.count)"))
                    .font(.subheadline.weight(.medium))
                    .accessibilityIdentifier("tickets-selected-count")
                Spacer()
                Menu {
                    if model.abilities.canClose {
                        Button("native.tickets.closeTickets", systemImage: "checkmark.circle") { sheet = .close(ids) }
                            .accessibilityIdentifier("tickets-bulk-close")
                    }
                    if model.abilities.canWrite {
                        Button("native.tickets.assignEllipsis", systemImage: "person.crop.circle.badge.plus") { sheet = .assign(ids) }
                            .accessibilityIdentifier("tickets-bulk-assign")
                        Button("native.tickets.changePriority", systemImage: "flag") { sheet = .priority(ids) }
                            .accessibilityIdentifier("tickets-bulk-priority")
                        Button("native.tickets.setAudience", systemImage: "person.2") { sheet = .audience(ids) }
                            .accessibilityIdentifier("tickets-bulk-audience")
                        Button("native.tickets.moveToInbox", systemImage: "tray.and.arrow.down") { sheet = .move(ids) }
                            .accessibilityIdentifier("tickets-bulk-move")
                        if ids.count > 1 {
                            // Which ticket stays open is asked first (as Android and the web's merge dialog).
                            Button("tickets.merge", systemImage: "arrow.triangle.merge") { sheet = .merge(ids) }
                                .accessibilityIdentifier("tickets-bulk-merge")
                        }
                    }
                } label: {
                    Label("native.tickets.actions", systemImage: "ellipsis.circle")
                }
                .disabled(model.busy)
                .accessibilityIdentifier("tickets-bulk-actions")
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .glassEffect(.regular, in: Capsule())
            .padding(.horizontal, 16)
        }
    }

    @ViewBuilder
    private func sheetView(_ sheet: InboxSheet) -> some View {
        switch sheet {
        case .navigator:
            TicketsNavigatorSheet(model: model)
        case .assign(let ids):
            TicketAssignSheet(members: model.members, meId: model.client.meId) { userId in
                Task { await model.assign(ids, to: userId) }
            }
        case .close(let ids):
            TicketCloseSheet(count: ids.count) { reason, reply in
                Task { await model.close(ids, reason: reason, finalReply: reply) }
            }
        case .priority(let ids):
            TicketChoiceSheet(title: "tickets.priority", options: TicketLabels.priorities.map { ($0, TicketLabels.priority($0)) }, id: "tickets-priority-sheet") { value in
                Task { await model.setPriority(ids, value) }
            }
        case .audience(let ids):
            TicketChoiceSheet(
                title: "native.tickets.setAudience",
                options: [("b2b", String(localized: "tickets.b2bPartner")), ("b2c", String(localized: "tickets.b2cCustomer")), ("", String(localized: "native.tickets.clearAudience"))],
                id: "tickets-audience-sheet"
            ) { value in
                Task { await model.setAudience(ids, value.isEmpty ? nil : value) }
            }
        case .merge(let ids):
            TicketChoiceSheet(
                title: "native.tickets.mergeKeepTitle",
                options: model.rows.filter { ids.contains($0.id) }.map { ($0.id, "#\($0.handle) · \($0.subject)") },
                id: "tickets-merge-sheet"
            ) { target in
                Task { await model.merge(ids, into: target) }
            }
        case .move(let ids):
            TicketChoiceSheet(title: "native.tickets.moveToInbox", options: model.inboxes.map { ($0.id, $0.name) }, id: "tickets-move-sheet") { value in
                if let inbox = model.inboxes.first(where: { $0.id == value }) { Task { await model.move(ids, to: inbox) } }
            }
        }
    }

    // ---- placeholder ---------------------------------------------------------------------

    @ViewBuilder
    private var placeholder: some View {
        if model.rows.isEmpty {
            if !model.loaded || model.loading {
                ProgressView().accessibilityIdentifier("tickets-loading")
            } else if model.searchUnavailable {
                EmptyState(title: "tickets.searchIsTemporarilyUnavailableFiltersAnd", systemImage: "magnifyingglass", id: "tickets-search-down")
            } else if let failure = model.failure {
                if failure == .offline {
                    EmptyState(title: "native.tickets.offlineTitle", systemImage: "icloud.slash", message: "native.tickets.offlineMessage", id: "tickets-offline")
                } else {
                    ErrorState(title: "native.tickets.loadFailed", id: "tickets-error") { Task { await model.reload() } }
                }
            } else {
                EmptyState(title: "tickets.noTicketsMatchThisView", systemImage: "tray", id: "tickets-empty")
            }
        }
    }
}

/// One inbox row: subject (bold, unread dot), the handle line, then the pills in the
/// charter's order and the assignee. Urgency is a calm pill and an order, never a colour alarm.
struct TicketRowView: View {
    let row: TicketRow
    var inboxName: String?
    var selecting = false
    var selected = false
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            if selecting {
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(selected ? LiaisonColor.accent : .secondary)
                    .accessibilityLabel(Text(selected ? "native.tickets.isSelected" : "native.tickets.notSelected"))
            }
            VStack(alignment: .leading, spacing: 4) {
                // At accessibility sizes the dot sits above the subject, so the subject gets the
                // full width and never breaks inside a word.
                let layout = typeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                    : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 6))
                layout {
                    if row.unread { UnreadDot() }
                    Text(row.subject.isEmpty ? String(localized: "native.tickets.noSubject") : row.subject)
                        .font(.body.weight(row.unread ? .semibold : .regular))
                        .foregroundStyle(.primary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Text(metaLine)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                pills
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("ticket-\(row.id)")
    }

    private var metaLine: String {
        var parts = ["#\(row.handle)", row.party ?? String(localized: "native.tickets.noContact")]
        if let inboxName { parts.append(inboxName) }
        if let at = row.lastActivity { parts.append(at.formatted(.relative(presentation: .named))) }
        return parts.joined(separator: " · ")
    }

    @ViewBuilder
    private var pills: some View {
        let items = TicketRowView.pills(for: row)
        if !items.isEmpty || row.assigneeName != nil {
            FlowPills(items: items, assignee: row.assigneeName, status: row.status)
        }
    }

    /// The pills, in the charter's order: SLA, waiting on us, draft ready, replied, status.
    static func pills(for row: TicketRow) -> [String] {
        var out: [String] = []
        switch row.sla {
        case .breached: out.append(String(localized: "native.tickets.slaBreached"))
        case .atRisk: out.append(String(localized: "native.tickets.slaRisk"))
        case .none: break
        }
        if row.waitingOnUs { out.append(String(localized: "native.tickets.waitingOnUs")) }
        if row.draftReady { out.append(String(localized: "native.tickets.draftReady")) }
        if row.replied, !row.waitingOnUs { out.append(String(localized: "native.tickets.replied")) }
        out.append(TicketLabels.status(row.status))
        return out
    }
}

private struct FlowPills: View {
    let items: [String]
    let assignee: String?
    /// The row's status, whose pill (the last item) carries the web's dot.
    var status: String?

    var body: some View {
        WrapLayout(spacing: 6, lineSpacing: 4) { content }
    }

    @ViewBuilder
    private var content: some View {
        ForEach(Array(items.enumerated()), id: \.offset) { i, item in
            TicketPill(text: item, dot: i == items.count - 1 ? LiaisonColor.ticketStatus(status) : nil)
        }
        if let assignee {
            Label(assignee, systemImage: "person.crop.circle")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }
}

/// A ticket chip: its word on a quiet well, with the web's status dot or priority colour and
/// glyph when it has one (the word always stays, so colour is never the only cue).
struct TicketPill: View {
    let text: String
    var dot: Color?
    var tone: Color?
    var glyph: String?

    var body: some View {
        HStack(spacing: 5) {
            if let dot { Circle().fill(dot).frame(width: 7, height: 7).accessibilityHidden(true) }
            // The glyph is its own text, hidden from VoiceOver: the word is what is read and found.
            if let glyph { Text(verbatim: glyph).accessibilityHidden(true) }
            Text(verbatim: text)
        }
        .font(.caption.weight(.medium))
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(LiaisonColor.wellBackground, in: Capsule())
        .foregroundStyle(tone ?? Color.secondary)
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// "Choose a view": All, each inbox with its unread count, categories.
private struct TicketsNavigatorSheet: View {
    let model: TicketsInboxModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Button {
                        Task { await model.select(inbox: nil) }
                        dismiss()
                    } label: {
                        row(title: String(localized: "native.tickets.allInboxes"), count: nil, selected: model.query.inboxId == nil && model.query.categoryId == nil)
                    }
                    .accessibilityIdentifier("tickets-nav-all")
                }
                if !model.inboxes.isEmpty {
                    Section("native.tickets.inboxes") {
                        ForEach(model.inboxes) { inbox in
                            Button {
                                Task { await model.select(inbox: inbox) }
                                dismiss()
                            } label: {
                                row(title: inbox.name, count: inbox.unread, selected: model.query.inboxId == inbox.id)
                            }
                            .accessibilityIdentifier("tickets-nav-inbox-\(inbox.id)")
                        }
                    }
                }
                if !model.categories.isEmpty {
                    Section("tickets.category") {
                        ForEach(model.categories) { category in
                            Button {
                                Task { await model.select(category: category) }
                                dismiss()
                            } label: {
                                row(title: category.name, count: nil, selected: model.query.categoryId == category.id)
                                    .padding(.leading, category.parentId == nil ? 0 : 16)
                            }
                            .accessibilityIdentifier("tickets-nav-category-\(category.id)")
                        }
                    }
                }
            }
            .navigationTitle("native.tickets.chooseView")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("native.tickets.done") { dismiss() }.accessibilityIdentifier("tickets-nav-done")
                }
            }
        }
        .accessibilityIdentifier("tickets-navigator-sheet")
    }

    private func row(title: String, count: Int?, selected: Bool) -> some View {
        HStack {
            Text(title).foregroundStyle(.primary)
            Spacer()
            if let count, count > 0 { CountBadge(count: count) }
            if selected { Image(systemName: "checkmark").foregroundStyle(LiaisonColor.accent) }
        }
    }
}

/// Lays its children out left to right, wrapping to a new line when the width runs out
/// (pills that do not fit one line flow onto the next instead of stacking one per line).
struct WrapLayout: Layout {
    var spacing: CGFloat = 6
    var lineSpacing: CGFloat = 4

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(width: proposal.width ?? .infinity, subviews: subviews)
        let width = rows.map { $0.width }.max() ?? 0
        let height = rows.reduce(0) { $0 + $1.height } + lineSpacing * CGFloat(max(rows.count - 1, 0))
        return CGSize(width: proposal.width.map { min($0, width) } ?? width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(width: bounds.width, subviews: subviews) {
            var x = bounds.minX
            for index in row.indices {
                let size = subviews[index].sizeThatFits(ProposedViewSize(width: bounds.width, height: nil))
                subviews[index].place(at: CGPoint(x: x, y: y + (row.height - size.height) / 2), proposal: ProposedViewSize(width: min(size.width, bounds.width), height: size.height))
                x += min(size.width, bounds.width) + spacing
            }
            y += row.height + lineSpacing
        }
    }

    private struct Row {
        var indices: [Int] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func arrange(width: CGFloat, subviews: Subviews) -> [Row] {
        var rows: [Row] = []
        var current = Row()
        for index in subviews.indices {
            let size = subviews[index].sizeThatFits(ProposedViewSize(width: width, height: nil))
            let w = min(size.width, width)
            let needed = current.indices.isEmpty ? w : current.width + spacing + w
            if needed > width, !current.indices.isEmpty {
                rows.append(current)
                current = Row()
            }
            current.width = current.indices.isEmpty ? w : current.width + spacing + w
            current.height = max(current.height, size.height)
            current.indices.append(index)
        }
        if !current.indices.isEmpty { rows.append(current) }
        return rows
    }
}
