// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// "New message" / "New channel" as a pushed screen: the "To" field with chips, existing
/// conversations first, then agents and people; a channel also takes its name.
struct NewConversationScreen: View {
    let app: AppModel
    let isChannel: Bool
    @State private var model: NewConversationModel?

    var body: some View {
        Group {
            if let model {
                NewConversationForm(app: app, model: model)
            } else {
                ProgressView()
            }
        }
        .task {
            guard model == nil, let client = app.client else { return }
            let made = NewConversationModel(isChannel: isChannel, me: app.meId, chat: client.chat) { [weak app] in
                app?.threads.rows ?? []
            }
            model = made
            made.begin()
        }
    }
}

private struct NewConversationForm: View {
    let app: AppModel
    @Bindable var model: NewConversationModel
    @FocusState private var focused: Bool

    private var me: String { app.meId }
    private var destination: AppDestination { .newConversation(channel: model.isChannel) }

    var body: some View {
        List {
            if model.isChannel {
                Section {
                    TextField("kernel.threadTitle", text: $model.channelTitle)
                        .accessibilityIdentifier("new-channel-title")
                    Toggle("kernel.newConversation.public", isOn: $model.discoverable)
                        .accessibilityIdentifier("new-channel-public")
                }
            }
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    if !model.chosen.isEmpty {
                        FlowLayout(spacing: 6) {
                            ForEach(model.chosen) { chip($0) }
                        }
                    }
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("kernel.to").foregroundStyle(.secondary)
                        TextField("native.chat.toPlaceholder", text: $model.query)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .focused($focused)
                            .accessibilityIdentifier("new-conversation-to")
                    }
                }
            }
            if !model.conversations.isEmpty {
                Section("native.chat.existingConversations") {
                    ForEach(model.conversations) { row in
                        Button { app.openThread(row.id, replacing: destination) } label: {
                            ChatRowView(row: row, me: me, mentioned: false)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("new-conversation-existing-\(row.id)")
                    }
                }
            }
            if !model.agents.isEmpty {
                Section("kernel.newConversation.agents") {
                    ForEach(model.agents) { candidate($0) }
                }
            }
            if !model.people.isEmpty {
                Section("kernel.newConversation.people") {
                    ForEach(model.people) { candidate($0) }
                }
            }
            if let failure = model.failure {
                Section {
                    Text(verbatim: failure).foregroundStyle(.secondary)
                        .accessibilityIdentifier("new-conversation-error")
                }
            }
        }
        .navigationTitle(model.isChannel ? LocalizedStringKey("kernel.newConversation.newChannel") : LocalizedStringKey("kernel.newConversation.newMessageTitle"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button {
                    Task {
                        if let id = await model.create() { app.openThread(id, replacing: destination) }
                    }
                } label: {
                    if model.working { ProgressView() } else { Text("native.chat.start") }
                }
                .disabled(!model.canStart)
                .accessibilityIdentifier("new-conversation-start")
            }
        }
        .onAppear { focused = !model.isChannel }
        .accessibilityIdentifier(model.isChannel ? "new-channel" : "new-message")
    }

    private func chip(_ candidate: MentionCandidate) -> some View {
        Button { model.unchoose(candidate) } label: {
            HStack(spacing: 4) {
                Text(verbatim: DisplayName.of(candidate.label)).font(.subheadline.weight(.medium))
                Image(systemName: "xmark").font(.caption2.weight(.bold))
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(LiaisonColor.accentWash, in: Capsule())
            .foregroundStyle(LiaisonColor.accent)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(String(format: String(localized: "native.chat.removeRecipient"), DisplayName.of(candidate.label))))
        .accessibilityIdentifier("new-conversation-chip-\(candidate.id)")
    }

    private func candidate(_ candidate: MentionCandidate) -> some View {
        Button { model.choose(candidate) } label: {
            HStack(spacing: 12) {
                Avatar(name: DisplayName.of(candidate.label), isAgent: candidate.kind == .agent, seed: candidate.id, baseSize: 34)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: DisplayName.of(candidate.label)).foregroundStyle(.primary)
                    if let secondary = candidate.secondaryLabel {
                        Text(verbatim: secondary).font(.caption).foregroundStyle(.secondary)
                    }
                }
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("new-conversation-candidate-\(candidate.id)")
    }
}

/// Archived threads, each with Unarchive.
struct ArchivedThreadsScreen: View {
    let app: AppModel
    @State private var rows: [ThreadRow] = []
    @State private var loaded = false
    @State private var failed = false

    private var me: String { app.meId }

    var body: some View {
        List {
            ForEach(rows) { row in
                HStack {
                    ChatRowView(row: row, me: me, mentioned: false)
                    Button("native.chat.unarchive") { Task { await unarchive(row) } }
                        .buttonStyle(.bordered)
                        .accessibilityIdentifier("unarchive-\(row.id)")
                }
            }
        }
        .listStyle(.plain)
        .accessibilityIdentifier("archived-threads")
        .overlay {
            if rows.isEmpty {
                if !loaded {
                    ProgressView()
                } else if failed {
                    ErrorState(title: "native.shell.loadFailed", id: "archived-error") { Task { await load() } }
                } else {
                    EmptyState(title: "kernel.threadsUi.noArchivedThreads", systemImage: "archivebox", id: "archived-empty")
                }
            }
        }
        .refreshable { await load() }
        .task { await load() }
        .navigationTitle("kernel.archivedThreads")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func load() async {
        guard let client = app.client else { return }
        do {
            rows = try await client.chat.fetchThreads(archived: true)
            failed = false
        } catch {
            failed = true
        }
        loaded = true
    }

    private func unarchive(_ row: ThreadRow) async {
        let before = rows
        rows.removeAll { $0.id == row.id }
        if !(await app.setThreadState(row.id, archived: false)) { rows = before }
    }
}
