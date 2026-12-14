// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import java.time.LocalDate
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.mobile.threads.Fx.ME
import sh.liaison.mobile.threads.Fx.agent
import sh.liaison.mobile.threads.Fx.thread
import sh.liaison.mobile.threads.Fx.threadJson
import sh.liaison.mobile.threads.Fx.user

/** The Chats sections and the conversation rows follow the web's rules (thread-list-model.ts and friends). */
class ChatLogicTest {
    private val me = user(ME, "Ada Lovelace")
    private val claire = user("u2", "Claire Martin")
    private val tomas = user("u3", "Tomas Weber")
    private val localize: (ConversationName) -> String = { n ->
        when (n) {
            is ConversationName.Title -> n.text
            is ConversationName.Agent -> n.rawName
            is ConversationName.People -> n.firstNames.joinToString(", ")
            ConversationName.JustYou -> "Just you"
        }
    }

    private fun sections(vararg json: String, query: String = "", expand: Boolean = false) =
        ChatLogic.sections(json.map(::thread), ME, "Ada Lovelace", query, expand, localize)

    @Test
    fun aChatsPreviewIsOneReadableLine() {
        // The Embodme walk saw "- **erae-licenses** exposes 4 operations: `lookup_license`" on a row.
        val content = "- **erae-licenses** exposes 4 operations: `lookup_license` (read)\n- ask @[Ana](user:u1) or see [the doc](https://x.test)"
        assertEquals(
            "erae-licenses exposes 4 operations: lookup_license (read) ask @Ana or see the doc",
            ChatLogic.previewText(content, "page", "file"),
        )
    }

    @Test
    fun aTitledThreadIsAChannelAndAnAgentChatNeverIs() {
        assertTrue(ChatLogic.isChannel(thread(threadJson("c", "Returns", listOf(me, claire)))))
        assertFalse(ChatLogic.isChannel(thread(threadJson("d", null, listOf(me, claire)))))
        assertFalse(ChatLogic.isChannel(thread(threadJson("a", "Anything", listOf(me, agent("s1", "ag1", "Support")), type = "agent_chat"))))
    }

    @Test
    fun aDmIsNamedByTheOthersFirstNamesAndAnAgentDmByItsAgent() {
        assertEquals(ConversationName.People(listOf("Claire", "Tomas")), ChatLogic.name(thread(threadJson("d", null, listOf(me, claire, tomas))), ME))
        assertEquals(ConversationName.Agent("Ada Lovelace's agent"), ChatLogic.name(thread(threadJson("a", null, listOf(me, agent("s1", "ag1", "Ada Lovelace's agent")))), ME))
        assertEquals(ConversationName.JustYou, ChatLogic.name(thread(threadJson("y", null, listOf(me))), ME))
        assertEquals("Ada", AgentNames.ownerOf("Ada's agent"))
    }

    @Test
    fun onlyAChatWithOneAgentDrawsBubblesAndAnswers() {
        val agentChat = ThreadHeader(ConversationName.Agent("Support"), false, false, false, null, null, listOf(ME), false, type = "agent_chat")
        val channel = agentChat.copy(name = ConversationName.Title("Returns"), isChannel = true, type = "thread")
        val dm = agentChat.copy(name = ConversationName.People(listOf("Claire")), type = "thread")
        assertEquals(ChatStyle.AgentChat, ChatLogic.chatStyle(agentChat))
        assertEquals(ChatStyle.Log, ChatLogic.chatStyle(channel))
        assertEquals(ChatStyle.Log, ChatLogic.chatStyle(dm))
        assertEquals(ChatStyle.Log, ChatLogic.chatStyle(null))
        assertEquals(RowLayout.UserBubble, ChatLogic.rowLayout("user", ChatStyle.AgentChat))
        assertEquals(RowLayout.AgentAnswer, ChatLogic.rowLayout("agent", ChatStyle.AgentChat))
        assertEquals(RowLayout.Log, ChatLogic.rowLayout("system", ChatStyle.AgentChat))
        for (author in listOf("user", "agent", "system")) assertEquals(RowLayout.Log, ChatLogic.rowLayout(author, ChatStyle.Log))
    }

    @Test
    fun aDmRowsAvatarIsSeededByTheOtherPersonsIdOrTheAgentsIdAsOnTheWeb() {
        val withClaire = thread(threadJson("d", null, listOf(me, claire)))
        val claireId = ChatLogic.seats(withClaire).single { it.id != ME }.id
        assertEquals(claireId, ChatLogic.avatarSeed(withClaire, ME))
        assertEquals("ag1", ChatLogic.avatarSeed(thread(threadJson("a", null, listOf(me, agent("s1", "ag1", "Support")))), ME))
        assertEquals(null, ChatLogic.avatarSeed(thread(threadJson("g", null, listOf(me, claire, tomas))), ME))
    }

    @Test
    fun aMentionSeatedAgentDoesNotMakeATwoPersonDmAGroup() {
        val dm = thread(threadJson("d", null, listOf(me, claire, agent("s1", "ag1", "Support", role = "guest"))))
        assertEquals(ConversationName.People(listOf("Claire")), ChatLogic.name(dm, ME))
    }

    @Test
    fun sectionsComeInTheWebsOrderAndUnreadIsLiftedOutOfItsSection() {
        val s = sections(
            threadJson("a", null, listOf(me, agent("s1", "ag1", "Ada Lovelace's agent"))),
            threadJson("r", null, listOf(me, agent("s2", "ag2", "Support")), updatedAt = "2026-11-28T10:00:00Z"),
            threadJson("d1", null, listOf(me, claire), unread = 2),
            threadJson("d2", null, listOf(me, tomas)),
            threadJson("c1", "Returns", listOf(me, claire)),
        )
        assertEquals(listOf("a", "r"), s.agents.map { it.thread.id })
        assertTrue("the user's own agent is marked yours", s.agents.first().mine)
        assertFalse(s.agents[1].mine)
        assertEquals(listOf("d1"), s.unread.map { it.thread.id })
        assertEquals(listOf("d2"), s.directMessages.map { it.thread.id })
        assertEquals(listOf("c1"), s.channels.map { it.thread.id })
    }

    @Test
    fun aMutedConversationIsNeverLiftedIntoUnread() {
        val s = sections(threadJson("d1", null, listOf(me, claire), unread = 3, muted = true))
        assertTrue(s.unread.isEmpty())
        assertEquals(listOf("d1"), s.directMessages.map { it.thread.id })
    }

    @Test
    fun aDmWithTheSamePeopleAppearsOnceTheMostRecent() {
        val s = sections(
            threadJson("old", null, listOf(me, claire), updatedAt = "2026-11-01T00:00:00Z"),
            threadJson("new", null, listOf(me, claire), updatedAt = "2026-11-28T00:00:00Z"),
        )
        assertEquals(listOf("new"), s.directMessages.map { it.thread.id })
    }

    @Test
    fun channelsFoldAfterThreeExceptPinnedUnreadAndWhileSearching() {
        val chans = (1..6).map { i -> threadJson("c$i", "Channel $i", listOf(me, claire), updatedAt = "2026-11-2${i}T00:00:00Z") }
        val pinned = threadJson("cp", "Pinned channel", listOf(me, claire), pinned = true, updatedAt = "2026-10-01T00:00:00Z")
        val folded = sections(*(chans + pinned).toTypedArray())
        assertEquals(listOf("cp", "c6", "c5"), folded.channels.map { it.thread.id })
        assertEquals(4, folded.foldedChannels)
        val open = sections(*(chans + pinned).toTypedArray(), expand = true)
        assertEquals(7, open.channels.size)
        assertEquals(0, open.foldedChannels)
        val searched = sections(*(chans + pinned).toTypedArray(), query = "channel")
        assertEquals(7, searched.channels.size)
    }

    @Test
    fun searchFiltersByNameOrHandle() {
        val s = sections(
            threadJson("c1", "Returns", listOf(me, claire), handle = "returns"),
            threadJson("c2", "Weekly sales", listOf(me, claire), handle = "sales-weekly"),
            threadJson("d1", null, listOf(me, claire)),
            query = "claire",
        )
        assertEquals(listOf("d1"), s.directMessages.map { it.thread.id })
        assertTrue(s.channels.isEmpty())
        assertTrue(sections(threadJson("c1", "Returns", listOf(me, claire)), query = "zzz").isEmpty)
    }

    @Test
    fun anExistingPeopleDmIsFoundAndAChannelOrGroupIsNot() {
        val threads = listOf(
            thread(threadJson("d1", null, listOf(me, claire))),
            thread(threadJson("g1", null, listOf(me, claire, tomas))),
            thread(threadJson("c1", "Returns", listOf(me, claire))),
        )
        assertEquals("d1", ChatLogic.findExistingPeopleDm(threads, ME, listOf("u2"))?.id)
        assertEquals("g1", ChatLogic.findExistingPeopleDm(threads, ME, listOf("u3", "u2"))?.id)
        assertNull(ChatLogic.findExistingPeopleDm(threads, ME, listOf("u3")))
    }

    @Test
    fun timelinePutsDaySeparatorsGroupsOneAuthorAndMarksWhereUnreadStarts() {
        val msgs = listOf(
            Fx.messageJson("m1", "a", at = "2026-11-27T09:00:00Z"),
            Fx.messageJson("m2", "b", at = "2026-11-28T09:00:00Z"),
            Fx.messageJson("m3", "c", at = "2026-11-28T09:02:00Z"),
            Fx.messageJson("m4", "d", at = "2026-11-28T09:20:00Z"),
            Fx.messageJson("m5", "e", author = "u3", at = "2026-11-28T09:21:00Z"),
        ).map { ChatMessage(Fx.message(it)) }.shuffled()
        val rows = ChatLogic.timeline(msgs, ZoneOffset.UTC, firstUnreadId = "m4", unreadCount = 2)
        val shape = rows.map {
            when (it) {
                is ChatLogic.TimelineItem.Day -> "day:${it.date}"
                is ChatLogic.TimelineItem.Unread -> "unread:${it.count}"
                is ChatLogic.TimelineItem.Message -> it.message.item.id + if (it.grouped) "+" else ""
            }
        }
        assertEquals(listOf("day:2026-11-27", "m1", "day:2026-11-28", "m2", "m3+", "unread:2", "m4", "m5"), shape)
        assertEquals(LocalDate.of(2026, 11, 28), (rows[2] as ChatLogic.TimelineItem.Day).date)
    }

    @Test
    fun timelineOrdersPostgresTimestampsByTimeNotById() {
        // P8 walk: the messages route sends Postgres text ("2026-11-21 10:28:21.386+00"); a strict
        // ISO parse made every time null, so the thread came out in id order with no day separators.
        val msgs = listOf(
            Fx.messageJson("ff", "oldest", at = "2026-11-21 10:28:21.386+00"),
            Fx.messageJson("aa", "newest", at = "2026-12-02 14:31:21.386+00"),
            Fx.messageJson("cc", "middle", at = "2026-11-26T12:46:57.386Z"),
        ).map { ChatMessage(Fx.message(it)) }
        val rows = ChatLogic.timeline(msgs, ZoneOffset.UTC, firstUnreadId = null, unreadCount = 0)
        val shape = rows.map {
            when (it) {
                is ChatLogic.TimelineItem.Day -> "day:${it.date}"
                is ChatLogic.TimelineItem.Unread -> "unread"
                is ChatLogic.TimelineItem.Message -> it.message.item.id
            }
        }
        assertEquals(listOf("day:2026-11-21", "ff", "day:2026-11-26", "cc", "day:2026-12-02", "aa"), shape)
    }

    @Test
    fun typingLineIsOneTwoOrACount() {
        assertNull(ChatLogic.typingLine(emptyList()))
        assertEquals(ChatLogic.TypingLine.One("Claire"), ChatLogic.typingLine(listOf("Claire")))
        assertEquals(ChatLogic.TypingLine.Two("Claire", "Tomas"), ChatLogic.typingLine(listOf("Claire", "Tomas")))
        assertEquals(ChatLogic.TypingLine.Many(3), ChatLogic.typingLine(listOf("a", "b", "c")))
    }

    @Test
    fun anAgentPostIsTheAgentsInThePreviewEvenWhenItCarriesTheUsersId() {
        // The server stamps an agent's reply with the id of the user who started the turn.
        val channel = thread(threadJson("c", "Returns", listOf(user(ME, "Ada Lovelace"), user("u2", "Claire Martin")), last = "Refund sent", lastAuthor = "Ada's agent", lastAuthorType = "agent", lastAuthorId = ME))
        assertEquals(ChatLogic.PreviewAuthor.Agent("Ada's agent"), ChatLogic.previewAuthor(channel, ME))
        val own = thread(threadJson("c2", "Returns", listOf(user(ME, "Ada Lovelace"), user("u2", "Claire Martin")), last = "On my way", lastAuthor = "Ada Lovelace", lastAuthorId = ME))
        assertEquals(ChatLogic.PreviewAuthor.None, ChatLogic.previewAuthor(own, ME))
        val theirs = thread(threadJson("c3", "Returns", listOf(user(ME, "Ada Lovelace"), user("u2", "Claire Martin")), last = "Thanks", lastAuthor = "Claire Martin"))
        assertEquals(ChatLogic.PreviewAuthor.Person("Claire Martin"), ChatLogic.previewAuthor(theirs, ME))
        // In the agent's own DM its lines carry no name.
        val dm = thread(threadJson("a", null, listOf(user(ME, "Ada Lovelace"), agent("s1", "ag1", "Support")), type = "agent_chat", last = "Done", lastAuthor = "Support", lastAuthorType = "agent", lastAuthorId = ME))
        assertEquals(ChatLogic.PreviewAuthor.None, ChatLogic.previewAuthor(dm, ME))
    }

    @Test
    fun anAgentsMessageIsNeverTheUsersOwn() {
        assertTrue(ChatLogic.isOwn(Fx.message(Fx.messageJson("m", "x", author = ME)), ME))
        assertFalse(ChatLogic.isOwn(Fx.message(Fx.messageJson("m", "x", author = ME, authorType = "agent")), ME))
        assertFalse(ChatLogic.isOwn(Fx.message(Fx.messageJson("m", "x")), ME))
    }

    @Test
    fun aFailedSendComesBackWhateverWasTypedMeanwhile() {
        assertEquals("Lost?", ChatLogic.restoreFailedText("", "Lost?"))
        assertEquals("Lost?\nand more", ChatLogic.restoreFailedText("and more", "Lost?"))
        assertEquals("Lost? already here", ChatLogic.restoreFailedText("Lost? already here", "Lost?"))
    }
}

class MentionsTest {
    @Test
    fun wireMentionsSplitIntoChipsAndPlainTextReadsAsAt() {
        val text = "Hi @[Claire Martin](user:u2), ask @[Support](agent:ag1)"
        assertEquals(
            listOf(TextPart.Plain("Hi "), TextPart.Mention("Claire Martin", "user:u2"), TextPart.Plain(", ask "), TextPart.Mention("Support", "agent:ag1")),
            Mentions.parts(text),
        )
        assertEquals("Hi @Claire Martin, ask @Support", Mentions.plain(text))
    }

    @Test
    fun plainTakesTheSigilFromTheRefAsTheChipDoes() {
        assertEquals("see #ticket-73482013", Mentions.plain("see @[ticket-73482013](tickets:ticket:t1)"))
        assertEquals("#ticket-6507", Mentions.plain("@[#ticket-6507](tickets:ticket:t1)"))
    }

    @Test
    fun theAtTokenUnderTheCaretIsAQueryOnlyAtAWordStart() {
        assertEquals(MentionQuery("cla", 3, 7), Mentions.queryAt("Hi @cla", 7))
        assertNull(Mentions.queryAt("mail@cla", 8))
        assertNull(Mentions.queryAt("Hi @cla rest", 12))
        assertEquals(MentionQuery("", 0, 1), Mentions.queryAt("@", 1))
    }

    @Test
    fun pickingACandidateInsertsItsWireFormAndMovesTheCaret() {
        val q = Mentions.queryAt("Hi @cla", 7)!!
        val (text, caret) = Mentions.insert("Hi @cla", q, MentionCandidate("u2", "Claire [M]", "user"))!!
        assertEquals("Hi @[Claire [M\\]](user:u2) ", text)
        assertEquals(text.length, caret)
        assertNull(Mentions.wire(MentionCandidate("bad id!", "X", "user")))
    }

    @Test
    fun theComposerShowsMentionsAsAtLabelAndMapsOffsetsBothWays() {
        val wire = "Hi @[Claire](user:u2) ok"
        val d = Mentions.Display(wire)
        assertEquals("Hi @Claire ok", d.shown)
        assertEquals(listOf(3 until 10), d.mentionRanges)
        assertEquals(3, d.toShown(3))
        assertEquals(10, d.toShown(10)) // inside the mention: its end
        assertEquals(11, d.toShown(22))
        assertEquals(wire.length, d.toWire(d.shown.length))
        assertEquals(21, d.toWire(6)) // inside the chip: after the mention
    }
}
