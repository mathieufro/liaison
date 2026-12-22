// SPDX-License-Identifier: FSL-1.1-ALv2
@preconcurrency import LiaisonCore
import SwiftUI

/// The Search tab (charter tab:kernel:search): the system search field, focused on open on a phone;
/// recent searches before a query; debounced results with scope chips and paging; a hit
/// opens its item as a pushed screen.
struct SearchScreen: View {
    let model: AppModel

    var body: some View {
        if let search = model.search {
            SearchResultsView(model: model, search: search)
        } else {
            ProgressView()
        }
    }
}

private struct SearchResultsView: View {
    let model: AppModel
    @Bindable var search: SearchModel
    @Environment(\.horizontalSizeClass) private var sizeClass
    /// Focused on open on a phone; an iPad's search waits for a tap on its field.
    @State private var focused = false

    var body: some View {
        List {
            if search.query.trimmingCharacters(in: .whitespaces).isEmpty {
                idle
            } else {
                if !search.chips.apps.isEmpty || !search.chips.types.isEmpty { chipRow }
                results
            }
        }
        .listStyle(.plain)
        .navigationTitle("kernel.searchTitle")
        .searchable(
            text: Binding(get: { search.query }, set: { search.type($0) }),
            isPresented: $focused, placement: .navigationBarDrawer(displayMode: .always),
            prompt: Text("kernel.searchEverything"))
        // An active search keeps the bar: on an iPad's top tab bar the tabs live in it, and
        // hiding it left no way out of Search.
        .searchPresentationToolbarBehavior(.avoidHidingContent)
        .onSubmit(of: .search) { search.submit() }
        .onAppear {
            search.appeared()
            if sizeClass != .regular { focused = true }
        }
        .accessibilityIdentifier("search-screen")
    }

    // ---- before a query ----------------------------------------------------------------

    @ViewBuilder
    private var idle: some View {
        Section {
            Text("kernel.searchUi.emptyHint")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("search-hint")
        }
        if !search.recent.isEmpty {
            Section {
                ForEach(search.recent, id: \.self) { recent in
                    // A tap gesture, not a Button: while the search field is editing, the tap
                    // that ends its editing cancels a List row button's action (one tap did
                    // nothing on iPad), and the gesture still ends after the field let go.
                    Label { Text(verbatim: recent) } icon: { Image(systemName: "clock.arrow.circlepath") }
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                        .onTapGesture { search.submit(recent) }
                        .foregroundStyle(.primary)
                        .accessibilityElement(children: .combine)
                        .accessibilityAddTraits(.isButton)
                        .accessibilityAction { search.submit(recent) }
                        .accessibilityIdentifier("search-recent-\(recent)")
                        .swipeActions {
                            Button(role: .destructive) { search.removeRecent(recent) } label: {
                                Label("kernel.common.remove", systemImage: "xmark")
                            }
                        }
                        .accessibilityAction(named: Text(verbatim: String(format: String(localized: "native.search.removeRecent"), recent))) {
                            search.removeRecent(recent)
                        }
                }
            } header: {
                Text("native.search.recentTitle").accessibilityIdentifier("search-recent")
            }
        }
    }

    // ---- chips -------------------------------------------------------------------------

    private var chipRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            GlassEffectContainer(spacing: 8) {
                HStack(spacing: 8) {
                    ForEach(search.chips.apps, id: \.self) { app in
                        chip(SearchLabels.app(app), on: search.app == app, id: "search-chip-app-\(app)") { search.toggleApp(app) }
                    }
                    ForEach(search.chips.types, id: \.self) { type in
                        chip(SearchLabels.typeChip(type), on: search.type == type, id: "search-chip-type-\(type)") { search.toggleType(type) }
                    }
                }
            }
        }
        .scrollClipDisabled()
        .listRowSeparator(.hidden)
        .listRowInsets(EdgeInsets(top: 6, leading: 12, bottom: 6, trailing: 12))
    }

    private func chip(_ title: String, on: Bool, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 4) {
                if on { Image(systemName: "checkmark").font(.caption.weight(.bold)) }
                Text(verbatim: title).font(.subheadline.weight(on ? .semibold : .regular))
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 36)
        }
        .buttonStyle(.glass)
        .tint(on ? LiaisonColor.accent : nil)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier(id)
    }

    // ---- results -----------------------------------------------------------------------

    @ViewBuilder
    private var results: some View {
        switch search.results {
        case .idle:
            EmptyView()
        case .searching:
            HStack(spacing: 8) {
                ProgressView()
                Text("kernel.searchUi.searching").foregroundStyle(.secondary)
            }
            .listRowSeparator(.hidden)
            .accessibilityIdentifier("search-searching")
        case .unavailable:
            Text("kernel.searchUi.unavailable")
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .listRowSeparator(.hidden)
                .accessibilityIdentifier("search-unavailable")
        case .failed:
            ErrorState(title: "native.search.failed", id: "search-error") { search.submit() }
                .listRowSeparator(.hidden)
        case .page(let hits, let total, let loadingMore):
            if hits.isEmpty {
                Text(verbatim: String(format: String(localized: "kernel.searchUi.noResults"), search.query))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .listRowSeparator(.hidden)
                    .accessibilityIdentifier("search-empty")
            } else {
                Text(verbatim: SearchModel.range(count: hits.count, total: total))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .listRowSeparator(.hidden)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text(verbatim: SearchModel.range(count: hits.count, total: total)))
                    .accessibilityIdentifier("search-range")
                ForEach(hits) { hit in
                    hitRow(hit)
                        .onAppear { if hit.id == hits.last?.id { search.loadMore() } }
                }
                if loadingMore {
                    ProgressView().frame(maxWidth: .infinity).listRowSeparator(.hidden).accessibilityIdentifier("search-loading-more")
                }
            }
        }
    }

    private func hitRow(_ hit: SearchHit) -> some View {
        Button {
            search.opened(hit)
            model.push(SearchRouting.destination(hit, query: search.query), on: .search)
        } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: SearchLabels.symbol(hit))
                    .font(.title3)
                    .foregroundStyle(LiaisonColor.accent)
                    .frame(width: 28)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: hit.title ?? SearchLabels.untitled(hit.entityType))
                        .font(.body.weight(.medium))
                        .foregroundStyle(.primary)
                        .lineLimit(2)
                    Text(verbatim: SearchLabels.line(hit))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    if let body = hit.body {
                        Text(verbatim: body)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .lineLimit(3)
                    }
                }
                Spacer(minLength: 0)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("search-hit-\(hit.id)")
    }
}

/// Where a hit opens: a message its conversation (the replies screen when it lives in
/// one), a thread its thread, any other record its own screen when the app has one (core
/// Router.entityDestination: ticket, task, project, event, mail, knowledge, contact...); a
/// record the phone does not show yet says so, with Open in browser on the web's search.
enum SearchRouting {
    static func destination(_ hit: SearchHit, query: String) -> AppDestination {
        if hit.app == "kernel" {
            if hit.entityType == "message", let thread = hit.threadId {
                return .thread(id: thread, replyRootId: hit.replyRootId, focusMessageId: hit.entityId)
            }
            if hit.entityType == "thread" || hit.entityType == "conversation" {
                return .thread(id: hit.entityId, replyRootId: nil, focusMessageId: nil)
            }
        }
        let target = AppDestination(Router.shared.entityDestination(
            app: hit.app, type: hit.entityType, entityId: hit.entityId, threadId: nil, messageId: nil))
        if case .attentionEntity = target {} else { return target }
        let q = query.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&+=?"))) ?? ""
        return .elsewhere(webPath: "/search?q=\(q)")
    }
}
