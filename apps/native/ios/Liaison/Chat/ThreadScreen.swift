// SPDX-License-Identifier: FSL-1.1-ALv2
import QuickLook
import SwiftUI
@preconcurrency import LiaisonCore

/// A conversation destination: builds its model once per thread (or reply root) and
/// shows the conversation, or its replies screen when the link names a root.
struct ThreadDestination: View {
    let app: AppModel
    let threadId: String
    let replyRootId: String?
    @State private var model: ThreadModel?

    var body: some View {
        Group {
            if let model {
                ThreadScreen(app: app, model: model)
            } else {
                ProgressView().accessibilityIdentifier("thread-loading")
            }
        }
        .task(id: "\(threadId)|\(replyRootId ?? "")") {
            guard let made = app.makeThreadModel(threadId: threadId, rootId: replyRootId) else { return }
            model = made
            await Self.run(made)
        }
        .onDisappear { model?.stop() }
    }

    /// The conversation's work while it is on screen: its messages load, and its live agent
    /// turns follow the reducer. Structured: cancelling the caller (the screen left, or its
    /// task re-ran) ends the turns' stream, which closes the conversation in the core.
    static func run(_ made: ThreadModel) async {
        let turns = made.agentTurns.map { turns in Task { await turns.start() } }
        await withTaskCancellationHandler {
            await made.start()
            // Followed until the caller is cancelled.
            await turns?.value
        } onCancel: {
            turns?.cancel()
        }
    }
}

/// The conversation (or replies) screen: messages oldest at the top in a lazily built list
/// with stable ids, day separators, the composer on glass above the keyboard, and the
/// message actions, reactions and thread actions as native sheets and menus.
struct ThreadScreen: View {
    let app: AppModel
    @Bindable var model: ThreadModel
    @State private var position = ScrollPosition(edge: .bottom)
    /// The list has been put at its newest message once (paging back waits for it: a lazy
    /// list still refining its row heights can otherwise open off its end, or at the top
    /// where "loading older" pages the whole history in).
    @State private var positioned = false
    /// The reader is dragging or the list is still moving from their fling.
    @State private var userScrolling = false
    /// The newest row has been laid out on screen.
    @State private var newestShown = false
    @State private var actionsFor: ChatMessage?
    @State private var reactionsFor: ChatMessage?
    @State private var pickerFor: ChatMessage?
    @State private var confirmDelete: ChatMessage?
    @State private var editing: ChatMessage?
    @State private var confirmLeave = false
    @State private var showAbout = false
    @State private var previewURL: URL?
    @FocusState private var composerFocused: Bool
    @State private var assist: ComposerAssist?
    @Environment(\.scenePhase) private var scenePhase

    private var isReplies: Bool { model.rootId != nil }
    /// A chat with one agent reads like a chat: the person's turns as bubbles, the agent's as answers.
    private var chatStyle: MessageRow.ChatStyle { model.chatAgent != nil ? .agentChat : .log }

    var body: some View {
        messageList
            .overlay { placeholder }
            .overlay(alignment: .bottom) { newActivityPill }
            .safeAreaInset(edge: .bottom, spacing: 0) { bottomBar }
            .navigationTitle(isReplies ? Text("kernel.replyThreads.title") : Text(verbatim: model.title))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { toolbar }
            .toast($model.toast)
            .sheet(item: $actionsFor) { message in
                MessageActionsSheet(
                    message: message, canEdit: model.canEdit(message), canDelete: model.canDelete(message), inReplies: isReplies,
                    onReact: { emoji in Task { await model.toggleReaction(emoji, on: message) } },
                    onMoreReactions: { pickerFor = message },
                    onReply: { openReplies(message) },
                    onQuote: { model.quote(message); composerFocused = true },
                    onCopy: { UIPasteboard.general.string = ChatText.plain(message.content ?? "") },
                    onEdit: { beginEdit(message) },
                    onDelete: { confirmDelete = message })
            }
            .sheet(item: $reactionsFor) { message in
                ReactionsCard(
                    message: current(message), me: model.me,
                    onRemove: { emoji in Task { await model.toggleReaction(emoji, on: current(message)) } },
                    onAdd: { pickerFor = message })
            }
            .sheet(item: $pickerFor) { message in
                EmojiPickerSheet { emoji in Task { await model.toggleReaction(emoji, on: current(message)) } }
            }
            .sheet(isPresented: $showAbout) { aboutSheet }
            .alert("kernel.messageDeleteConfirmTitle", isPresented: deleteBinding, presenting: confirmDelete) { message in
                Button("kernel.common.cancel", role: .cancel) {}
                    .accessibilityIdentifier("delete-cancel")
                Button("kernel.common.delete", role: .destructive) { Task { await model.delete(message) } }
                    .accessibilityIdentifier("delete-confirm")
            } message: { _ in
                Text("kernel.messageDeleteConfirmBody")
            }
            .alert("kernel.leaveThisThread", isPresented: $confirmLeave) {
                Button("kernel.common.cancel", role: .cancel) {}
                Button("kernel.threadsUi.leave", role: .destructive) { Task { _ = await app.leaveThread(model.threadId) } }
                    .accessibilityIdentifier("leave-confirm")
            }
            .quickLookPreview($previewURL)
            .onAppear { model.appeared() }
            .onDisappear { model.visible = false }
    }

    private var deleteBinding: Binding<Bool> {
        Binding(get: { confirmDelete != nil }, set: { if !$0 { confirmDelete = nil } })
    }

    /// The message as it is now (a sheet opened on an older copy).
    private func current(_ message: ChatMessage) -> ChatMessage {
        model.messages.first { $0.id == message.id } ?? (model.root?.id == message.id ? model.root! : message)
    }

    // ---- list --------------------------------------------------------------------------

    private var messageList: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                // The agent a chat is with, once at the top of the conversation.
                if let agent = model.chatAgent, !isReplies, !model.hasOlder {
                    AgentChatHeader(agent: agent)
                }
                if let root = model.root {
                    row(root, grouped: false, showsReplies: false)
                    Divider().padding(.vertical, 8).accessibilityHidden(true)
                }
                if model.hasOlder {
                    HStack(spacing: 8) {
                        ProgressView()
                        Text("kernel.threadsUi.loadingOlderMessages").font(.footnote).foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 12)
                    .id("older")
                    .accessibilityIdentifier("loading-older")
                    .onAppear { if positioned { loadOlder() } }
                }
                ForEach(model.timeline) { item in
                    switch item {
                    case .day(let day): DaySeparator(day: day, quiet: chatStyle == .agentChat).id(item.id)
                    case .message(let message, let grouped):
                        row(message, grouped: grouped, showsReplies: !isReplies).id(item.id)
                            .hitchStall()
                            .onAppear { if item.id == model.timeline.last?.id { newestShown = true } }
                    }
                }
            }
            .scrollTargetLayout()
            // Each agent answering here streams into its own block at the foot: a few blocks,
            // outside the lazy stack, so their changing heights never re-estimate its rows.
            if let turns = model.agentTurns {
                VStack(alignment: .leading, spacing: 0) {
                    AgentConversationSection(
                        model: turns, desk: app.desk, style: chatStyle, agentName: { agentName($0) },
                        agentSeed: { id in model.detail?.participants.first { $0.isAgent && $0.agentId == id }?.id ?? id })
                }
            }
            Color.clear.frame(height: 4).id("bottom")
        }
        .scrollPosition($position)
        .defaultScrollAnchor(.bottom)
        .scrollDismissesKeyboard(.interactively)
        .onScrollPhaseChange { _, phase in userScrolling = phase.isScrolling }
        .onScrollGeometryChange(for: ScrollGeometry.self) { $0 } action: { old, new in
            func atBottom(_ g: ScrollGeometry) -> Bool {
                g.contentOffset.y + g.containerSize.height >= g.contentSize.height - 80
            }
            // Before the first positioning the list is left alone: following the content
            // height while the lazy rows still measure themselves loops the offset past
            // the end (a blank screen). After it, content that changed height under a
            // reader at the bottom (an image loaded, a message arrived, the composer grew,
            // the lazy list refined its estimates) keeps them at the bottom.
            // Never while the reader is scrolling: snapping back as rows above measure
            // themselves (tall agent turns) fights the finger and loops the layout.
            if positioned, !userScrolling, atBottom(old),
               new.contentSize.height != old.contentSize.height || new.containerSize.height != old.containerSize.height {
                position.scrollTo(edge: .bottom)
                // Only on a change: an observed write redraws the screen even with the same value,
                // and a streaming answer grows the content many times a second.
                if !model.atBottom { model.atBottom = true }
            } else if atBottom(new) != model.atBottom {
                model.atBottom = atBottom(new)
            }
        }
        .task(id: model.loaded) { await positionAtNewest() }
        .onChange(of: model.messages.last?.id) { _, _ in
            if model.atBottom { withAnimation(.snappy) { position.scrollTo(edge: .bottom) } }
        }
        .refreshable { await model.reload() }
        // On the list itself: an identifier on the screen would replace those of the
        // overlays and the composer beneath it.
        .accessibilityIdentifier(isReplies ? "replies-screen" : "thread-screen")
        .hitchProbe()
        .hitchAutoFling { [model] in
            for _ in 0..<40 where model.hasOlder { await model.loadOlder() }
            return !model.hasOlder
        }
    }

    @ViewBuilder
    private func row(_ message: ChatMessage, grouped: Bool, showsReplies: Bool) -> some View {
        if message.isAgent, !message.isDeleted, let turns = model.agentTurns {
            // An agent's reply is drawn as its turn (read once per version), in the message's
            // row: its file, reactions, replies link, time and actions stay.
            let named = message.authorName.isEmpty ? Self.named(message, agentName(message.agentId)) : message
            MessageRow(
                message: named, grouped: grouped, showsReplies: showsReplies,
                quoteVisible: message.quote.map(model.quoteVisible) ?? true, chat: model.chatClient,
                onActions: { if !message.pending { actionsFor = message } },
                onReactions: { reactionsFor = message },
                onReplies: { openReplies(message) },
                onOpenFile: { previewURL = $0 },
                turn: turns.persistedTurn(
                    id: message.id, agentId: message.agentId, content: message.content, metadataJSON: message.metadataJSON),
                desk: app.desk, style: chatStyle)
        } else if !message.isDeleted, let card = CallCards.shared.cardOfJson(metadataJson: message.metadataJSON) {
            // A call's card (ui:call-card): status, people, and the documents for its members.
            CallCardRow(meta: card, me: model.me) { id in
                model.detail?.participants.first { $0.id == id }?.name ?? ""
            }
            .padding(.vertical, 4)
        } else {
            plainRow(message, grouped: grouped, showsReplies: showsReplies)
        }
    }

    private static func named(_ message: ChatMessage, _ name: String) -> ChatMessage {
        var copy = message
        copy.authorName = name
        return copy
    }

    /// The agent's name from the conversation's participants.
    private func agentName(_ agentId: String?) -> String {
        model.detail?.participants.first { $0.isAgent && $0.agentId == agentId }?.name ?? L10n.t("native.agent.fallbackName")
    }

    private func plainRow(_ message: ChatMessage, grouped: Bool, showsReplies: Bool) -> some View {
        MessageRow(
            message: message, grouped: grouped, showsReplies: showsReplies,
            quoteVisible: message.quote.map(model.quoteVisible) ?? true, chat: model.chatClient,
            onActions: { if !message.isDeleted && !message.pending { actionsFor = message } },
            onReactions: { reactionsFor = message },
            onReplies: { openReplies(message) },
            onOpenFile: { previewURL = $0 },
            style: chatStyle)
    }

    private func positionAtNewest() async {
        guard model.loaded, !positioned else { return }
        guard model.timeline.last != nil else {
            positioned = true
            return
        }
        // Until the newest row is on screen (bounded): the rows measure themselves as
        // they appear, and each pass lands closer to the real end.
        for _ in 0..<20 {
            position.scrollTo(edge: .bottom)
            try? await Task.sleep(for: .milliseconds(150))
            if newestShown { break }
        }
        position.scrollTo(edge: .bottom)
        model.atBottom = true
        positioned = true
    }

    private func loadOlder() {
        let anchor = model.messages.first?.id
        Task {
            await model.loadOlder()
            if let anchor { position.scrollTo(id: anchor, anchor: .top) }
        }
    }

    @ViewBuilder
    private var placeholder: some View {
        if model.messages.isEmpty && model.root == nil {
            if !model.loaded {
                ProgressView().accessibilityIdentifier("thread-loading")
            } else if model.failure != nil {
                ErrorState(title: "native.shell.loadFailed", id: "thread-error") { Task { await model.reload() } }
            } else if !isReplies {
                EmptyState(title: "kernel.threadsUi.noMessagesYetStartTheConversation", systemImage: "bubble.left", id: "thread-empty")
            }
        }
    }

    @ViewBuilder
    private var newActivityPill: some View {
        if model.newActivityBelow {
            Button {
                model.jumpedToBottom()
                withAnimation(.snappy) { position.scrollTo(edge: .bottom) }
            } label: {
                Label("kernel.threadsUi.newActivityBelow", systemImage: "arrow.down")
                    .font(.subheadline.weight(.medium))
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
            }
            .buttonStyle(.glass)
            .padding(.bottom, 8)
            .transition(.move(edge: .bottom).combined(with: .opacity))
            .accessibilityIdentifier("new-activity-below")
        }
    }

    // ---- composer ----------------------------------------------------------------------

    private var bottomBar: some View {
        VStack(alignment: .leading, spacing: 2) {
            if let line = model.typingLine {
                Text(verbatim: line)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 20)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("typing-indicator")
            }
            if !model.connected {
                Label("kernel.reconnecting", systemImage: "arrow.triangle.2.circlepath")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 20)
                    .accessibilityIdentifier("reconnecting")
            }
            if model.composer.sendQueued {
                Text("kernel.filesUi.sendQueuedUntilUploaded")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 20)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let quoted = model.pendingQuote, editing == nil { quoteBar(quoted) }
            ChatComposer(
                composer: model.composer, placeholder: isReplies ? "kernel.replyThreads.replyPlaceholder" : "kernel.writeAMessage",
                editing: editing,
                onSend: { Task { await model.send() } },
                onSaveEdit: saveEdit,
                onCancelEdit: cancelEdit,
                focus: $composerFocused,
                assist: assist)
                .task {
                    // Files shared from another app (Chats' banner) land in the first conversation opened after.
                    for file in SharedInbox.shared.take() {
                        model.composer.attach(fileAt: file.url, filename: file.filename)
                        SharedInbox.shared.discard(file)
                    }
                    guard assist == nil else { return }
                    let composer = model.composer
                    assist = app.makeAssist(getText: { composer.text }, setText: { composer.text = $0 })
                    await assist?.load()
                }
                .onDisappear { assist?.leave() }
                .onChange(of: scenePhase) { _, phase in
                    // Backgrounded or locked: the take is dropped and the mic released.
                    if phase != .active { assist?.leave() }
                }
        }
    }

    /// "Quoting Amina" with the excerpt and a remove control, above the composer.
    private func quoteBar(_ quoted: ChatMessage) -> some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: String(format: String(localized: "kernel.replyThreads.quoting"), DisplayName.of(quoted.authorName)))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(LiaisonColor.accent)
                Text(verbatim: ChatText.plain(quoted.content ?? ""))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button { model.removeQuote() } label: {
                Image(systemName: "xmark.circle.fill").font(.title3).foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("kernel.replyThreads.removeQuote"))
            .accessibilityIdentifier("composer.quote.remove")
        }
        .padding(10)
        .background(Color(uiColor: .secondarySystemFill), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .padding(.horizontal, 12)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("composer.quote")
    }

    @State private var draftBeforeEdit = ""

    private func beginEdit(_ message: ChatMessage) {
        draftBeforeEdit = model.composer.text
        editing = message
        model.composer.text = message.content ?? ""
        composerFocused = true
    }

    private func saveEdit() {
        guard let message = editing else { return }
        let text = model.composer.text
        Task {
            if await model.edit(message, to: text) {
                editing = nil
                model.composer.text = draftBeforeEdit
            }
        }
    }

    private func cancelEdit() {
        editing = nil
        model.composer.text = draftBeforeEdit
    }

    private func openReplies(_ message: ChatMessage) {
        guard !isReplies else { return }
        app.push(.thread(id: model.threadId, replyRootId: message.id, focusMessageId: nil), on: app.selectedTab)
    }

    // ---- header and thread actions -----------------------------------------------------

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        if !isReplies {
            ToolbarItem(placement: .principal) {
                HStack(spacing: 8) {
                    if model.isChannel {
                        ChannelGlyph(threadId: model.threadId, baseSize: 24)
                            .accessibilityIdentifier("thread-channel-glyph")
                    }
                    VStack(spacing: 0) {
                        Text(verbatim: model.title)
                            .font(.headline)
                            .lineLimit(1)
                            .accessibilityIdentifier("thread-title")
                        if let subtitle = subtitle {
                            Text(verbatim: subtitle)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .accessibilityIdentifier("thread-subtitle")
                        }
                    }
                }
                .accessibilityElement(children: .combine)
            }
            if let entry = callEntry {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Task { await entry.calls.call(threadId: model.threadId, server: entry.server, context: entry.context) }
                    } label: {
                        Image(systemName: "phone")
                    }
                    .accessibilityLabel(Text(verbatim: entry.label))
                    .accessibilityIdentifier("thread-call")
                }
            }
            ToolbarItem(placement: .topBarTrailing) { threadMenu }
        }
    }

    /// The Call control: shown when the server offers calls and the conversation can hold
    /// one (another human in it). A 1:1 rings the other person; a group rings nobody.
    private var callEntry: (calls: CallsController, server: String, context: CallContext, label: String)? {
        guard let calls = app.calls, let server = app.current?.origin, calls.available[server] == true,
              let detail = model.detail,
              CallLogic.canCall(type: detail.type, people: detail.participants, me: model.me) else { return nil }
        let others = CallLogic.otherHumans(detail.participants, me: model.me)
        let group = others.count >= 2
        let label = group
            ? String(localized: "calls.ui.callGroup")
            : String(format: String(localized: "calls.ui.callPerson"), DisplayName.of(others[0].name))
        return (calls, server, CallContext(title: model.title, group: group, ringable: others), label)
    }

    private var subtitle: String? {
        if model.agentWorking { return String(localized: "native.chat.agentWorking") }
        let online = model.onlineCount
        return online > 0 ? String(format: String(localized: "native.chat.onlineCount"), String(online)) : nil
    }

    private var listRow: ThreadRow? { app.threads.rows.first { $0.id == model.threadId } }

    private var threadMenu: some View {
        let pinned = listRow?.isPinnedByUser ?? model.detail?.isPinnedByUser ?? false
        let muted = listRow?.isMuted ?? model.detail?.isMuted ?? false
        let id = model.threadId
        return Menu {
            Button { Task { _ = await app.setThreadState(id, pinned: !pinned) } } label: {
                Label(pinned ? "kernel.threadsUi.unpin" : "kernel.threadsUi.pin", systemImage: pinned ? "pin.slash" : "pin")
            }
            .accessibilityIdentifier("thread-action-pin")
            Button { Task { _ = await app.setThreadState(id, muted: !muted) } } label: {
                Label(muted ? "kernel.threadsUi.unmute" : "kernel.threadsUi.mute", systemImage: muted ? "bell" : "bell.slash")
            }
            .accessibilityIdentifier("thread-action-mute")
            Button {
                Task {
                    if await app.setThreadState(id, archived: true) { app.setPath(Array(app.path(for: app.selectedTab).dropLast()), for: app.selectedTab) }
                }
            } label: {
                Label("kernel.threadsUi.archiveThread", systemImage: "archivebox")
            }
            .accessibilityIdentifier("thread-action-archive")
            if model.isChannel {
                Button { showAbout = true } label: { Label("kernel.common.description", systemImage: "info.circle") }
                    .accessibilityIdentifier("thread-action-about")
            }
            Divider()
            Button(role: .destructive) { confirmLeave = true } label: {
                Label("kernel.threadsUi.leaveThread", systemImage: "rectangle.portrait.and.arrow.right")
            }
            .accessibilityIdentifier("thread-action-leave")
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .accessibilityLabel(Text("kernel.threadActions"))
        .accessibilityIdentifier("thread-actions")
    }

    private var aboutSheet: some View {
        NavigationStack {
            List {
                if let topic = model.detail?.topic, !topic.isEmpty {
                    Section("kernel.threadTopic") { Text(verbatim: topic) }
                }
                Section("kernel.common.description") {
                    if let text = model.detail?.description, !text.isEmpty {
                        Text(verbatim: text)
                    } else {
                        Text("native.chat.noDescription").foregroundStyle(.secondary)
                    }
                }
                Section("kernel.members") {
                    ForEach(model.detail?.participants ?? []) { person in
                        Label { Text(verbatim: DisplayName.of(person.name)) } icon: {
                            Avatar(name: DisplayName.of(person.name), isAgent: person.isAgent, seed: person.avatarSeed, baseSize: 28)
                        }
                    }
                }
            }
            .navigationTitle(Text(verbatim: model.title))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("kernel.done") { showAbout = false }
                }
            }
        }
        .accessibilityIdentifier("thread-about")
    }
}

/// The message actions: the favourite reactions and the full picker, then Reply in thread,
/// Quote, Copy text, Edit (own messages) and Delete (own, or any for a thread admin).
struct MessageActionsSheet: View {
    let message: ChatMessage
    let canEdit: Bool
    let canDelete: Bool
    let inReplies: Bool
    let onReact: (String) -> Void
    let onMoreReactions: () -> Void
    let onReply: () -> Void
    let onQuote: () -> Void
    let onCopy: () -> Void
    let onEdit: () -> Void
    let onDelete: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(EmojiCatalog.favourites, id: \.self) { emoji in
                                Button { act { onReact(emoji) } } label: {
                                    Text(verbatim: emoji).font(.title2).frame(minWidth: 44, minHeight: 44)
                                }
                                .buttonStyle(.glass)
                                .buttonBorderShape(.circle)
                                .accessibilityIdentifier("react-\(emoji)")
                            }
                            Button { act(onMoreReactions) } label: {
                                Image(systemName: "face.smiling").font(.title3).frame(minWidth: 44, minHeight: 44)
                            }
                            .buttonStyle(.glass)
                            .buttonBorderShape(.circle)
                            .accessibilityLabel(Text("kernel.addReaction"))
                            .accessibilityIdentifier("react-more")
                        }
                        .padding(.vertical, 4)
                    }
                }
                Section {
                    if !inReplies {
                        actionRow("kernel.replyThreads.replyInThread", "arrowshape.turn.up.left", "action-reply", onReply)
                    }
                    actionRow("kernel.replyThreads.quote", "text.quote", "action-quote", onQuote)
                    actionRow("kernel.threadsUi.copyText", "doc.on.doc", "action-copy", onCopy)
                    if canEdit { actionRow("kernel.common.edit", "pencil", "action-edit", onEdit) }
                    if canDelete {
                        Button(role: .destructive) { act(onDelete) } label: { Label("kernel.common.delete", systemImage: "trash") }
                            .accessibilityIdentifier("action-delete")
                    }
                }
            }
            .navigationTitle("native.chat.messageActions")
            .navigationBarTitleDisplayMode(.inline)
        }
        // Reactions and up to five actions: at .medium the last row (Delete) was cut off by the
        // sheet's edge on a 6.3" phone, so the sheet opens tall enough for all of them.
        .presentationDetents([.fraction(0.75), .large])
        .accessibilityIdentifier("message-actions")
    }

    private func actionRow(_ title: LocalizedStringKey, _ symbol: String, _ id: String, _ action: @escaping () -> Void) -> some View {
        Button { act(action) } label: { Label(title, systemImage: symbol) }
            .accessibilityIdentifier(id)
    }

    /// Closes the sheet first, then acts (a follow-up sheet or alert can then show).
    private func act(_ action: @escaping () -> Void) {
        dismiss()
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(350))
            action()
        }
    }
}

/// Who reacted with what; the user's own reactions can be removed, and one added.
struct ReactionsCard: View {
    let message: ChatMessage
    let me: String
    let onRemove: (String) -> Void
    let onAdd: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                ForEach(message.reactions) { reaction in
                    Section {
                        ForEach(reaction.users) { user in
                            HStack {
                                Text(verbatim: DisplayName.of(user.name))
                                Spacer(minLength: 8)
                                if user.id == me {
                                    Button("kernel.common.remove") {
                                        onRemove(reaction.emoji)
                                        dismiss()
                                    }
                                    .accessibilityIdentifier("reaction-remove-\(reaction.emoji)")
                                }
                            }
                        }
                    } header: {
                        Text(verbatim: [reaction.shown, String(reaction.count)].joined(separator: "  "))
                            .font(.title3)
                    }
                }
                Section {
                    Button {
                        dismiss()
                        Task { @MainActor in
                            try? await Task.sleep(for: .milliseconds(350))
                            onAdd()
                        }
                    } label: { Label("kernel.addReaction", systemImage: "face.smiling") }
                        .accessibilityIdentifier("reaction-add")
                }
            }
            .navigationTitle("kernel.threadsUi.reactionsTitle")
            .navigationBarTitleDisplayMode(.inline)
        }
        .presentationDetents([.medium, .large])
        .accessibilityIdentifier("reactions-card")
    }
}
