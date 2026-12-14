// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import sh.liaison.core.api.Timestamps
import sh.liaison.core.markdown.MarkdownInline
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import sh.liaison.core.contract.ListThreadMessagesDataItem
import sh.liaison.core.contract.ListThreadsDataItem
import sh.liaison.core.contract.ListThreadsDataItemParticipantsItemAgent
import sh.liaison.core.contract.ListThreadsDataItemParticipantsItemUser

/*
 * The Chats list and the conversation, as plain data (no Compose): the same rules as the
 * web's thread-list-model.ts, conversation-display.ts, dm-dedupe.ts and the shared
 * conversation-shape.ts, so both clients sort, name and fold a conversation alike.
 */

/** One seat of a conversation, user or agent. */
data class Seat(
    val id: String,
    val isAgent: Boolean,
    val agentId: String?,
    val name: String?,
    val role: String? = null,
    val seatOrigin: String? = null,
)

/** The name of a conversation before localization: the screen turns it into text. */
sealed interface ConversationName {
    data class Title(val text: String) : ConversationName

    /** A DM named by its one agent (its raw name: "Ada's agent", "Personal agent", "Support"). */
    data class Agent(val rawName: String) : ConversationName

    /** A DM between people: the others' first names, in seat order. */
    data class People(val firstNames: List<String>) : ConversationName

    data object JustYou : ConversationName
}

/** How a conversation draws its turns: a team log, or a chat with one agent. */
enum class ChatStyle { Log, AgentChat }

/** How one message sits in its conversation. */
enum class RowLayout {
    /** Avatar column, author line, the message (team threads, DMs between people). */
    Log,

    /** The person's turn in a chat with an agent: a tinted bubble at the end edge. */
    UserBubble,

    /** The agent's answer in a chat with it: full-width body text, no author line. */
    AgentAnswer,
}

/** How the agent names arrive from the server, localized by the screen (web `localizeAgentName`). */
object AgentNames {
    const val PERSONAL = "Personal agent"
    const val DELETED_USER = "Deleted user"
    private val OWNERS = Regex("^(.+)'s agent$")

    /** The owner of a personal agent named "{User}'s agent", else null. */
    fun ownerOf(rawName: String): String? = OWNERS.find(rawName)?.groupValues?.get(1)
}

const val AGENT_GUEST_SEAT_ROLE = "guest"
const val MENTION_SEAT_ORIGIN = "mention"

object ChatLogic {
    private val BLOCK_MARKER = Regex("^\\s*(?:#{1,6}\\s+|>\\s?|[-*+]\\s+|\\d+[.)]\\s+)")
    private val SPACES = Regex("\\s+")

    /**
     * A message as a Chats row's one readable line (iOS `ChatText.plain`, web
     * `messagePlainText`): mentions as their label, emphasis, links and code marks
     * dropped, list and heading markers flattened.
     */
    fun previewText(content: String, pageFallback: String, fileLabel: String): String {
        val flat = content.lines().joinToString(" ") { it.replace(BLOCK_MARKER, "") }
        return MarkdownInline.plainText(flat, { null }, pageFallback, fileLabel).replace(SPACES, " ").trim()
    }

    /** Channels shown before the rest fold into "N more channels" (web CHANNEL_ROW_CAP). */
    const val CHANNEL_ROW_CAP = 3

    fun seats(thread: ListThreadsDataItem): List<Seat> =
        thread.participants.map { p ->
            when (p) {
                is ListThreadsDataItemParticipantsItemUser -> Seat(p.id, isAgent = false, agentId = null, name = p.name)
                is ListThreadsDataItemParticipantsItemAgent -> Seat(p.id, isAgent = true, agentId = p.agentId, name = p.name, role = p.role, seatOrigin = p.seatOrigin)
            }
        }

    /** An agent seat that makes a DM between people a group (shared `seatMakesGroupOfDm`). */
    fun seatMakesGroupOfDm(seat: Seat): Boolean = seat.isAgent && seat.role != AGENT_GUEST_SEAT_ROLE && seat.seatOrigin != MENTION_SEAT_ORIGIN

    /** The seats that name a conversation (shared `conversationIdentitySeats`). */
    fun identitySeats(seats: List<Seat>): List<Seat> {
        if (seats.count { !it.isAgent } < 2) return seats
        return seats.filter { !it.isAgent || seatMakesGroupOfDm(it) }
    }

    /** The one agent the user talks to in a DM, else null (shared `soleAgentCounterpart`). */
    fun soleAgent(thread: ListThreadsDataItem, me: String): Seat? {
        if (thread.type == "routine") return null
        val others = identitySeats(seats(thread)).filter { it.id != me }
        return others.singleOrNull()?.takeIf { it.isAgent }
    }

    /** What picks a DM row's avatar colour, as the web does: the one other person's user id, an agent's agent id. */
    fun avatarSeed(thread: ListThreadsDataItem, me: String): String? =
        identitySeats(seats(thread)).filter { it.id != me }.singleOrNull()?.let { if (it.isAgent) it.agentId ?: it.id else it.id }

    /** A channel (a titled, non agent-chat conversation) or a DM (shared `classifyConversation`). */
    fun isChannel(thread: ListThreadsDataItem): Boolean = thread.type != "agent_chat" && !thread.title.isNullOrBlank()

    fun name(thread: ListThreadsDataItem, me: String): ConversationName {
        if (!isChannel(thread)) {
            soleAgent(thread, me)?.name?.let { return ConversationName.Agent(it) }
            val others = identitySeats(seats(thread)).filter { it.id != me }
            if (others.isEmpty()) return ConversationName.JustYou
            return ConversationName.People(
                others.map { s ->
                    val n = s.name.orEmpty()
                    if (n == AgentNames.DELETED_USER || s.isAgent) n else n.split(' ').first()
                },
            )
        }
        return ConversationName.Title(thread.title!!)
    }

    /** The key one DM shares with its twins (same other people and agents): web `dmCounterpartKey`. */
    fun dmCounterpartKey(thread: ListThreadsDataItem, me: String): String? {
        val others = identitySeats(seats(thread)).filter { it.id != me }
            .map { "${if (it.isAgent) "agent" else "user"}:${it.agentId ?: it.id}" }
        if (others.isEmpty()) return null
        return others.toSortedSet().joinToString("|")
    }

    fun activityAt(t: ListThreadsDataItem): Long =
        epochMs(t.lastMessage?.createdAt) ?: epochMs(t.updatedAt) ?: 0L

    /** Of two DMs with the same people, the one the list keeps (web `moreRecent`). */
    private fun moreRecent(a: ListThreadsDataItem, b: ListThreadsDataItem): ListThreadsDataItem {
        val at = epochMs(a.updatedAt) ?: 0L
        val bt = epochMs(b.updatedAt) ?: 0L
        if (at != bt) return if (at > bt) a else b
        if (a.unreadCount != b.unreadCount) return if (a.unreadCount > b.unreadCount) a else b
        return if (a.id < b.id) a else b
    }

    /** The DMs a list shows: one per set of other people (web `visibleDmIds`). */
    fun visibleDmIds(threads: List<ListThreadsDataItem>, me: String): Set<String> {
        val winners = LinkedHashMap<String, ListThreadsDataItem>()
        val keep = mutableSetOf<String>()
        for (t in threads) {
            val key = dmCounterpartKey(t, me)
            if (key == null) {
                keep += t.id
                continue
            }
            winners[key] = winners[key]?.let { moreRecent(it, t) } ?: t
        }
        winners.values.forEach { keep += it.id }
        return keep
    }

    /** An existing DM with exactly [userIds] (and no group-making agent): web `findExistingPeopleDm`. */
    fun findExistingPeopleDm(threads: List<ListThreadsDataItem>, me: String, userIds: Collection<String>): ListThreadsDataItem? {
        if (userIds.isEmpty()) return null
        val wanted = userIds.toSortedSet().joinToString("|")
        var best: ListThreadsDataItem? = null
        for (t in threads) {
            if (!t.title.isNullOrBlank() || t.type != "thread" || t.createdFrom != null || t.isPinned) continue
            val seats = seats(t)
            if (seats.any(::seatMakesGroupOfDm)) continue
            val humans = seats.filter { !it.isAgent && it.id != me }.map { it.id }.toSortedSet().joinToString("|")
            if (humans != wanted) continue
            best = best?.let { moreRecent(it, t) } ?: t
        }
        return best
    }

    /** The agent DM with [agentId], the most recent one (web `pickAgentDmThread`). */
    fun agentDm(threads: List<ListThreadsDataItem>, agentId: String, me: String): ListThreadsDataItem? =
        threads.filter { !isChannel(it) }
            .filter { t -> soleAgent(t, me)?.let { it.agentId == agentId || it.id == agentId } == true }
            .maxByOrNull { epochMs(it.updatedAt) ?: 0L }

    /** Read before anything else: something unread in a conversation that is not muted. */
    fun needsReading(t: ListThreadsDataItem): Boolean = t.unreadCount > 0 && !t.isMuted

    /** Pinned for everyone, then pinned by the user, then the rest; newest activity first in each tier. */
    private fun tiered(threads: List<ListThreadsDataItem>): List<ListThreadsDataItem> {
        val byActivity = threads.sortedByDescending(::activityAt)
        return byActivity.filter { it.isPinned } + byActivity.filter { !it.isPinned && it.isPinnedByUser } + byActivity.filter { !it.isPinned && !it.isPinnedByUser }
    }

    /**
     * The Chats sections in the web's order: Agents (the user's own first), Unread (only
     * when something is unread; lifted out of its own section), Direct messages (one per
     * set of people), Channels (after [CHANNEL_ROW_CAP] the rest fold, except while
     * searching). [query] filters by name and handle; [expandChannels] unfolds them.
     */
    fun sections(
        threads: List<ListThreadsDataItem>,
        me: String,
        myName: String?,
        query: String,
        expandChannels: Boolean,
        localize: (ConversationName) -> String,
    ): ChatSections {
        val q = query.trim().lowercase()
        val matches: (ListThreadsDataItem) -> Boolean = { t ->
            q.isEmpty() || localize(name(t, me)).lowercase().contains(q) || t.handle.lowercase().contains(q)
        }
        val agentDms = mutableListOf<ListThreadsDataItem>()
        val dmCandidates = mutableListOf<ListThreadsDataItem>()
        val channels = mutableListOf<ListThreadsDataItem>()
        for (t in threads) {
            when {
                isChannel(t) -> channels += t
                soleAgent(t, me) != null -> agentDms += t
                else -> dmCandidates += t
            }
        }
        // One row per agent (its newest DM), the user's own agent first.
        val agentRows = agentDms.groupBy { soleAgent(it, me)!!.let { s -> s.agentId ?: s.id } }
            .map { (_, ts) -> ts.maxBy { epochMs(it.updatedAt) ?: 0L } }
            .filter(matches)
            .map { t -> t to isMine(soleAgent(t, me)!!, myName) }
            .sortedWith(compareByDescending<Pair<ListThreadsDataItem, Boolean>> { it.second }.thenByDescending { activityAt(it.first) })
        val dmIds = visibleDmIds(dmCandidates, me)
        val dms = tiered(dmCandidates.filter { it.id in dmIds && matches(it) })
        val chans = tiered(channels.filter(matches))
        val unread = (chans + dms).filter(::needsReading).sortedByDescending(::activityAt)
        val unreadIds = unread.map { it.id }.toSet()
        val restDms = dms.filterNot { it.id in unreadIds }
        val restChannels = chans.filterNot { it.id in unreadIds }
        val (shown, folded) = if (q.isNotEmpty() || expandChannels) {
            restChannels to 0
        } else {
            val keep = restChannels.filter { it.isPinned || it.isPinnedByUser || it.unreadCount > 0 }.map { it.id }.toMutableSet()
            for (t in restChannels) {
                if (keep.size >= CHANNEL_ROW_CAP) break
                keep += t.id
            }
            restChannels.filter { it.id in keep } to restChannels.count { it.id !in keep }
        }
        return ChatSections(
            agents = agentRows.map { (t, mine) -> ChatEntry(t, mine) },
            unread = unread.map { ChatEntry(it) },
            directMessages = restDms.map { ChatEntry(it) },
            channels = shown.map { ChatEntry(it) },
            foldedChannels = folded,
        )
    }

    /** The user's own agent: the personal agent, or the one named after them. */
    fun isMine(agent: Seat, myName: String?): Boolean {
        val n = agent.name ?: return false
        if (n == AgentNames.PERSONAL) return true
        return myName != null && AgentNames.ownerOf(n) == myName
    }

    // ---- messages ---------------------------------------------------------------------------

    /** A deleted message: no text, quote or files, ever. */
    fun isDeleted(m: ListThreadMessagesDataItem): Boolean = m.deletedAt != null

    /** The user's own message: written by them, not by their agent (whose rows carry their id). */
    fun isOwn(m: ListThreadMessagesDataItem, me: String): Boolean = m.authorType == "user" && m.authorId == me

    /** A chat with one agent reads as a chat (bubbles and answers); any other conversation as a log. */
    fun chatStyle(header: ThreadHeader?): ChatStyle =
        if (header?.name is ConversationName.Agent) ChatStyle.AgentChat else ChatStyle.Log

    /** Where a message sits: in a chat with an agent, the person's turn is a bubble and the agent's an answer. */
    fun rowLayout(authorType: String?, style: ChatStyle): RowLayout = when {
        style != ChatStyle.AgentChat || authorType == "system" -> RowLayout.Log
        authorType == "agent" -> RowLayout.AgentAnswer
        else -> RowLayout.UserBubble
    }

    /**
     * The lines a Chats row's preview keeps: two at the usual font scales; from a large one (1.3)
     * up every line wraps, as the kit's rule for large text says (nothing cut).
     */
    fun previewMaxLines(fontScale: Float): Int = if (fontScale >= 1.3f) Int.MAX_VALUE else 2

    /** Who a Chats row's preview names before the text. */
    sealed interface PreviewAuthor {
        data object None : PreviewAuthor
        /** An agent's post, by its raw name (null: unnamed). */
        data class Agent(val rawName: String?) : PreviewAuthor
        data class Person(val name: String) : PreviewAuthor
    }

    /**
     * The preview's author: an agent's post is always the agent's (its row carries the
     * id of the user who started it, so it is tested first), unprefixed only in that
     * agent's own DM; the user's own line and DMs carry no name; a channel names people.
     */
    fun previewAuthor(t: ListThreadsDataItem, me: String): PreviewAuthor {
        val lm = t.lastMessage ?: return PreviewAuthor.None
        val author = lm.authorName?.takeIf { it.isNotBlank() }
        return when {
            lm.authorType == "agent" -> if (soleAgent(t, me) != null) PreviewAuthor.None else PreviewAuthor.Agent(author)
            lm.authorId == me -> PreviewAuthor.None
            isChannel(t) && author != null -> PreviewAuthor.Person(author)
            else -> PreviewAuthor.None
        }
    }

    /**
     * The composer after a failed send of [failed]: the text comes back whatever the user
     * typed meanwhile (before what they typed), never lost.
     */
    fun restoreFailedText(current: String, failed: String): String =
        when {
            failed.isBlank() || current.contains(failed) -> current
            current.isBlank() -> failed
            else -> failed + "\n" + current
        }

    /** A row of the conversation (oldest first): a day, a message, or where unread starts. */
    sealed interface TimelineItem {
        val key: String

        data class Day(val date: LocalDate) : TimelineItem {
            override val key: String get() = "day:$date"
        }

        data class Unread(val count: Int) : TimelineItem {
            override val key: String get() = "unread"
        }

        /** [grouped]: same author as the one above, within [GROUP_WINDOW_MS] on one day. */
        data class Message(val message: ChatMessage, val grouped: Boolean) : TimelineItem {
            override val key: String get() = message.key
        }
    }

    const val GROUP_WINDOW_MS: Long = 5 * 60 * 1000

    /**
     * The rows of [messages] (any order; shown oldest first): a day separator before the
     * first message of each day, consecutive messages from one author grouped, and the
     * unread marker above [firstUnreadId].
     */
    fun timeline(messages: List<ChatMessage>, zone: ZoneId, firstUnreadId: String? = null, unreadCount: Int = 0): List<TimelineItem> {
        val out = ArrayList<TimelineItem>(messages.size + 8)
        var previous: ChatMessage? = null
        var previousDay: LocalDate? = null
        for (m in messages.sortedWith(MESSAGE_ORDER)) {
            val at = epochMs(m.item.createdAt)
            val day = at?.let { Instant.ofEpochMilli(it).atZone(zone).toLocalDate() }
            val newDay = day != null && day != previousDay
            if (newDay) out += TimelineItem.Day(day!!)
            if (firstUnreadId != null && m.item.id == firstUnreadId && unreadCount > 0) out += TimelineItem.Unread(unreadCount)
            val p = previous
            val grouped = p != null && !newDay && out.last() is TimelineItem.Message &&
                p.item.authorId == m.item.authorId && p.item.authorType == m.item.authorType &&
                !isDeleted(p.item) && at != null && (epochMs(p.item.createdAt)?.let { at - it <= GROUP_WINDOW_MS } == true)
            out += TimelineItem.Message(m, grouped)
            previous = m
            if (day != null) previousDay = day
        }
        return out
    }

    val MESSAGE_ORDER: Comparator<ChatMessage> = compareBy<ChatMessage> { epochMs(it.item.createdAt) ?: Long.MAX_VALUE }.thenBy { it.item.id }

    fun epochMs(iso: String?): Long? = Timestamps.epochMs(iso)

    // ---- typing -----------------------------------------------------------------------------

    /** What the typing line says, or null: one name, two, or a count (web TypingIndicator). */
    sealed interface TypingLine {
        data class One(val name: String) : TypingLine

        data class Two(val a: String, val b: String) : TypingLine

        data class Many(val count: Int) : TypingLine
    }

    fun typingLine(names: List<String>): TypingLine? =
        when (names.size) {
            0 -> null
            1 -> TypingLine.One(names[0])
            2 -> TypingLine.Two(names[0], names[1])
            else -> TypingLine.Many(names.size)
        }
}

/** One row of the Chats list. [mine]: the user's own agent ("yours"). */
data class ChatEntry(val thread: ListThreadsDataItem, val mine: Boolean = false)

data class ChatSections(
    val agents: List<ChatEntry> = emptyList(),
    val unread: List<ChatEntry> = emptyList(),
    val directMessages: List<ChatEntry> = emptyList(),
    val channels: List<ChatEntry> = emptyList(),
    val foldedChannels: Int = 0,
) {
    val isEmpty: Boolean get() = agents.isEmpty() && unread.isEmpty() && directMessages.isEmpty() && channels.isEmpty() && foldedChannels == 0
}

/** Where a message stands on this device: on the server, being sent, or refused. */
enum class SendState { SENT, SENDING, FAILED }

/**
 * A message as the conversation shows it: the server's row, and for an optimistic send
 * its local key until the server's id replaces it (so it is never shown twice).
 */
data class ChatMessage(
    val item: ListThreadMessagesDataItem,
    val state: SendState = SendState.SENT,
    val localKey: String? = null,
) {
    /** The list key: stable across the optimistic row and its server copy. */
    val key: String get() = localKey ?: item.id
}
