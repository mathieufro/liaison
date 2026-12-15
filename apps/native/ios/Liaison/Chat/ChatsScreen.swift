// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// Chats: the conversations in the web's sections (Agents, Unread, Direct messages,
/// Channels), searchable, with swipe and long-press actions, a compose menu (New message,
/// New channel) and the archived threads. Cached rows first, then fresh; the socket keeps
/// them current.
struct ChatsScreen: View {
    let model: AppModel
    /// The split view's selection on iPad; nil on iPhone.
    var selection: Binding<AppDestination?>?
    @State private var query = ""
    @State private var showAllChannels = false

    private var me: String { model.meId }

    var body: some View {
        let state = model.threads
        let sections = ChatSections.build(
            rows: state.rows, me: me, myName: model.profile?.name ?? "", query: query, showAllChannels: showAllChannels)
        let mentioned = model.mentionedThreadIds
        SelectableList(selection: selection) {
            if !sections.agents.isEmpty {
                Section {
                    ForEach(sections.agents) { entry in
                        chatRow(entry.row, mentioned: mentioned, mine: entry.mine)
                    }
                } header: { header("kernel.chatsList.agents", id: "chats-section-agents") }
            }
            if !sections.unread.isEmpty {
                Section {
                    ForEach(sections.unread) { chatRow($0, mentioned: mentioned) }
                } header: { header("kernel.chatsList.unread", id: "chats-section-unread") }
            }
            if !sections.directMessages.isEmpty {
                Section {
                    ForEach(sections.directMessages) { chatRow($0, mentioned: mentioned) }
                } header: { header("kernel.directMessages", id: "chats-section-dms") }
            }
            if !sections.channels.isEmpty || !sections.foldedChannels.isEmpty {
                Section {
                    ForEach(sections.channels) { chatRow($0, mentioned: mentioned) }
                    if !sections.foldedChannels.isEmpty {
                        Button {
                            withAnimation(.snappy) { showAllChannels = true }
                        } label: {
                            Text(String(format: sections.foldedChannels.count == 1 ? String(localized: "kernel.chatsList.moreChannelsOne") : String(localized: "kernel.chatsList.moreChannelsMany"), String(sections.foldedChannels.count)))
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(LiaisonColor.accent)
                        }
                        .accessibilityIdentifier("chats-more-channels")
                    }
                } header: { header("kernel.channels", id: "chats-section-channels") }
            }
        }
        .listStyle(.plain)
        .safeAreaInset(edge: .top) {
            let waiting = SharedInbox.shared.pending.count
            if waiting > 0 { SharedInBanner(count: waiting) { SharedInbox.shared.cancel() } }
        }
        .accessibilityIdentifier("threads-list")
        .overlay { placeholder(state, sections: sections) }
        .searchable(text: $query, prompt: Text("kernel.searchThreads"))
        .refreshable { await model.refreshThreads() }
        .navigationTitle("kernel.chats")
        .navigationBarTitleDisplayMode(.large)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button { open(.newConversation(channel: false)) } label: {
                        Label("kernel.newConversation.newMessage", systemImage: "square.and.pencil")
                    }
                    .accessibilityIdentifier("chats-new-message")
                    Button { open(.newConversation(channel: true)) } label: {
                        Label("kernel.newConversation.newChannel", systemImage: "number")
                    }
                    .accessibilityIdentifier("chats-new-channel")
                    Divider()
                    Button { open(.archivedThreads) } label: {
                        Label("kernel.archivedThreads", systemImage: "archivebox")
                    }
                    .accessibilityIdentifier("chats-archived")
                } label: {
                    Image(systemName: "square.and.pencil")
                }
                .accessibilityLabel(Text("native.chat.compose"))
                .accessibilityIdentifier("chats-compose")
            }
        }
        .toast(Binding(get: { model.chatToast }, set: { model.chatToast = $0 }))
    }

    private func header(_ title: LocalizedStringKey, id: String) -> some View {
        Text(title)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.secondary)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier(id)
    }

    private func open(_ destination: AppDestination) {
        if selection != nil {
            model.setPath([destination], for: .threads)
        } else {
            model.push(destination, on: .threads)
        }
    }

    private func chatRow(_ row: ThreadRow, mentioned: Set<String>, mine: Bool = false) -> some View {
        NavigationLink(value: AppDestination.thread(id: row.id, replyRootId: nil, focusMessageId: nil)) {
            ChatRowView(row: row, me: me, mentioned: mentioned.contains(row.id), mine: mine)
        }
        // Messages and Mail rows carry no chevron: the whole row is the way in.
        .navigationLinkIndicatorVisibility(.hidden)
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            if row.unreadCount > 0 {
                Button { Task { await model.markThreadRead(row.id) } } label: {
                    Label("kernel.homeRowMarkAsRead", systemImage: "envelope.open")
                }
                .tint(LiaisonColor.accent)
            }
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button { Task { _ = await model.setThreadState(row.id, pinned: !row.isPinnedByUser) } } label: {
                Label(row.isPinnedByUser ? "kernel.threadsUi.unpin" : "kernel.threadsUi.pin", systemImage: row.isPinnedByUser ? "pin.slash" : "pin")
            }
            .tint(.gray)
        }
        .contextMenu {
            Button { Task { _ = await model.setThreadState(row.id, pinned: !row.isPinnedByUser) } } label: {
                Label(row.isPinnedByUser ? "kernel.threadsUi.unpin" : "kernel.threadsUi.pin", systemImage: row.isPinnedByUser ? "pin.slash" : "pin")
            }
            Button { Task { _ = await model.setThreadState(row.id, muted: !row.isMuted) } } label: {
                Label(row.isMuted ? "kernel.threadsUi.unmute" : "kernel.threadsUi.mute", systemImage: row.isMuted ? "bell" : "bell.slash")
            }
            Button { Task { _ = await model.setThreadState(row.id, archived: true) } } label: {
                Label("kernel.threadsUi.archiveThread", systemImage: "archivebox")
            }
        }
    }

    @ViewBuilder
    private func placeholder(_ state: ListState<ThreadRow>, sections: ChatSections) -> some View {
        if sections.isEmpty {
            if !state.loaded {
                ProgressView().accessibilityIdentifier("threads-loading")
            } else if let failure = state.failure, failure != .offline, state.rows.isEmpty {
                ErrorState(title: "native.shell.loadFailed", id: "threads-error") { Task { await model.refreshThreads() } }
            } else if !query.trimmingCharacters(in: .whitespaces).isEmpty {
                EmptyState(title: "native.chat.noThreadsMatch", systemImage: "magnifyingglass", id: "threads-no-match")
            } else {
                EmptyState(title: "native.shell.threadsEmptyTitle", systemImage: "bubble.left.and.bubble.right", message: "native.shell.threadsEmpty", id: "threads-empty")
            }
        }
    }
}

/// One conversation row: avatar or channel mark, name, last activity, a one-line preview,
/// pinned and muted marks, and the unread count ("@" when the user was mentioned).
struct ChatRowView: View {
    let row: ThreadRow
    let me: String
    let mentioned: Bool
    var mine = false
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let kind = Conversation.kind(row, me: me)
        let name = Conversation.name(row, me: me)
        let stacked = typeSize.isAccessibilitySize
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(alignment: .center, spacing: 12))
        layout {
            leading(kind: kind, name: name, seed: Conversation.others(row.participants, me: me).first?.avatarSeed).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(verbatim: name)
                        .font(.body.weight(ChatSections.needsReading(row) ? .semibold : .regular))
                        .foregroundStyle(.primary)
                        .lineLimit(stacked ? nil : 1)
                        .fixedSize(horizontal: false, vertical: stacked)
                    if mine {
                        Text("kernel.chatsList.yours")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(LiaisonColor.accent)
                    }
                    if row.isPinned || row.isPinnedByUser {
                        Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.secondary)
                            .accessibilityLabel(Text("kernel.pinned"))
                    }
                    if row.isMuted {
                        Image(systemName: "bell.slash.fill").font(.caption2).foregroundStyle(.secondary)
                            .accessibilityLabel(Text("kernel.muted"))
                    }
                    Spacer(minLength: 4)
                    if let date = row.lastActivity, !stacked {
                        Text(verbatim: ShortTime.string(date))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                HStack(alignment: .top, spacing: 6) {
                    if let preview = previewLine(kind: kind) {
                        Text(verbatim: preview)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .lineLimit(stacked ? 3 : 1)
                    }
                    Spacer(minLength: 4)
                    if row.unreadCount > 0 { unreadBadge }
                }
                if let date = row.lastActivity, stacked {
                    Text(verbatim: ShortTime.string(date))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("thread-\(row.id)")
    }

    @ViewBuilder
    private func leading(kind: ConversationKind, name: String, seed: String?) -> some View {
        switch kind {
        case .channel:
            ChannelGlyph(threadId: row.id)
        case .agentDM:
            Avatar(name: name, isAgent: true, seed: seed, baseSize: 40)
        case .peopleDM:
            Avatar(name: name, seed: seed, baseSize: 40)
        }
    }

    /// The last message: "Name: text" in a group or a channel, the text alone in a DM.
    private func previewLine(kind: ConversationKind) -> String? {
        guard let text = row.preview, !text.isEmpty else { return nil }
        let isGroup: Bool = {
            if case .channel = kind { return true }
            return Conversation.others(row.participants, me: me).count > 1
        }()
        guard isGroup, let author = row.lastAuthorName, !author.isEmpty else { return text }
        let label = row.lastAuthorId == me && !row.lastAuthorIsAgent ? String(localized: "native.chat.you") : DisplayName.of(author)
        return String(format: String(localized: "native.chat.previewWithAuthor"), label, text)
    }

    private var unreadBadge: some View {
        let count = String(format: String(localized: "kernel.chatsList.unreadCount"), String(row.unreadCount))
        return HStack(spacing: 2) {
            if mentioned { Image(systemName: "at").font(.caption2.weight(.bold)) }
            Text(row.unreadCount, format: .number).font(.caption.weight(.semibold)).monospacedDigit()
        }
        .foregroundStyle(row.isMuted ? Color.secondary : LiaisonColor.onAccent)
        .padding(.horizontal, 7)
        .padding(.vertical, 2)
        .background(row.isMuted ? Color(uiColor: .tertiarySystemFill) : LiaisonColor.accent, in: Capsule())
        .fixedSize()
        .accessibilityLabel(Text(verbatim: mentioned ? "@ " + count : count))
        .accessibilityIdentifier("thread-\(row.id)-unread")
    }
}

/// A channel's "#" tile: a white glyph on the channel's own tint (the avatar palette seeded by
/// its id, `BrandColours.channelTint`), a rounded square beside the people's discs. On the
/// selected row (iPad split, accent fill) a light ring keeps it apart from the selection.
struct ChannelGlyph: View {
    let threadId: String
    var baseSize: CGFloat = 40
    @Environment(\.backgroundProminence) private var prominence
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    private var size: CGFloat { min(baseSize * scale, baseSize * 2) }

    var body: some View {
        let selected = prominence == .increased
        let shape = RoundedRectangle(cornerRadius: size * Avatar.squareCornerFraction, style: .continuous)
        Image(systemName: "number")
            .font(.system(size: size * 0.46, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(LiaisonColor.channel(threadId), in: shape)
            .overlay { if selected { shape.stroke(.white.opacity(0.7), lineWidth: 1.5) } }
            .accessibilityHidden(true)
    }
}
