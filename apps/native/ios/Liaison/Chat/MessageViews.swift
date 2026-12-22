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
        /// The agent's turn in a chat with it: avatar, name and time, then the answer on a surface.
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
    /// The person's bubble: a blue wash (the avatar palette's first hue), so it never reads as
    /// the agent's grey surface beside it; the text keeps the primary colour (AA in both themes).
    static let bubbleFill = Color(uiColor: UIColor { traits in
        UIColor(hex: BrandColours.shared.PERSON_AVATARS[0])
            .withAlphaComponent(traits.userInterfaceStyle == .dark ? 0.38 : 0.14)
    })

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
                    .background(Self.bubbleFill, in: RoundedRectangle(cornerRadius: Self.bubbleRadius, style: .continuous))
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
        .padding(.top, grouped ? 4 : AgentTurnMetrics.turnGap)
        .padding(.bottom, 2)
    }

    /// The agent's turn in a chat with it: at the start of a turn its avatar, name and time, then
    /// the answer on a surface of its own that starts under the avatar and leaves a gutter on the
    /// trailing side, so the two voices read apart at a glance. The author line is the row's
    /// VoiceOver element and carries its actions.
    private var answerLayout: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !grouped {
                AgentTurnAuthor(
                    name: DisplayName.of(message.authorName), seed: message.authorId, time: message.createdAt)
                    .accessibilityAction(named: Text("native.chat.messageActions"), onActions)
                    .accessibilityActions { innerActionButtons }
                    .accessibilityIdentifier("message-\(message.id)-header")
            } else {
                Color.clear
                    .frame(maxWidth: .infinity, minHeight: 1, maxHeight: 1)
                    .accessibilityElement()
                    .accessibilityLabel(Text(verbatim: LiaisonStrings.agentAvatarLabel(DisplayName.of(message.authorName))))
                    .accessibilityValue(Text(message.createdAt, format: .dateTime.hour().minute()))
                    .accessibilityAction(named: Text("native.chat.messageActions"), onActions)
                    .accessibilityActions { innerActionButtons }
                    .accessibilityIdentifier("message-\(message.id)-header")
            }
            if let quote = message.quote, !message.isDeleted { quoteBlock(quote) }
            if let turn, !message.isDeleted {
                // The turn's words sit on the answer surface; its tool rows and cards stay apart,
                // so a card is never drawn inside another.
                AgentTurnView(turn: turn, agentName: message.authorName, desk: desk, showsHeader: false)
                    .environment(\.agentAnswerSurface, true)
            } else {
                AgentAnswerSurface { content }
            }
            extras
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.top, grouped ? 4 : AgentTurnMetrics.turnGap)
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
            Avatar(name: DisplayName.of(agent.name), isAgent: true, seed: agent.id, baseSize: 56)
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

/// The start of an agent's turn in a chat with it: its identity avatar, name and time on one
/// line (Claude, Messages with an assistant). One VoiceOver element: "{name}'s agent", time.
struct AgentTurnAuthor: View {
    let name: String
    var seed: String?
    var time: Date?
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // At the accessibility sizes the name and the time take their own lines under the
        // avatar: side by side they broke mid-word ("Elodie' / s", "10:58 A / M").
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(alignment: .center, spacing: 8))
        layout {
            Avatar(name: name, isAgent: true, seed: seed, baseSize: 28)
            Text(verbatim: name)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)
            if let time {
                Text(time, format: .dateTime.hour().minute())
                    .font(.caption)
                    .foregroundStyle(contrast == .increased ? HierarchicalShapeStyle.secondary : .tertiary)
                    .fixedSize()
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: LiaisonStrings.agentAvatarLabel(name)))
        .accessibilityValue(time.map { Text($0, format: .dateTime.hour().minute()) } ?? Text(verbatim: ""))
    }
}

/// The measures of a chat with an agent's turns.
enum AgentTurnMetrics {
    /// Air above a new turn (either voice), against 4 within one.
    static let turnGap: CGFloat = 18
    static let radius: CGFloat = 18
    static let tailRadius: CGFloat = 6
    /// The gutter left on the trailing side, and the widest the surface grows (iPad).
    static let trailingGutter: CGFloat = 28
    static let maxWidth: CGFloat = 720
}

extension EnvironmentValues {
    /// A chat with one agent: a turn's words sit on the answer surface (its tool rows and cards
    /// stay beside it, never inside).
    @Entry var agentAnswerSurface = false
}

/// The surface an agent's words sit on in a chat with it: a soft bubble a step off the
/// conversation's background (a tail-side corner tighter, under the avatar), leaving a gutter on
/// the trailing side where the person's bubbles sit. Only words go on it: a card (an approval,
/// a result) is never drawn inside it.
struct AgentAnswerSurface<Content: View>: View {
    @ViewBuilder let content: Content
    @Environment(\.colorSchemeContrast) private var contrast

    private typealias M = AgentTurnMetrics

    /// One step off the background: grouped grey in light, the raised grey in dark.
    static var fill: Color {
        Color(uiColor: UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor.tertiarySystemBackground.resolvedColor(with: traits)
                : UIColor.secondarySystemBackground.resolvedColor(with: traits)
        })
    }

    private var shape: UnevenRoundedRectangle {
        UnevenRoundedRectangle(
            topLeadingRadius: M.tailRadius, bottomLeadingRadius: M.radius,
            bottomTrailingRadius: M.radius, topTrailingRadius: M.radius, style: .continuous)
    }

    var body: some View {
        content
            .padding(.horizontal, 14)
            .padding(.vertical, 11)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Self.fill, in: shape)
            .overlay {
                if contrast == .increased { shape.stroke(Color(uiColor: .separator), lineWidth: 1) }
            }
            .frame(maxWidth: M.maxWidth, alignment: .leading)
            .padding(.trailing, M.trailingGutter)
            .frame(maxWidth: .infinity, alignment: .leading)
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
