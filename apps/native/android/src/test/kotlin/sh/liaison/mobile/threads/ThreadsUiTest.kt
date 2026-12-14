// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasAnyDescendant
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.text.input.TextFieldValue
import java.lang.management.ManagementFactory
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.mobile.app.ListState
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.shell.LocalToday
import sh.liaison.mobile.threads.Fx.ME

/** The Chats and conversation screens' behaviour, driven like a user would. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class ThreadsUiTest {
    @get:Rule
    val compose = createComposeRule()

    private fun content(block: @Composable () -> Unit) =
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background) {
                    CompositionLocalProvider(LocalToday provides ThreadSamples.TODAY) { block() }
                }
            }
        }

    // ---- Chats ----------------------------------------------------------------------------------

    @Test
    fun chatsShowsTheSectionsFoldsChannelsAndSearchFiltersToNoMatch() {
        val opened = mutableListOf<String>()
        content {
            ChatsScreen(ThreadSamples.THREADS, ME, "Ada Lovelace", setOf("d1"), null, false, ChatRowActions({ opened += it }, {}, { _, _ -> }, { _, _ -> }, {}), {}, {}, {}, {})
        }
        for (s in listOf("agents", "unread", "dms", "channels")) compose.onNodeWithTag(ThreadTags.section(s)).assertExists()
        // c2 is muted with unread: never lifted into Unread; five channels fold after three.
        compose.onNodeWithTag(ThreadTags.CHATS_LIST).performScrollToNode(hasTestTag(ThreadTags.CHATS_MORE_CHANNELS))
        compose.onNodeWithTag(ThreadTags.CHATS_MORE_CHANNELS).performClick()
        compose.onNodeWithTag(ThreadTags.CHATS_LIST).performScrollToNode(hasTestTag(ThreadTags.row("c5")))
        compose.onNodeWithTag(ThreadTags.row("c5")).performClick()
        assertEquals(listOf("c5"), opened)
        compose.onNodeWithTag(ThreadTags.CHATS_SEARCH).performTextInput("zzz")
        compose.onNodeWithTag(ThreadTags.CHATS_EMPTY_SEARCH).assertIsDisplayed()
    }

    @Test
    fun aLongAgentAnswerKeepsItsChatsRowShort() {
        val long = List(12) { "The agent wrote paragraph ${it + 1} of a long answer about the preamp shipping date." }.joinToString(" ")
        val threads = ListState(
            listOf(Fx.thread(Fx.threadJson("a9", null, listOf(Fx.user(ME, "Ada Lovelace"), Fx.agent("s9", "ag9", "Ada Lovelace's agent")), updatedAt = "2026-11-28T09:12:00Z", last = long, lastAuthor = "Ada Lovelace's agent", lastAuthorType = "agent"))),
            loading = false,
        )
        content {
            ChatsScreen(threads, ME, "Ada Lovelace", emptySet(), null, false, ChatRowActions({}, {}, { _, _ -> }, { _, _ -> }, {}), {}, {}, {}, {})
        }
        val height = compose.onNodeWithTag(ThreadTags.row("a9")).fetchSemanticsNode().size.height
        val density = compose.density.density
        // Two preview lines and the name: well under 160 dp (the whole answer would be over a thousand).
        assertTrue("row is ${height / density} dp tall", height / density < 160f)
        assertEquals(2, ChatLogic.previewMaxLines(1f))
        assertEquals(Int.MAX_VALUE, ChatLogic.previewMaxLines(2f))
    }

    @Test
    fun aLongPressOpensTheChatActionsAndMuteGoesToTheModel() {
        var muted: Pair<String, Boolean>? = null
        var archived: String? = null
        content {
            ChatsScreen(ThreadSamples.THREADS, ME, "Ada Lovelace", emptySet(), null, false, ChatRowActions({}, {}, { _, _ -> }, { id, m -> muted = id to m }, { archived = it }), {}, {}, {}, {})
        }
        compose.onNodeWithTag(ThreadTags.row("d1")).performTouchInput { longClick() }
        compose.onNodeWithTag(ThreadTags.ACTION_MUTE).performClick()
        assertEquals("d1" to true, muted)
        compose.onNodeWithTag(ThreadTags.row("d1")).performTouchInput { longClick() }
        compose.onNodeWithTag(ThreadTags.ACTION_ARCHIVE).performClick()
        assertEquals("d1", archived)
    }

    @Test
    fun theComposeMenuOffersNewMessageAndNewChannel() {
        var which = ""
        content {
            ChatsScreen(ThreadSamples.THREADS, ME, null, emptySet(), null, false, ChatRowActions({}, {}, { _, _ -> }, { _, _ -> }, {}), {}, { which = "message" }, { which = "channel" }, { which = "archived" })
        }
        compose.onNodeWithTag(ThreadTags.CHATS_COMPOSE).performClick()
        compose.onNodeWithTag(ThreadTags.CHATS_NEW_CHANNEL).performClick()
        assertEquals("channel", which)
        compose.onNodeWithTag(ThreadTags.CHATS_ARCHIVED).performClick()
        assertEquals("archived", which)
    }

    // ---- the conversation ---------------------------------------------------------------------

    private class Calls {
        val reacted = mutableListOf<Pair<String, String>>()
        val deleted = mutableListOf<String>()
        var editing: String? = null
        var replies: String? = null
        val sent = mutableListOf<String>()
    }

    private fun conversation(state: ConversationState, calls: Calls, accept: Boolean = true, mentions: List<MentionCandidate> = emptyList()) {
        content {
            var text by androidx.compose.runtime.remember { mutableStateOf(TextFieldValue("")) }
            ConversationScreen(
                state, ME, false, text, { text = it },
                ConversationActions(
                    onBack = {},
                    onSend = {
                        calls.sent += it
                        accept
                    },
                    onReact = { id, e -> calls.reacted += id to e },
                    onDelete = { calls.deleted += it },
                    onStartEdit = { calls.editing = it },
                    onReplies = { calls.replies = it },
                    canEdit = { it.item.authorId == ME },
                    canDelete = { it.item.authorId == ME },
                    onSearchMentions = { mentions },
                ),
                zone = ZoneOffset.UTC,
            )
        }
    }

    @Test
    fun anotherPersonsMessageOffersNoEditOrDeleteAndOwnOffersBoth() {
        val calls = Calls()
        conversation(ThreadSamples.CONVERSATION, calls)
        compose.onNodeWithTag(ThreadTags.message("m6")).performClick()
        compose.onNodeWithTag(ThreadTags.ACTIONS_SHEET).assertIsDisplayed()
        compose.onNodeWithTag(ThreadTags.ACTION_EDIT).assertDoesNotExist()
        compose.onNodeWithTag(ThreadTags.ACTION_DELETE).assertDoesNotExist()
        compose.onNodeWithTag(ThreadTags.ACTION_REPLY).performClick()
        assertEquals("m6", calls.replies)
        compose.onNodeWithTag(ThreadTags.message("m7")).performTouchInput { longClick() }
        compose.onNodeWithTag(ThreadTags.ACTION_EDIT).performClick()
        assertEquals("m7", calls.editing)
    }

    @Test
    fun deleteAlwaysAsksAndCancelKeepsTheMessage() {
        val calls = Calls()
        conversation(ThreadSamples.CONVERSATION, calls)
        compose.onNodeWithTag(ThreadTags.message("m7")).performClick()
        compose.onNodeWithTag(ThreadTags.ACTION_DELETE).performClick()
        compose.onNodeWithTag(ThreadTags.DELETE_CANCEL).performClick()
        assertTrue(calls.deleted.isEmpty())
        compose.onNodeWithTag(ThreadTags.message("m7")).performClick()
        compose.onNodeWithTag(ThreadTags.ACTION_DELETE).performClick()
        compose.onNodeWithTag(ThreadTags.DELETE_CONFIRM).performClick()
        assertEquals(listOf("m7"), calls.deleted)
    }

    @Test
    fun aReactionChipOpensTheCardAndNeverTogglesByItself() {
        val calls = Calls()
        conversation(ThreadSamples.CONVERSATION, calls)
        compose.onNodeWithTag(ThreadTags.MESSAGES).performScrollToNode(hasTestTag(ThreadTags.reaction("m3", "👍")))
        compose.onNodeWithTag(ThreadTags.reaction("m3", "👍")).performClick()
        compose.onNodeWithTag(ThreadTags.REACTIONS_SHEET).assertIsDisplayed()
        assertTrue("a chip tap toggles nothing", calls.reacted.isEmpty())
        compose.onNodeWithTag(ThreadTags.removeReaction("👍")).performClick()
        assertEquals(listOf("m3" to "👍"), calls.reacted)
        compose.onNodeWithTag(ThreadTags.removeReaction("🎉")).assertDoesNotExist()
    }

    @Test
    fun aReactionStoredAsAShortcodeShowsItsEmojiNeverItsNameOrABox() {
        conversation(ThreadSamples.CONVERSATION, Calls())
        val chip = hasTestTag(ThreadTags.reaction("m3", "rocket"))
        compose.onNodeWithTag(ThreadTags.MESSAGES).performScrollToNode(chip)
        compose.onNode(chip and hasAnyDescendant(hasText("🚀")), useUnmergedTree = true).assertExists()
        compose.onAllNodes(hasText("rocket", substring = true), useUnmergedTree = true).assertCountEquals(0)
    }

    @Test
    fun theQuickReactionStripReacts() {
        val calls = Calls()
        conversation(ThreadSamples.CONVERSATION, calls)
        compose.onNodeWithTag(ThreadTags.message("m7")).performClick()
        compose.onNodeWithTag(ThreadTags.quickReact("🎉")).performClick()
        assertEquals(listOf("m7" to "🎉"), calls.reacted)
    }

    @Test
    fun deletedMessagesShowNoTextAndAgentsAreNamedAsAgents() {
        conversation(ThreadSamples.CONVERSATION, Calls())
        fun row(id: String, text: String) = compose.onNode(hasTestTag(ThreadTags.message(id)) and hasAnyDescendant(hasText(text, substring = true)), useUnmergedTree = true).assertExists()
        row("m5", "[message deleted]")
        row("m6", "Ada Lovelace's agent")
        row("m7", "(edited)")
        compose.onNodeWithText("Ada Lovelace's agent", substring = true).assertExists()
    }

    @Test
    fun typingAndAnAtMentionPickerInTheComposer() {
        val calls = Calls()
        conversation(
            ThreadSamples.CONVERSATION.copy(typing = listOf("Claire Martin", "Tomas Weber")),
            calls,
            mentions = listOf(MentionCandidate("u3", "Tomas Weber", "user")),
        )
        compose.onNode(hasTestTag(ThreadTags.TYPING) and hasAnyDescendant(hasText("Claire Martin and Tomas Weber are typing..."))).assertExists()
        compose.onNodeWithTag(ThreadTags.COMPOSER_FIELD).performTextInput("Ask @To")
        compose.waitUntil(3_000) { compose.onAllNodes(hasTestTag(ThreadTags.mention("u3"))).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag(ThreadTags.mention("u3")).performClick()
        compose.onNodeWithTag(ThreadTags.COMPOSER_SEND).performClick()
        assertEquals(listOf("Ask @[Tomas Weber](user:u3) "), calls.sent)
    }

    @Test
    fun aRefusedSendKeepsTheText() {
        val calls = Calls()
        conversation(ThreadSamples.CONVERSATION, calls, accept = false)
        compose.onNodeWithTag(ThreadTags.COMPOSER_FIELD).performTextInput("Stay here")
        compose.onNodeWithTag(ThreadTags.COMPOSER_SEND).performClick()
        compose.onNodeWithTag(ThreadTags.COMPOSER_FIELD).assertTextContains("Stay here")
    }

    @Test
    fun aFailedUploadSaysWhyAndSendWaitsLineShowsWhileQueued() {
        conversation(ThreadSamples.COMPOSING.copy(queuedText = "Photo"), Calls())
        compose.onNodeWithText("Attachment failed: File is too large").assertIsDisplayed()
        compose.onNode(hasTestTag(ThreadTags.COMPOSER_HOLD) and hasAnyDescendant(hasText("Send when files finish uploading"))).assertExists()
        compose.onNodeWithTag(ThreadTags.pendingRetry("p2")).assertIsDisplayed()
    }

    @Test
    fun anExistingDmIsOpenedNotDuplicated() {
        var existing: String? = null
        var started = false
        content {
            NewConversationScreen(
                channel = false,
                threads = ThreadSamples.THREADS.items!!,
                me = ME,
                search = { listOf(MentionCandidate("u2", "Claire Martin", "user")) },
                onOpenExisting = { existing = it },
                onStart = { _, _ ->
                    started = true
                    null
                },
                onOpened = {},
                onBack = {},
            )
        }
        compose.onNodeWithTag(ThreadTags.NEW_TO_FIELD).performTextInput("Cla")
        compose.waitUntil(3_000) { compose.onAllNodes(hasTestTag(ThreadTags.newSuggestion("u2"))).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag(ThreadTags.newSuggestion("u2")).performClick()
        compose.onNodeWithTag(ThreadTags.NEW_SUBMIT).assertTextContains("Open conversation").performClick()
        assertEquals("d1", existing)
        assertFalse(started)
    }

    // ---- a chat with an agent ---------------------------------------------------------------------

    @Test
    fun aChatWithAnAgentPutsThePersonsTurnsAtTheEndAndNamesTheAgentOnce() {
        content {
            ConversationScreen(ThreadSamples.AGENT_CHAT, ME, false, TextFieldValue(""), {}, ConversationActions(onBack = {}, onSend = { true }), zone = ZoneOffset.UTC)
        }
        val list = compose.onNodeWithTag(ThreadTags.MESSAGES).getUnclippedBoundsInRoot()
        val mine = compose.onNodeWithTag(ThreadTags.bubble("g3"), useUnmergedTree = true).assertIsDisplayed().getUnclippedBoundsInRoot()
        // End-aligned (16 dp from the edge), and a short turn hugs its text: never the full width.
        assertEquals(list.right.value - 16f, mine.right.value, 1f)
        assertTrue("a short turn does not span the row", mine.left > list.left + (list.right - list.left) * 0.2f)
        // The agent's answer is no bubble, and its row draws no avatar.
        compose.onAllNodes(hasTestTag(ThreadTags.bubble("g4")), useUnmergedTree = true).assertCountEquals(0)
        compose.onAllNodes(hasTestTag("${ThreadTags.message("g4")}.avatar"), useUnmergedTree = true).assertCountEquals(0)
        // TalkBack still hears who wrote each turn.
        compose.onNodeWithTag(ThreadTags.message("g4")).assertTextContains("Ada Lovelace's agent", substring = true)
        compose.onNodeWithTag(ThreadTags.message("g3")).assertTextContains("Ada Lovelace", substring = true)
        // The agent is named once, at the top of the conversation.
        compose.onNodeWithTag(ThreadTags.MESSAGES).performScrollToNode(hasTestTag(ThreadTags.AGENT_HEADER))
        compose.onNodeWithTag(ThreadTags.AGENT_HEADER).assertIsDisplayed()
    }

    @Test
    fun aTeamThreadKeepsItsLog() {
        content {
            ConversationScreen(ThreadSamples.CONVERSATION, ME, false, TextFieldValue(""), {}, ConversationActions(onBack = {}, onSend = { true }), zone = ZoneOffset.UTC)
        }
        compose.onAllNodes(hasTestTag(ThreadTags.bubble("m7")), useUnmergedTree = true).assertCountEquals(0)
        compose.onAllNodes(hasTestTag(ThreadTags.AGENT_HEADER)).assertCountEquals(0)
    }

    // ---- scrolling ------------------------------------------------------------------------------

    private fun many(n: Int, from: Int = 0): List<ChatMessage> =
        (from until from + n).map { i ->
            val at = java.time.Instant.parse("2026-11-20T00:00:00Z").plusSeconds(i * 600L).toString()
            ChatMessage(Fx.message(Fx.messageJson("m$i", "Message number $i with some text to wrap on the line", author = if (i % 3 == 0) ME else "u2", at = at)))
        }

    @Test
    fun olderMessagesLoadAboveWithoutMovingWhatTheUserReads() {
        var state by mutableStateOf(ConversationState(header = ThreadSamples.HEADER, messages = many(60, from = 100), loading = false, hasOlder = true))
        val list = LazyListState()
        content {
            ConversationScreen(state, ME, false, TextFieldValue(""), {}, ConversationActions(onBack = {}, onSend = { true }), zone = ZoneOffset.UTC, listState = list)
        }
        compose.runOnIdle { kotlinx.coroutines.runBlocking { list.scrollToItem(20) } }
        compose.waitForIdle()
        val anchor = list.layoutInfo.visibleItemsInfo.first().key
        state = state.copy(messages = many(50, from = 50) + state.messages!!)
        compose.waitForIdle()
        assertEquals("the row under the eye stays", anchor, list.layoutInfo.visibleItemsInfo.first().key)
        state = state.copy(messages = state.messages!! + many(1, from = 400))
        compose.waitForIdle()
        assertEquals(anchor, list.layoutInfo.visibleItemsInfo.first().key)
        compose.onNodeWithTag(ThreadTags.NEW_BELOW).assertIsDisplayed()
    }

    @Test
    fun yourOwnMessageTakesTheListToTheFootWhileOthersWaitBelow() {
        var state by mutableStateOf(ConversationState(header = ThreadSamples.HEADER, messages = many(60, from = 100), loading = false))
        val list = LazyListState()
        content {
            ConversationScreen(state, ME, false, TextFieldValue(""), {}, ConversationActions(onBack = {}, onSend = { true }), zone = ZoneOffset.UTC, listState = list)
        }
        // Reading older messages (the thread opened at its first unread).
        compose.runOnIdle { kotlinx.coroutines.runBlocking { list.scrollToItem(20) } }
        compose.waitForIdle()
        state = state.copy(messages = state.messages!! + many(1, from = 400)) // someone else's: wait below
        compose.waitForIdle()
        assertTrue("another person's message leaves the reader where they were", list.firstVisibleItemIndex > 1)
        compose.onNodeWithTag(ThreadTags.NEW_BELOW).assertIsDisplayed()
        state = state.copy(messages = state.messages!! + many(1, from = 402)) // the person's own message, just sent
        compose.waitForIdle()
        assertEquals("the list follows your own message to the foot", 0, list.firstVisibleItemIndex)
        compose.onAllNodes(hasTestTag(ThreadTags.NEW_BELOW)).assertCountEquals(0)
        // At the foot, the answers that follow (several rows) come into view as they arrive, also
        // with the foot row a little scrolled (the keyboard, a grown composer): the list anchors
        // that row by key, so the new rows would land below the screen.
        compose.runOnIdle { kotlinx.coroutines.runBlocking { list.scrollToItem(0, 30) } }
        compose.waitForIdle()
        state = state.copy(messages = state.messages!! + many(1, from = 404)) // others: 404 and 406, 407
        compose.waitForIdle()
        state = state.copy(messages = state.messages!! + many(2, from = 406))
        compose.waitForIdle()
        assertEquals("the list stays at its foot as answers arrive", 0, list.firstVisibleItemIndex)
        assertEquals("the newest row is the one on screen", state.messages!!.last().key, list.layoutInfo.visibleItemsInfo.first().key)
        compose.onAllNodes(hasTestTag(ThreadTags.NEW_BELOW)).assertCountEquals(0)
    }

    /**
     * A virtualisation guard for S21, NOT the S21 frame budget. 500 messages fling for 600
     * frames on Robolectric: the list composes only what shows, is keyed, and really
     * scrolls. Nothing is drawn on the JVM (no RenderThread, no GPU) and the timing below is
     * the test thread's CPU time for composition + layout per frame, so it only catches a gross
     * regression (a frame's work over [COMPOSE_CEILING_MS]); it says nothing about JankStats.
     * CPU time, not the wall clock: a frame's wall clock also counts the time the OS gave other
     * processes (a landing runs this beside other builds), which failed the guard with no
     * change to the list's work.
     * S21 (JankStats under 1% on a device) is measured at the walk and is not met until then.
     */
    @Test
    fun fiveHundredMessagesFlingStaysVirtualisedAndKeyed() {
        val list = LazyListState()
        val state = ConversationState(header = ThreadSamples.HEADER, messages = many(500), loading = false)
        content {
            ConversationScreen(state, ME, false, TextFieldValue(""), {}, ConversationActions(onBack = {}, onSend = { true }), zone = ZoneOffset.UTC, listState = list)
        }
        compose.waitForIdle()
        assertTrue("virtualised", list.layoutInfo.visibleItemsInfo.size < 40)
        assertTrue("every message is in the list", list.layoutInfo.totalItemsCount >= 500)
        compose.mainClock.autoAdvance = false
        val cpu = ManagementFactory.getThreadMXBean()
        assertTrue("thread CPU time is measurable", cpu.isCurrentThreadCpuTimeSupported)
        cpu.isThreadCpuTimeEnabled = true
        val frames = mutableListOf<Long>()
        repeat(FRAMES) { f ->
            if (f % 30 == 0) compose.onNodeWithTag(ThreadTags.MESSAGES).performTouchInput { swipeDown(durationMillis = 120) }
            val t0 = cpu.currentThreadCpuTime
            compose.mainClock.advanceTimeByFrame()
            frames += (cpu.currentThreadCpuTime - t0) / 1_000_000
        }
        compose.mainClock.autoAdvance = true
        val measured = frames.drop(WARMUP)
        val slow = measured.count { it > COMPOSE_CEILING_MS }
        println("S21 virtualisation guard (not a jank measure): frames=${measured.size} over${COMPOSE_CEILING_MS}ms=$slow p50=${measured.sorted()[measured.size / 2]}ms max=${measured.max()}ms reached=${list.firstVisibleItemIndex}")
        assertTrue("the fling scrolled far (${list.firstVisibleItemIndex})", list.firstVisibleItemIndex > 100)
        assertTrue("frames whose composition passed ${COMPOSE_CEILING_MS} ms: $slow of ${measured.size}", slow <= measured.size / 100)
    }

    private companion object {
        const val FRAMES = 600
        const val WARMUP = 60
        const val COMPOSE_CEILING_MS = 50L
    }
}
