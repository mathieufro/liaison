// SPDX-License-Identifier: FSL-1.1-ALv2
@preconcurrency import LiaisonCore
import SwiftUI

/// One message in a conversation: author and time (unless it continues its author's
/// group), the text with mention chips, "(edited)", attachments, reactions and the reply
/// count. A tap or a long press opens the message actions. An agent's reply passes its
/// `turn`: the turn (thinking, tools, cards, answer) takes the text's place, and everything
/// else stays (file, reactions, replies link, time, the actions; for VoiceOver on its
/// author line, since the turn's own controls stay reachable one by one).
struct MessageRow: View {
    let message: ChatMessage
    let grouped: Bool
    var showsReplies = true
    /// The quoted message still stands (a deleted one's excerpt is never shown).
    var quoteVisible = true
    let chat: ChatClient
    let onActions: () -> Void
    let onReactions: () -> Void
    let onReplies: () -> Void
    let onOpenFile: (URL) -> Void
    /// An agent's reply drawn as its turn.
    var turn: AgentTurn?
    var desk: AgentDesk?
    /// How the conversation draws its turns (a chat with one agent: bubbles and answers).
    var style: ChatStyle = .log
    @ScaledMetric(relativeTo: .body) private var avatarSize: CGFloat = MessageRow.logAvatarSize
    @Environment(\.colorSchemeContrast) private var contrast

    /// How a conversation draws its turns: a team log, or a chat with one agent.
    enum ChatStyle: Equatable {
        case log
        case agentChat
    }

    /// How one message sits in its conversation.
    enum RowLayout: Equatable {
        /// Avatar column, author line, the message (team threads, DMs between people).
        case log
        /// The person's turn in a chat with an agent: a tinted bubble at the trailing edge.
        case userBubble
        /// The agent's answer in a chat with it: full-width body text, no author line.
        case agentAnswer
    }

    static func rowLayout(_ message: ChatMessage, style: ChatStyle) -> RowLayout {
        guard style == .agentChat, !message.isSystem else { return .log }
        return message.isAgent ? .agentAnswer : .userBubble
    }

    /// A team log's author picture (a rounded square, as Slack draws it), and the gaps: lines of
    /// one author's group sit `groupedGap` apart, groups `groupGap`.
    static let logAvatarSize: CGFloat = 36
    static let groupedGap: CGFloat = 2
    static let groupGap: CGFloat = 12

    /// The widest a person's bubble grows, of the conversation's width.
    static let bubbleWidthFraction: CGFloat = 0.8
    static let bubbleRadius: CGFloat = 18

    private var layoutKind: RowLayout { Self.rowLayout(message, style: style) }

    /// A turn always shows its author line: it carries the row's VoiceOver actions.
    private var showsHeader: Bool { !grouped || turn != nil }

    @ViewBuilder
    var body: some View {
        if turn != nil || layoutKind == .agentAnswer {
            layout
                .onLongPressGesture(perform: onActions)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("message-\(message.id)")
        } else if layoutKind == .userBubble {
            // No name on screen: VoiceOver reads who wrote the turn, then what it says.
            layout
                .onTapGesture(perform: onActions)
                .onLongPressGesture(perform: onActions)
                .accessibilityElement(children: .combine)
                .accessibilityLabel(Text(verbatim: DisplayName.of(message.authorName)))
                .accessibilityValue(spokenContent)
                .accessibilityAction(named: Text("native.chat.messageActions"), onActions)
                .accessibilityActions { innerActionButtons }
                .accessibilityIdentifier("message-\(message.id)")
        } else {
            layout
                .onTapGesture(perform: onActions)
                .onLongPressGesture(perform: onActions)
                .accessibilityElement(children: .combine)
                .accessibilityAction(named: Text("native.chat.messageActions"), onActions)
                .accessibilityActions { innerActionButtons }
                .accessibilityIdentifier("message-\(message.id)")
        }
    }

    /// A bubble's words as VoiceOver reads them (after the author).
    private var spokenContent: Text {
        if message.isDeleted { return Text("kernel.messageDeleted") }
        let words = Text(verbatim: ChatText.plain(message.content ?? ""))
        guard message.editedAt != nil else { return words }
        return words + Text(verbatim: " ") + Text("kernel.threadsUi.edited")
    }

    @ViewBuilder private var innerActionButtons: some View {
        // The row reads as one element, so what sits inside it (reaction chips, the
        // replies link, files) is reached as named actions.
        ForEach(Self.innerActions(message, showsReplies: showsReplies)) { action in
            Button(action.label) { perform(action.kind) }
        }
    }

    private var layout: some View {
        Group {
            switch layoutKind {
            case .log: logLayout
            case .userBubble: bubbleLayout
            case .agentAnswer: answerLayout
            }
        }
        .opacity(message.pending ? 0.6 : 1)
        .contentShape(Rectangle())
    }

    /// The person's turn in a chat with an agent: a tinted bubble at the trailing edge, its files,
    /// reactions and replies under it.
    private var bubbleLayout: some View {
        VStack(alignment: .trailing, spacing: 4) {
            if let quote = message.quote, !message.isDeleted { quoteBlock(quote) }
            if message.isDeleted || !(message.content ?? "").isEmpty {
                content
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(LiaisonColor.accentWash, in: RoundedRectangle(cornerRadius: Self.bubbleRadius, style: .continuous))
                    .overlay {
                        // Increased contrast: the bubble's edge is drawn, not only its wash.
                        if contrast == .increased {
                            RoundedRectangle(cornerRadius: Self.bubbleRadius, style: .continuous)
                                .stroke(LiaisonColor.accent.opacity(0.6), lineWidth: 1)
                        }
                    }
                    .containerRelativeFrame(.horizontal, alignment: .trailing) { length, _ in length * Self.bubbleWidthFraction }
            }
            extras
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.horizontal, 16)
        .padding(.top, grouped ? 2 : 12)
        .padding(.bottom, 2)
    }

    /// The agent's answer in a chat with it: full width, no avatar or name (the conversation names
    /// the agent once, at its top). VoiceOver still hears who wrote it, on an element of its own
    /// that carries the row's actions.
    private var answerLayout: some View {
        VStack(alignment: .leading, spacing: 4) {
            Color.clear
                .frame(maxWidth: .infinity, minHeight: 1, maxHeight: 1)
                .accessibilityElement()
                .accessibilityLabel(Text(verbatim: LiaisonStrings.agentAvatarLabel(DisplayName.of(message.authorName))))
                .accessibilityValue(Text(message.createdAt, format: .dateTime.hour().minute()))
                .accessibilityAction(named: Text("native.chat.messageActions"), onActions)
                .accessibilityActions { innerActionButtons }
                .accessibilityIdentifier("message-\(message.id)-header")
            if let quote = message.quote, !message.isDeleted { quoteBlock(quote) }
            if let turn, !message.isDeleted {
                AgentTurnView(turn: turn, agentName: message.authorName, desk: desk, showsHeader: false)
            } else {
                content
            }
            extras
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.top, grouped ? 2 : 8)
        .padding(.bottom, 2)
    }

    /// Files, reactions and the replies link, under a bubble or an answer.
    @ViewBuilder private var extras: some View {
        if !message.attachments.isEmpty {
            VStack(alignment: layoutKind == .userBubble ? .trailing : .leading, spacing: 6) {
                ForEach(message.attachments) { file in
                    AttachmentView(attachment: file, chat: chat, onOpen: onOpenFile)
                }
            }
        }
        if !message.reactions.isEmpty { reactions }
        if showsReplies, message.replyCount > 0 { repliesLink }
    }

    private var logLayout: some View {
        HStack(alignment: .top, spacing: 10) {
            if !showsHeader {
                Color.clear.frame(width: avatarSize, height: 1)
            } else {
                Avatar(
                    name: DisplayName.of(message.authorName), isAgent: message.isAgent, seed: message.authorId,
                    baseSize: Self.logAvatarSize, outline: .roundedSquare)
                    .frame(width: avatarSize)
            }
            VStack(alignment: .leading, spacing: 4) {
                if showsHeader { turnAwareHeader }
                if let quote = message.quote, !message.isDeleted { quoteBlock(quote) }
                if let turn, !message.isDeleted {
                    AgentTurnView(turn: turn, agentName: message.authorName, desk: desk, showsHeader: false)
                } else {
                    content
                }
                if !message.attachments.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(message.attachments) { file in
                            AttachmentView(attachment: file, chat: chat, onOpen: onOpenFile)
                        }
                    }
                }
                if !message.reactions.isEmpty { reactions }
                if showsReplies, message.replyCount > 0 { repliesLink }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 16)
        .padding(.top, showsHeader ? Self.groupGap : Self.groupedGap)
    }

    /// The author line; on a turn it is the row's VoiceOver element with the message actions.
    @ViewBuilder private var turnAwareHeader: some View {
        if turn != nil {
            header
                .accessibilityElement(children: .combine)
                .accessibilityAction(named: Text("native.chat.messageActions"), onActions)
                .accessibilityActions { innerActionButtons }
                .accessibilityIdentifier("message-\(message.id)-header")
        } else {
            header
        }
    }

    struct InnerAction: Identifiable, Equatable {
        enum Kind: Equatable {
            case reactions
            case replies
            case open(ChatAttachment)
        }
        let kind: Kind
        let label: String
        var id: String {
            switch kind {
            case .reactions: "reactions"
            case .replies: "replies"
            case .open(let file): "open-\(file.id)"
            }
        }
    }

    /// The VoiceOver actions for what the row holds besides its text.
    static func innerActions(_ message: ChatMessage, showsReplies: Bool) -> [InnerAction] {
        guard !message.isDeleted else { return [] }
        var out: [InnerAction] = []
        if !message.reactions.isEmpty {
            out.append(InnerAction(kind: .reactions, label: String(localized: "native.chat.showReactions")))
        }
        if showsReplies, message.replyCount > 0 {
            out.append(InnerAction(kind: .replies, label: LiaisonStrings.replyCount(message.replyCount)))
        }
        for file in message.attachments {
            out.append(InnerAction(
                kind: .open(file), label: String(format: String(localized: "native.chat.openFile"), file.filename)))
        }
        return out
    }

    private func perform(_ kind: InnerAction.Kind) {
        switch kind {
        case .reactions: onReactions()
        case .replies: onReplies()
        case .open(let file):
            Task { if let url = try? await chat.downloadURL(fileId: file.id, thumbnail: false) { onOpenFile(url) } }
        }
    }

    /// The quoted message's author and the server's excerpt, or "deleted" once it is.
    private func quoteBlock(_ quote: QuoteRef) -> some View {
        HStack(spacing: 8) {
            RoundedRectangle(cornerRadius: 1.5).fill(LiaisonColor.accent.opacity(0.6)).frame(width: 3)
            VStack(alignment: .leading, spacing: 2) {
                if quoteVisible {
                    Text(verbatim: DisplayName.of(quote.authorName))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Text(verbatim: quote.excerpt)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(3)
                } else {
                    Text("kernel.messageDeleted").font(.subheadline.italic()).foregroundStyle(.secondary)
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityIdentifier("message-\(message.id)-quote")
    }

    private var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(DisplayName.of(message.authorName))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("message-\(message.id)-author")
            if message.isAgent {
                Text("native.kit.agentBadge")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(LiaisonColor.accent)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1)
                    .background(LiaisonColor.accentWash, in: Capsule())
            }
            Text(message.createdAt, format: .dateTime.hour().minute())
                .font(.caption)
                .foregroundStyle(contrast == .increased ? HierarchicalShapeStyle.secondary : .tertiary)
                .accessibilityIdentifier("message-\(message.id)-time")
        }
    }

    @ViewBuilder
    private var content: some View {
        if message.isDeleted {
            Text("kernel.messageDeleted")
                .font(.body.italic())
                .foregroundStyle(.secondary)
                .accessibilityIdentifier("message-\(message.id)-deleted")
        } else if let text = message.content, !text.isEmpty {
            (Text(ChatText.attributed(text)) + editedMark)
                .font(.body)
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.disabled)
                .accessibilityIdentifier("message-\(message.id)-text")
        }
    }

    private var editedMark: Text {
        let space = message.editedAt != nil && !message.isDeleted ? " " : ""
        guard !space.isEmpty else { return Text(verbatim: space) }
        return Text(verbatim: space) + Text("kernel.threadsUi.edited").font(.caption).foregroundStyle(.secondary)
    }

    private var reactions: some View {
        FlowLayout(spacing: 6) {
            ForEach(message.reactions) { reaction in
                Button(action: onReactions) {
                    HStack(spacing: 4) {
                        Text(verbatim: reaction.shown)
                        Text(reaction.count, format: .number)
                            .font(.caption.weight(.semibold))
                            .monospacedDigit()
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(reaction.reacted ? LiaisonColor.accentWash : Color(uiColor: .secondarySystemFill), in: Capsule())
                    .overlay(Capsule().stroke(reaction.reacted ? LiaisonColor.accent.opacity(0.5) : .clear, lineWidth: 1))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(LiaisonStrings.reactionLabel(reaction.shown, reaction.count))
                .accessibilityIdentifier("message-\(message.id)-reaction-\(reaction.emoji)")
            }
        }
    }

    private var repliesLink: some View {
        Button(action: onReplies) {
            Label(LiaisonStrings.replyCount(message.replyCount), systemImage: "arrowshape.turn.up.left")
                .font(.subheadline.weight(.medium))
                .foregroundStyle(LiaisonColor.accent)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("message-\(message.id)-replies")
    }
}

/// The agent a chat is with: its identity avatar and name, once, at the top of the conversation.
struct AgentChatHeader: View {
    let agent: ChatParticipant

    var body: some View {
        VStack(spacing: 8) {
            Avatar(name: DisplayName.of(agent.name), isAgent: true, baseSize: 56)
                .accessibilityHidden(true)
            Text(verbatim: DisplayName.of(agent.name))
                .font(.title3.weight(.semibold))
                .foregroundStyle(.primary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 16)
        .padding(.top, 24)
        .padding(.bottom, 8)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: LiaisonStrings.agentAvatarLabel(DisplayName.of(agent.name))))
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("agent-chat-header")
    }
}

/// A day separator: "Today", "Yesterday", then the date.
struct DaySeparator: View {
    let day: Date
    /// Small and quiet, with no capsule (a chat with an agent).
    var quiet = false

    @ViewBuilder
    var body: some View {
        if quiet {
            // Secondary, not tertiary, so the small date keeps AA contrast.
            Text(Timeline.dayLabel(day))
                .font(.caption.weight(.medium).smallCaps())
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 16)
                .padding(.top, 16)
                .padding(.bottom, 4)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("day-\(Int(day.timeIntervalSince1970))")
        } else {
            capsule
        }
    }

    private var capsule: some View {
        Text(Timeline.dayLabel(day))
            .font(.caption.weight(.semibold))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 12)
            .padding(.vertical, 4)
            .glassEffect(.regular, in: Capsule())
            .frame(maxWidth: .infinity)
            .padding(.vertical, 8)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("day-\(Int(day.timeIntervalSince1970))")
    }
}

/// An attachment: an image inline, any other file as its name and size (Quick Look).
struct AttachmentView: View {
    let attachment: ChatAttachment
    let chat: ChatClient
    let onOpen: (URL) -> Void
    @State private var image: UIImage?
    @State private var failed = false
    @State private var opening = false
    static let imageBox = CGSize(width: 240, height: 180)

    var body: some View {
        if attachment.isImage {
            Button(action: open) {
                Group {
                    // One fixed box before and after the picture loads: a row never changes
                    // height under the reader (a long list anchored at its bottom stays put).
                    if let image {
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFill()
                            .frame(width: Self.imageBox.width, height: Self.imageBox.height)
                            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    } else if failed {
                        fileRow
                    } else {
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .fill(Color(uiColor: .secondarySystemFill))
                            .frame(width: Self.imageBox.width, height: Self.imageBox.height)
                            .overlay(ProgressView())
                    }
                }
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(verbatim: attachment.filename))
            .accessibilityIdentifier("attachment-row")
            .task(id: attachment.id) { await loadImage() }
        } else {
            Button(action: open) { fileRow }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(verbatim: attachment.filename))
                .accessibilityIdentifier("attachment-row")
        }
    }

    private var fileRow: some View {
        HStack(spacing: 10) {
            Image(systemName: "doc")
                .font(.title3)
                .foregroundStyle(LiaisonColor.accent)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: attachment.filename)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.primary)
                    .fixedSize(horizontal: false, vertical: true)
                Text(ByteCountFormatter.string(fromByteCount: attachment.sizeBytes, countStyle: .file))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if opening { ProgressView() }
        }
        .padding(10)
        .background(Color(uiColor: .secondarySystemFill), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    private func loadImage() async {
        guard image == nil else { return }
        do {
            let url = try await chat.downloadURL(fileId: attachment.id, thumbnail: true)
            // Read, decode and downsample to the box off the main thread: a scroll over many
            // pictures never decodes full-size images on the frame.
            let size = CGSize(width: Self.imageBox.width * 3, height: Self.imageBox.height * 3)
            let decoded = await Task.detached(priority: .userInitiated) {
                UIImage(contentsOfFile: url.path)?.preparingThumbnail(of: size)
            }.value
            if let decoded { image = decoded } else { failed = true }
        } catch {
            failed = true
        }
    }

    private func open() {
        guard !opening else { return }
        opening = true
        Task {
            defer { opening = false }
            if let url = try? await chat.downloadURL(fileId: attachment.id, thumbnail: false) { onOpen(url) }
        }
    }
}

/// Lays chips out in rows that wrap (reactions, recipient chips).
struct FlowLayout: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, rowHeight: CGFloat = 0, widest: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width {
                y += rowHeight + spacing
                x = 0
                rowHeight = 0
            }
            x += size.width + spacing
            widest = max(widest, x - spacing)
            rowHeight = max(rowHeight, size.height)
        }
        return CGSize(width: min(widest, width), height: y + rowHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, rowHeight: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > bounds.minX, x + size.width > bounds.maxX {
                y += rowHeight + spacing
                x = bounds.minX
                rowHeight = 0
            }
            view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
    }
}

extension ChatReaction {
    /// What the chip draws: the emoji, a shortcode's emoji (`thumbsup`, `:tada:`), or an unknown
    /// shortcode as `:name:` text, never an empty box. `emoji` stays the key sent to the server.
    var shown: String { EmojiShortcodes.shared.display(reaction: emoji) }
}
