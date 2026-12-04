// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// Sessions (charter tab:kernel:sessions): the user's own sessions on their computers, in
/// groups (Needs you, Running, Done, Failed or stopped, Older), each loading on its own.
/// Read-mostly: no New session, no Import.
struct SessionsScreen: View {
    let model: AppModel

    var body: some View {
        if let sessions = model.sessions {
            SessionsList(model: model, sessions: sessions)
        } else {
            ProgressView()
        }
    }
}

private struct SessionsList: View {
    let model: AppModel
    @Bindable var sessions: SessionsModel

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            List {
                if let line = sessions.nodeLine {
                    Text(verbatim: line)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets(top: 0, leading: 20, bottom: 0, trailing: 20))
                        .accessibilityIdentifier("sessions-node-line")
                }
                group(.needsYou, title: String(localized: "kernel.nodeSessions.list.needsYou"), now: context.date)
                group(.running, title: sessions.runningTitle, now: context.date)
                group(.done, title: String(localized: "kernel.nodeSessions.list.done"), now: context.date)
                group(.failed, title: String(localized: "kernel.nodeSessions.list.failed"), now: context.date)
                older(now: context.date)
            }
        }
        .listStyle(.insetGrouped)
        .overlay { placeholder }
        .refreshable { await sessions.refresh() }
        .task { await sessions.refresh() }
        .navigationTitle("kernel.nodeSessions.phone.back")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    model.select(.newSession, in: .sessionsList, on: model.selectedTab)
                } label: {
                    Label("kernel.nodeSessions.app.newSession", systemImage: "plus")
                }
                .accessibilityIdentifier("sessions-new")
            }
        }
        .accessibilityIdentifier("sessions-list")
    }

    @ViewBuilder
    private var placeholder: some View {
        if sessions.isLoading && !SessionGroup.allCases.contains(where: { sessions.state($0).loaded }) {
            VStack(spacing: 12) {
                ProgressView()
                Text("kernel.nodeSessions.list.loading").foregroundStyle(.secondary)
            }
            .accessibilityIdentifier("sessions-loading")
        } else if sessions.allFailed {
            ErrorState(title: "kernel.nodeSessions.list.error", id: "sessions-error") { Task { await sessions.refresh() } }
        } else if sessions.isEmpty, let nodes = sessions.nodes, !nodes.contains(where: \.enabled) {
            ContentUnavailableView {
                Label("kernel.nodeSessions.empty.noNodeTitle", systemImage: "desktopcomputer")
            } description: {
                Text("kernel.nodeSessions.empty.noNodeBody")
            }
            .accessibilityIdentifier("sessions-no-node")
        } else if sessions.isEmpty {
            ContentUnavailableView {
                Label("kernel.nodeSessions.empty.title", systemImage: "desktopcomputer")
            } description: {
                VStack(spacing: 8) {
                    Text("kernel.nodeSessions.empty.body")
                    Text("kernel.nodeSessions.empty.example").italic()
                }
            }
            .accessibilityIdentifier("sessions-empty")
        }
    }

    @ViewBuilder
    private func group(_ group: SessionGroup, title: String, now: Date) -> some View {
        let state = sessions.state(group)
        let rows = state.rows ?? []
        // Needs you and Failed show only when they hold a row or failed to load.
        let optional = group == .needsYou || group == .failed
        if !rows.isEmpty || state.failed || (!optional && (state.loading || !sessions.isEmpty)) {
            Section {
                rowsAndState(group, state: state, now: now)
            } header: {
                Text(verbatim: rows.isEmpty ? title : "\(title) · \(rows.count)")
                    .accessibilityIdentifier("sessions-group-\(group.rawValue)")
            }
        }
    }

    @ViewBuilder
    private func rowsAndState(_ group: SessionGroup, state: SessionGroupState, now: Date) -> some View {
        ForEach(state.rows ?? []) { row in
            Button {
                model.select(.session(id: row.id), in: .sessionsList, on: model.selectedTab)
            } label: {
                SessionRowView(row: row, now: now)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("session-row-\(row.id)")
        }
        if state.failed {
            HStack {
                Text("kernel.nodeSessions.list.error").font(.subheadline).foregroundStyle(.secondary)
                Spacer()
                Button("kernel.nodeSessions.list.retry") { Task { await sessions.load(group, append: false) } }
                    .accessibilityIdentifier("sessions-retry-\(group.rawValue)")
            }
        } else if state.loading && !state.loaded {
            ProgressView().frame(maxWidth: .infinity)
        } else if state.cursor != nil {
            Button("kernel.nodeSessions.list.loadMore") { Task { await sessions.loadMore(group) } }
                .disabled(state.loading)
                .accessibilityIdentifier("sessions-more-\(group.rawValue)")
        }
    }

    @ViewBuilder
    private func older(now: Date) -> some View {
        Section {
            Button {
                Task { await sessions.openOlder() }
            } label: {
                HStack {
                    Text("kernel.nodeSessions.list.older").foregroundStyle(.primary)
                    Spacer()
                    Image(systemName: sessions.olderOpen ? "chevron.down" : "chevron.forward").foregroundStyle(.tertiary)
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("sessions-older")
            if sessions.olderOpen {
                let state = sessions.state(.older)
                if state.loaded && (state.rows ?? []).isEmpty {
                    Text("kernel.nodeSessions.list.olderEmpty").foregroundStyle(.secondary)
                }
                rowsAndState(.older, state: state, now: now)
            }
        }
    }
}

/// A row: status dot, title, folder · model · elapsed; a Needs you row says why in one line.
struct SessionRowView: View {
    let row: NodeSession
    let now: Date

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            StatusDot(status: row.status)
                .padding(.top, 7)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(verbatim: row.title.isEmpty ? (row.folder ?? String(row.prompt.prefix(80))) : row.title)
                        .font(.body.weight(.medium))
                        .foregroundStyle(.primary)
                        .lineLimit(2)
                    if row.isRecorded {
                        Text("native.sessions.recorded")
                            .font(.caption2.weight(.semibold))
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(.quaternary, in: Capsule())
                    }
                }
                Text(verbatim: row.subtitle(now: now))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                if row.waits && !row.ended {
                    Text(verbatim: waitingLine)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(LiaisonColor.accent)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 0)
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var waitingLine: String {
        if let code = row.reasonCode {
            let key = "kernel.nodeSessions.statusReason.\(code)"
            let text = NSLocalizedString(key, comment: "")
            if text != key, !text.contains("{{") { return text }
        }
        return WaitingReason.of(row.waitingReason).line
    }
}

/// The session's status as a small dot (the only colour Sessions uses besides Stop).
struct StatusDot: View {
    let status: String

    var body: some View {
        Circle()
            .fill(color)
            .frame(width: 9, height: 9)
            .accessibilityHidden(true)
    }

    private var color: Color {
        switch status {
        case "running", "queued": .green
        case "waiting", "needs_you": LiaisonColor.accent
        case "failed": .red
        case "paused": .orange
        default: .secondary
        }
    }
}
