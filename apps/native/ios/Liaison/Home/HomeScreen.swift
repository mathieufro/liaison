// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// Home (charter tab:kernel:home): the greeting, the live status line, the section chips,
/// the brief, Needs you, then mentions, queues and agents. Mark all as read reads the
/// selected slice and never a decision; its notice offers Undo for 8 s. The rows are the
/// attention feed itself: a push tap, the badge and these rows are the same items.
struct HomeScreen: View {
    let model: AppModel
    /// The split view's selection on iPad; nil on iPhone.
    var selection: Binding<AppDestination?>?

    var body: some View {
        if let home = model.home {
            HomeFeed(model: model, home: home, selection: selection)
        } else {
            ProgressView().accessibilityIdentifier("home-loading")
        }
    }

    /// The feed rows Home lists: approvals and access requests leave the list only while the
    /// decision queue holds them (loaded, and its last load did not fail).
    static func visibleRows(_ rows: [AttentionRow], desk: AgentDesk?) -> [AttentionRow] {
        guard let desk, desk.loadedOnce, desk.failure == nil else { return rows }
        return rows.filter { !HomeSections.isHeldByQueue($0) }
    }

    /// Home may say "All clear" only when nothing waits and the approvals could be read.
    static func showsAllClear(_ s: HomeSections, desk: AgentDesk?) -> Bool {
        s.isEmpty && desk?.failure == nil
    }

    /// How many decisions the queue holds in place of their rows.
    static func held(desk: AgentDesk?) -> Int {
        guard let desk, desk.loadedOnce, desk.failure == nil else { return 0 }
        return desk.waitingCount
    }
}

private struct HomeFeed: View {
    let model: AppModel
    @Bindable var home: HomeModel
    var selection: Binding<AppDestination?>?
    @State private var confirmMarkAll = false
    /// Today's calendar on this server (P4 T4.4).
    @State private var today: HomeTodayModel?
    /// The list's width: whether the greeting fits the large title (a large title never wraps).
    @State private var listWidth: CGFloat = 0
    @Environment(\.dynamicTypeSize) private var typeSize

    private var state: ListState<AttentionRow> { model.attention }
    private var sections: HomeSections {
        home.sections(HomeScreen.visibleRows(state.rows, desk: model.desk), held: HomeScreen.held(desk: model.desk))
    }
    /// The approvals could not be read: the queue says so with Retry, never "All clear".
    private var deskFailed: Bool { model.desk?.failure != nil }

    var body: some View {
        let sections = sections
        SelectableList(selection: selection) {
            Section {
                if greetingInList {
                    // At the largest sizes, or when it is wider than the bar, the greeting wraps here
                    // instead of being cut in the bar ("Good afternoon, Mathi..." on a 402 pt phone).
                    Text(verbatim: greeting)
                        .font(.largeTitle.bold())
                        .fixedSize(horizontal: false, vertical: true)
                        .listRowBackground(Color.clear)
                        .accessibilityAddTraits(.isHeader)
                        .accessibilityIdentifier("home-greeting")
                }
                Text(verbatim: statusLine(sections))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 0, leading: 20, bottom: 4, trailing: 20))
                    .accessibilityIdentifier("home-status")
                if HomeSlice.allCases.contains(where: sections.has) {
                    chips(sections)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 8, trailing: 16))
                }
            }
            if model.push.offerVisible, home.slice == nil {
                Section { PushOfferCard(push: model.push) }
            }
            if let today, home.slice == nil {
                HomeTodaySection(model: today) { destinations in
                    guard let first = destinations.first else { return }
                    model.setPath(model.path(for: .home) + [first], for: .home)
                    // iPad: the first screen is the detail column's root; a screen pushed over it in
                    // the same update is dropped, so the rest follows once the root is up.
                    let rest = Array(destinations.dropFirst())
                    guard !rest.isEmpty else { return }
                    Task { @MainActor in
                        await Task.yield()
                        model.setPath(model.path(for: .home) + rest, for: .home)
                    }
                }
            }
            if home.slice == nil { briefSection }
            ForEach(model.attentionFailedApps, id: \.self) { app in
                Section {
                    Label {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: String(format: String(localized: "kernel.homeDecisions.sourceFailedTitle"), SearchLabels.app(app)))
                                .font(.subheadline.weight(.medium))
                            Text(verbatim: String(format: String(localized: "kernel.homeDecisions.sourceFailedBody"), SearchLabels.app(app)))
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    } icon: {
                        Image(systemName: "exclamationmark.icloud").foregroundStyle(.secondary)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("home-source-failed-\(app)")
                }
            }
            if home.slice == nil || home.slice == .needsYou {
                if let desk = model.desk {
                    HomeDecisionQueue(desk: desk) {
                        model.setPath(model.path(for: .home) + [.approvalsList], for: .home)
                    }
                }
                needsYou(sections)
            }
            if home.slice == nil || home.slice == .mentions {
                rowsSection(sections.mentions, title: "kernel.chatsFilterMentions", id: "mentions")
            }
            if home.slice == nil || home.slice == .queues {
                ForEach(sections.queues) { queue in
                    rowsSection(queue.rows, verbatimTitle: SearchLabels.app(queue.app), id: "queue-\(queue.app)")
                }
            }
            if home.slice == nil || home.slice == .agents {
                rowsSection(sections.agents, title: "kernel.homeSidebar.agents", id: "agents")
            }
        }
        .listStyle(.insetGrouped)
        .overlay { if today?.items.isEmpty ?? true { placeholder(sections) } }
        .safeAreaInset(edge: .bottom) { noticeBar }
        .refreshable {
            await home.refresh()
            await today?.load()
        }
        .navigationTitle(Text(verbatim: greetingInList ? String(localized: "kernel.nav.home") : greeting))
        .navigationBarTitleDisplayMode(greetingInList ? .inline : .automatic)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { listWidth = $0 }
        .toolbar {
            if !sections.readable(home.slice).isEmpty || (!sections.rows(home.slice).isEmpty && home.slice != nil) {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        Task { await home.markAllRead(state.rows) }
                    } label: {
                        Label("kernel.homeReadAll.button", systemImage: "checkmark.circle")
                    }
                    .accessibilityIdentifier("home-mark-all")
                }
            }
        }
        .task {
            if home.brief == .unknown { await home.loadBrief() }
        }
        // Today's calendar, one per server (P4 T4.4): realtime keeps it current.
        .task(id: model.current) {
            today?.stop()
            today = model.client.map { HomeTodayModel(client: $0.calendar) }
            today?.start()
            await today?.load()
        }
        .onChange(of: model.isOffline) { _, offline in if !offline { Task { await today?.load() } } }
        .animation(.default, value: home.notice)
        .accessibilityIdentifier("home-list")
    }

    /// The greeting goes in the list, under a plain "Home" title, at accessibility sizes and
    /// whenever it is wider than the large title row (the screen less its margins).
    private var greetingInList: Bool {
        if typeSize.isAccessibilitySize { return true }
        guard listWidth > 0 else { return false }
        return !HomeModel.fitsLargeTitle(greeting, width: listWidth - 32)
    }

    private var greeting: String {
        var calendar = Calendar.current
        calendar.timeZone = home.timeZone
        return HomeModel.greeting(firstName: firstName, now: home.now(), calendar: calendar)
    }

    private var firstName: String? {
        model.profile?.name.split(separator: " ").first.map(String.init)
    }

    private func statusLine(_ s: HomeSections) -> String {
        var style = Date.FormatStyle(date: .omitted, time: .shortened)
        style.timeZone = home.timeZone
        let updated = home.updatedAt.map { $0.formatted(style) }
        return HomeModel.statusLine(needs: s.needsCount, otherWork: s.needsCount == 0 && !s.isEmpty, updated: updated)
    }

    // ---- chips -------------------------------------------------------------------------

    /// A filter, not a row of buttons: quiet capsules (Linear's inbox tabs, Things' areas), the
    /// chosen one filled with the accent, each with its count so the status needs no extra line.
    private func chips(_ s: HomeSections) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(HomeSlice.allCases.filter { s.has($0) || home.slice == $0 }, id: \.self) { slice in
                    let on = home.slice == slice
                    let count = slice == .needsYou ? s.needsCount : s.rows(slice).count
                    Button {
                        home.select(slice)
                    } label: {
                        HStack(spacing: 6) {
                            Text(chipTitle(slice)).font(.subheadline.weight(on ? .semibold : .medium))
                            if count > 0 {
                                Text(verbatim: "\(count)")
                                    .font(.subheadline.monospacedDigit())
                                    .foregroundStyle(on ? AnyShapeStyle(LiaisonColor.onAccent.opacity(0.8)) : AnyShapeStyle(.secondary))
                            }
                        }
                        .padding(.horizontal, 14)
                        .frame(minHeight: 36)
                        .foregroundStyle(on ? AnyShapeStyle(LiaisonColor.onAccent) : AnyShapeStyle(.primary))
                        .background(on ? AnyShapeStyle(LiaisonColor.accent) : AnyShapeStyle(LiaisonColor.wellBackground), in: Capsule())
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(on ? .isSelected : [])
                    .accessibilityIdentifier("home-chip-\(slice.rawValue)")
                }
            }
        }
        .sensoryFeedback(.selection, trigger: home.slice)
        .scrollClipDisabled()
    }

    private func chipTitle(_ slice: HomeSlice) -> LocalizedStringKey {
        switch slice {
        case .needsYou: "kernel.homeSidebar.needsYou"
        case .mentions: "kernel.chatsFilterMentions"
        case .queues: "kernel.homeSidebar.queuesChip"
        case .agents: "kernel.homeSidebar.agents"
        }
    }

    // ---- brief -------------------------------------------------------------------------

    @ViewBuilder
    private var briefSection: some View {
        switch home.brief {
        case .unknown:
            EmptyView()
        case .none:
            // No brief yet: one action row, not an empty card (Claude's and Things' calm home).
            Section {
                Button { model.push(.appView(path: "/routines"), on: .home) } label: {
                    Label {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("kernel.homeDecisions.briefSetUp").font(.body.weight(.medium))
                            Text("kernel.homeDecisions.briefNone")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    } icon: {
                        Image(systemName: "sparkles").foregroundStyle(LiaisonColor.accent)
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                // The row is the brief's place and its set-up action at once.
                .accessibilityIdentifier("home-brief")
            }
        case .ready(let text, let at, let threadId):
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    Text(verbatim: text.count > 600 ? String(text.prefix(600)) + "…" : text)
                        .font(.subheadline)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack {
                        if let at {
                            Text(at, format: .relative(presentation: .named))
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button("kernel.homeDecisions.briefOpen") { model.openThread(threadId) }
                            .accessibilityIdentifier("home-brief-open")
                    }
                }
                .padding(.vertical, 4)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("home-brief")
            } header: {
                Text("kernel.homeDecisions.briefTitle")
            }
        }
    }

    // ---- needs you ---------------------------------------------------------------------

    @ViewBuilder
    private func needsYou(_ s: HomeSections) -> some View {
        if s.decisions.count + s.alerts.count > 0 {
            Section {
                ForEach(s.decisionRuns()) { run in
                    if let group = run.group {
                        runRow(group, rows: run.rows)
                        if home.expandedRuns.contains(group.key) {
                            ForEach(run.rows) { row in attentionRow(row) }
                        }
                    } else {
                        ForEach(run.rows) { row in attentionRow(row) }
                    }
                }
                ForEach(s.alerts) { row in attentionRow(row) }
            } header: {
                Text("kernel.homeDecisions.needsYouTitle").accessibilityIdentifier("home-needs-you")
            }
        } else if s.held == 0, !deskFailed, state.loaded, !s.isEmpty || home.brief != .unknown,
                  state.failure == nil || !state.rows.isEmpty {
            Section {
                Text(s.isEmpty ? "kernel.allClear" : "kernel.homeDecisions.everythingForNow")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("home-needs-you-empty")
            } header: {
                Text("kernel.homeDecisions.needsYouTitle")
            }
        }
    }

    private func runRow(_ group: RunGroup, rows: [AttentionRow]) -> some View {
        let open = home.expandedRuns.contains(group.key)
        let count = max(group.count, rows.count)
        let title: String
        if group.basis == "batch" {
            title = group.toolName.map { String(format: String(localized: "kernel.approvalRunGroup.batchTitle"), "\(count)", $0) }
                ?? String(format: String(localized: "kernel.approvalRunGroup.batchTitleNoAction"), "\(count)")
        } else {
            title = group.label.map { String(format: String(localized: "kernel.approvalRunGroup.title"), "\(count)", DisplayName.of($0)) }
                ?? String(format: String(localized: "kernel.approvalRunGroup.titleNoName"), "\(count)")
        }
        return Button {
            if open { home.expandedRuns.remove(group.key) } else { home.expandedRuns.insert(group.key) }
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: title).font(.body.weight(.medium))
                    Text(group.basis == "batch" ? "kernel.approvalRunGroup.batchWhy" : "kernel.approvalRunGroup.why")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                Text(open ? "kernel.approvalRunGroup.hide" : "kernel.approvalRunGroup.show")
                    .font(.subheadline)
                    .foregroundStyle(LiaisonColor.accent)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("home-run-\(group.key)")
    }

    // ---- rows --------------------------------------------------------------------------

    @ViewBuilder
    private func rowsSection(_ rows: [AttentionRow], title: LocalizedStringKey? = nil, verbatimTitle: String? = nil, id: String) -> some View {
        if !rows.isEmpty {
            Section {
                ForEach(rows) { row in attentionRow(row) }
            } header: {
                Group {
                    if let title { Text(title) } else { Text(verbatim: verbatimTitle ?? "") }
                }
                .accessibilityIdentifier("home-section-\(id)")
            }
        }
    }

    private func attentionRow(_ row: AttentionRow) -> some View {
        let decision = HomeSections.isDecision(row)
        return Button {
            if let link = row.link { model.open(link: link) }
            Task { await home.opened(row) }
        } label: {
            ListRow(
                id: "attention-\(row.id)", title: row.summary,
                subtitle: subtitle(row)
            ) {
                AppGlyph(appId: row.app, systemImage: Self.symbol(for: row))
            }
        }
        .buttonStyle(.plain)
        .swipeActions(edge: .trailing) {
            if !decision {
                Button {
                    Task { await home.markRead(row) }
                } label: {
                    Label("kernel.homeRowMarkAsRead", systemImage: "checkmark.circle")
                }
                .tint(LiaisonColor.accent)
                .accessibilityIdentifier("attention-\(row.id)-read")
            }
        }
        .contextMenu {
            if !decision {
                Button {
                    Task { await home.markRead(row) }
                } label: {
                    Label("kernel.homeRowMarkAsRead", systemImage: "checkmark.circle")
                }
            }
        }
    }

    private func subtitle(_ row: AttentionRow) -> String {
        var parts = [SearchLabels.app(row.app)]
        if let at = row.occurredAt { parts.append(at.formatted(.relative(presentation: .named))) }
        return parts.joined(separator: " · ")
    }

    static func symbol(for row: AttentionRow) -> String {
        if HomeSections.isDecision(row) { return "checkmark.seal" }
        switch row.kind {
        case "mention", "thread_reply", "thread_followup": return "at"
        default: return row.app == "kernel" ? "bell" : "square.stack"
        }
    }

    // ---- states ------------------------------------------------------------------------

    @ViewBuilder
    private func placeholder(_ s: HomeSections) -> some View {
        if HomeScreen.showsAllClear(s, desk: model.desk) && !(model.push.offerVisible) {
            if !state.loaded {
                ProgressView().accessibilityIdentifier("home-loading")
            } else if let failure = state.failure, failure != .offline, state.rows.isEmpty {
                ErrorState(
                    title: "kernel.homeDecisions.feedFailedTitle", message: "kernel.homeDecisions.feedFailedBody", id: "home-error"
                ) { Task { await home.refresh() } }
            } else if home.brief == .unknown || home.slice != nil {
                EmptyState(title: "kernel.allClear", systemImage: "checkmark.circle", message: "native.shell.homeEmpty", id: "home-empty")
            }
        }
    }

    @ViewBuilder
    private var noticeBar: some View {
        if let notice = home.notice {
            HStack(spacing: 12) {
                Text(verbatim: HomeModel.noticeText(notice))
                    .font(.subheadline.weight(.medium))
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("home-notice-text")
                Spacer(minLength: 4)
                if notice.canUndo {
                    Button("kernel.homeReadAll.undo") { Task { await home.undo() } }
                        .font(.subheadline.weight(.semibold))
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("home-notice-undo")
                }
                Button {
                    home.dismissNotice()
                } label: {
                    Image(systemName: "xmark").font(.caption.weight(.semibold)).frame(minWidth: 32, minHeight: 44)
                }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .accessibilityLabel(Text("native.kit.dismiss"))
                .accessibilityIdentifier("home-notice-dismiss")
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 4)
            .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
            .padding(.horizontal, 16)
            .padding(.bottom, 8)
            .transition(.move(edge: .bottom).combined(with: .opacity))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("home-notice")
        }
    }
}
