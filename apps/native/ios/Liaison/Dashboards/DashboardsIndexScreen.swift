// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

extension View {
    /// A dashboards screen's one-line messages as the app's toast.
    func dashNotice(_ notice: Binding<DashNotice?>) -> some View {
        toast(Binding(
            get: { notice.wrappedValue.map { ToastMessage(text: $0.text, systemImage: "info.circle") } },
            set: { if $0 == nil { notice.wrappedValue = nil } }))
    }
}

/// The index for the signed-in server (rebuilt when the server changes).
struct DashboardsIndexDestination: View {
    let app: AppModel
    @State private var model: DashboardsIndexModel?

    var body: some View {
        ZStack {
            if let model { DashboardsIndexScreen(app: app, model: model) } else { ProgressView() }
        }
        .task(id: app.current) {
            model?.stop()
            guard let service = app.client?.dashboards else { return }
            let made = DashboardsIndexModel(service: service, offline: { [app] in app.isOffline })
            model = made
            await made.start()
        }
        .onChange(of: app.isOffline) { _, offline in if !offline { Task { await model?.load() } } }
        .onDisappear { model?.stop() }
    }
}

/// Dashboards (charter tab:kernel:dashboards): "Yours" and "Shared with the team" (owner,
/// sharing, block count, last update), then "Tables" with New table. No New dashboard: the
/// agent builds them, and the empty state says how to ask it.
struct DashboardsIndexScreen: View {
    let app: AppModel
    @Bindable var model: DashboardsIndexModel

    var body: some View {
        content
            .navigationTitle(Text("kernel.nav.dashboards"))
            .searchable(text: $model.query, prompt: Text("kernel.dashboards.filterLabel"))
            .refreshable { await model.load() }
            .dashNotice($model.notice)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(DashIds.index)
    }

    @ViewBuilder
    private var content: some View {
        let loaded = model.index
        if let shown = model.shown, let all = loaded.value {
            if all.isEmpty {
                emptyIndex
            } else if shown.isEmpty {
                ContentUnavailableView {
                    Label { Text(verbatim: DT.format("kernel.dashboards.noMatch", model.query)) } icon: { Image(systemName: "magnifyingglass") }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier(DashIds.indexNoMatch)
            } else {
                list(shown)
            }
        } else if loaded.problem != nil {
            ErrorState(title: "native.dashboards.indexFailed", id: DashIds.indexFailed) { Task { await model.load() } }
        } else {
            List { ForEach(0..<4, id: \.self) { _ in SkeletonRow() } }
        }
    }

    private var emptyIndex: some View {
        ContentUnavailableView {
            Label("kernel.dashboards.indexEmptyTitle", systemImage: "chart.bar.xaxis")
        } description: {
            VStack(spacing: 8) {
                Text("kernel.dashboards.indexEmptyBody")
                Text("kernel.dashboards.indexEmptyHint").foregroundStyle(.secondary)
            }
        } actions: {
            SecondaryButton(title: "native.dashboards.askAgent", id: DashIds.askAgent) { app.selectedTab = .threads }
            SecondaryButton(title: "kernel.dashboards.tables.newTable", id: DashIds.newTable) { app.select(.dashboardNewTable, in: .dashboards, on: .work) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(DashIds.indexEmpty)
    }

    private func list(_ idx: DashboardsIndex) -> some View {
        List {
            if !idx.yours.isEmpty {
                Section("kernel.dashboards.sectionYours") { ForEach(idx.yours, id: \.id) { row($0) } }
            }
            if !idx.team.isEmpty {
                Section("kernel.dashboards.sectionTeam") { ForEach(idx.team, id: \.id) { row($0) } }
            }
            Section("kernel.dashboards.tables.section") {
                ForEach(idx.tables, id: \.id) { t in
                    Button { app.select(.dashboardTable(id: t.id), in: .dashboards, on: .work) } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: t.name).foregroundStyle(.primary)
                            Text(verbatim: DashFormat.rowCount(t.rowCount)).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .accessibilityIdentifier(DashIds.table(t.id))
                }
                Button { app.select(.dashboardNewTable, in: .dashboards, on: .work) } label: {
                    Label("kernel.dashboards.tables.newTable", systemImage: "plus")
                }
                .accessibilityIdentifier(DashIds.newTable)
            }
            Section {
                Button { app.selectedTab = .threads } label: {
                    Label("kernel.dashboards.sidebarHint", systemImage: "sparkles")
                        .font(.footnote)
                }
                .accessibilityIdentifier(DashIds.askAgent)
            }
        }
    }

    private func row(_ d: ListDashboardsDataItem) -> some View {
        Button { app.select(.dashboard(id: d.id, rangeQuery: nil), in: .dashboards, on: .work) } label: {
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: d.title).font(.body).foregroundStyle(.primary)
                Text(verbatim: Self.meta(d)).font(.caption).foregroundStyle(.secondary)
            }
            .padding(.vertical, 2)
        }
        .accessibilityIdentifier(DashIds.dashboard(d.id))
    }

    /// "By Ann · Shared with the team · 8 blocks · updated 2 h ago".
    static func meta(_ d: ListDashboardsDataItem) -> String {
        var parts: [String] = []
        if let owner = d.ownerName, !owner.isEmpty { parts.append(DT.format("kernel.dashboards.byOwner", owner)) }
        parts.append(DT.text(d.shared ? "kernel.dashboards.sharedWithTeam" : "kernel.dashboards.onlyYou"))
        parts.append(DT.format(d.blockCount == 1 ? "kernel.dashboards.blockCountOne" : "kernel.dashboards.blockCountMany", String(d.blockCount)))
        if let ago = DashFormat.ago(d.updatedAt) { parts.append(DT.format("kernel.dashboards.updatedAgo", ago)) }
        return parts.joined(separator: " · ")
    }
}

/// A grey placeholder line while a list loads.
struct SkeletonRow: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            RoundedRectangle(cornerRadius: 4).fill(.quaternary).frame(width: 180, height: 14)
            RoundedRectangle(cornerRadius: 4).fill(.quaternary).frame(width: 120, height: 10)
        }
        .padding(.vertical, 4)
        .accessibilityHidden(true)
    }
}

/// New table: a name, created once per press (keyed).
struct NewTableDestination: View {
    let app: AppModel
    @State private var model: DashboardsIndexModel?
    @State private var name = ""
    @FocusState private var focused: Bool

    var body: some View {
        Form {
            Section {
                TextField("kernel.dashboards.tables.newTableName", text: $name)
                    .focused($focused)
                    .submitLabel(.done)
                    .onSubmit(create)
                    .accessibilityIdentifier(DashIds.newTableName)
            } footer: {
                if let taken = model?.nameTaken {
                    Text(verbatim: DT.format("kernel.dashboards.tables.nameTaken", taken))
                } else if model?.createForbidden == true {
                    Text("kernel.dashboards.tables.createForbidden")
                }
            }
        }
        .navigationTitle(Text("kernel.dashboards.tables.newTable"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("kernel.dashboards.tables.create", action: create)
                    .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty || model?.creating != false)
                    .accessibilityIdentifier(DashIds.newTableCreate)
            }
        }
        .dashNotice(Binding(get: { model?.notice }, set: { if $0 == nil { model?.dismissNotice() } }))
        .task {
            if model == nil, let service = app.client?.dashboards {
                model = DashboardsIndexModel(service: service, offline: { [app] in app.isOffline })
            }
            focused = true
        }
    }

    private func create() {
        guard let model else { return }
        Task {
            guard let id = await model.createTable(name: name) else { return }
            var path = app.path(for: .work)
            if path.last == .dashboardNewTable { path.removeLast() }
            path.append(.dashboardTable(id: id))
            app.setPath(path, for: .work)
        }
    }
}
