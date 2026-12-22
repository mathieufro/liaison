// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.text.input.TextFieldValue
import com.github.takahirom.roborazzi.captureRoboImage
import java.time.ZoneOffset
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.mobile.app.ListState
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics
import sh.liaison.mobile.shell.AppTab
import sh.liaison.mobile.shell.LocalToday
import sh.liaison.mobile.shell.LocalZone
import sh.liaison.mobile.shell.ShellFrame
import sh.liaison.mobile.threads.Fx.ME
import sh.liaison.mobile.threads.Fx.agent
import sh.liaison.mobile.threads.Fx.threadJson
import sh.liaison.mobile.threads.Fx.user

/** Sample conversations for the goldens (test data, not app copy). */
object ThreadSamples {
    val TODAY: java.time.LocalDate = java.time.LocalDate.of(2026, 11, 28)
    private val me = user(ME, "Ada Lovelace")
    private val claire = user("u2", "Claire Martin")
    private val tomas = user("u3", "Tomas Weber")

    val THREADS = ListState(
        listOf(
            threadJson("a1", null, listOf(me, agent("s1", "ag1", "Ada Lovelace's agent")), updatedAt = "2026-11-28T09:12:00Z", last = "Here is the summary of the returns this week.", lastAuthor = "Ada Lovelace's agent", lastAuthorType = "agent"),
            threadJson("a2", null, listOf(me, agent("s2", "ag2", "Support")), updatedAt = "2026-11-27T16:00:00Z", last = "Ticket 381 is answered."),
            threadJson("d1", null, listOf(me, claire), unread = 2, updatedAt = "2026-11-28T09:41:00Z", last = "The box arrived damaged, can we send a replacement before Friday?"),
            threadJson("d2", null, listOf(me, claire, tomas), updatedAt = "2026-11-26T11:00:00Z", last = "Thanks, done."),
            threadJson("c1", "Returns", listOf(me, claire), pinned = true, updatedAt = "2026-11-28T08:00:00Z", last = "Weekly numbers are in.", lastAuthor = "Tomas Weber"),
            threadJson("c2", "Weekly sales review", listOf(me, claire), muted = true, unread = 5, updatedAt = "2026-11-27T10:00:00Z", last = "Agenda attached"),
            threadJson("c3", "Warehouse", listOf(me, tomas), updatedAt = "2026-11-25T10:00:00Z", last = "Pallets on Monday."),
            threadJson("c4", "Design", listOf(me, tomas), updatedAt = "2026-11-20T10:00:00Z", last = "New mockups."),
            threadJson("c5", "Hiring", listOf(me, tomas), updatedAt = "2026-11-19T10:00:00Z", last = "Two interviews."),
        ).map(Fx::thread),
        loading = false,
    )

    private val reactions = """[{"count":2,"emoji":"👍","reacted":true,"users":[{"id":"$ME","name":"Ada Lovelace"},{"id":"u3","name":"Tomas Weber"}]},{"count":1,"emoji":"🎉","reacted":false,"users":[{"id":"u3","name":"Tomas Weber"}]},{"count":1,"emoji":"rocket","reacted":false,"users":[{"id":"u3","name":"Tomas Weber"}]}]"""
    private val file = """[{"createdAt":"2026-11-28T09:30:00Z","disposition":"attachment","filename":"return-label.pdf","id":"f1","mimeType":"application/pdf","ordinal":0,"sizeBytes":184320}]"""

    val MESSAGES = listOf(
        Fx.messageJson("m1", "Morning! Did the replacement ship?", at = "2026-11-27T08:30:00Z"),
        Fx.messageJson("m2", "Not yet, waiting for the label.", author = ME, authorName = "Ada Lovelace", at = "2026-11-27T08:34:00Z"),
        Fx.messageJson("m3", "The box arrived damaged, can we send a replacement before Friday? @[Ada Lovelace](user:$ME)", at = "2026-11-28T09:30:00Z", reactions = reactions, replyCount = 3),
        Fx.messageJson("m4", "Here is the label.", at = "2026-11-28T09:31:00Z", attachments = file),
        Fx.messageJson("m5", null, at = "2026-11-28T09:35:00Z", deletedAt = "2026-11-28T09:36:00Z"),
        Fx.messageJson("m6", "I drafted the reply to the customer and the return label is attached to the ticket.", author = "u9", authorName = "Ada Lovelace's agent", authorType = "agent", at = "2026-11-28T09:40:00Z"),
        Fx.messageJson("m7", "Perfect, sending it now.", author = ME, authorName = "Ada Lovelace", at = "2026-11-28T09:41:00Z", editedAt = "2026-11-28T09:42:00Z"),
    ).map { ChatMessage(Fx.message(it)) }

    val HEADER = ThreadHeader(ConversationName.Title("Returns"), isChannel = true, isMuted = false, isPinned = true, topic = "Damaged parcels", description = null, userIds = listOf(ME, "u2"), isAdmin = false)

    val CONVERSATION = ConversationState(header = HEADER, messages = MESSAGES, loading = false, onlineCount = 2)

    val COMPOSING = CONVERSATION.copy(
        typing = listOf("Claire Martin"),
        quote = MESSAGES[2],
        attachments = listOf(
            PendingAttachment("p1", "box-photo.jpg", "image/jpeg", 2_400_000, progress = 0.4f),
            PendingAttachment("p2", "scan.pdf", "application/pdf", 90_000, failed = true, failureReason = "File is too large"),
        ),
    )

    /** A chat with one agent: the person's turns as bubbles, the agent's as full-width answers. */
    val AGENT_HEADER = ThreadHeader(ConversationName.Agent("Ada Lovelace's agent"), isChannel = false, isMuted = false, isPinned = false, topic = null, description = null, userIds = listOf(ME), isAdmin = false, type = "agent_chat")

    val AGENT_CHAT = ConversationState(
        header = AGENT_HEADER,
        messages = listOf(
            Fx.messageJson("g1", "Which orders from last week are still waiting for a label?", author = ME, authorName = "Ada Lovelace", at = "2026-11-27T16:10:00Z"),
            Fx.messageJson("g2", "Two orders are waiting: 1042 and 1047. Both are paid and packed.\n\nI can print the labels now if you want.", author = "u9", authorName = "Ada Lovelace's agent", authorType = "agent", at = "2026-11-27T16:11:00Z"),
            Fx.messageJson("g3", "Yes please, print both.", author = ME, authorName = "Ada Lovelace", at = "2026-11-28T09:02:00Z"),
            Fx.messageJson("g4", "Done. The labels for 1042 and 1047 are in the print queue.", author = "u9", authorName = "Ada Lovelace's agent", authorType = "agent", at = "2026-11-28T09:03:00Z"),
        ).map { ChatMessage(Fx.message(it)) },
        loading = false,
    )

    val REPLIES = ConversationState(
        header = HEADER,
        root = MESSAGES[2],
        messages = listOf(
            Fx.messageJson("r1", "I can take it.", author = "u3", authorName = "Tomas Weber", at = "2026-11-28T09:44:00Z", replyRootId = "m3"),
            Fx.messageJson("r2", "Thanks Tomas!", author = ME, authorName = "Ada Lovelace", at = "2026-11-28T09:46:00Z", replyRootId = "m3"),
        ).map { ChatMessage(Fx.message(it)) },
        loading = false,
    )
}

/** A quiet image for inline attachments in the goldens. */
/** The zone the goldens were recorded in; CI runs in UTC. */
val SHOT_ZONE: java.time.ZoneId = java.time.ZoneId.of("Europe/Paris")

val FakeImages = AttachmentImages { ImageBitmap(160, 120) }

/**
 * The Chats and conversation screens in light/dark at font scale 1.0 and 2.0, with the
 * kit's semantics contract (tags, TalkBack names, no clipped text). Goldens:
 * src/test/screenshots/threads_*.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class ThreadsScreenshotTest(private val variant: KitVariant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = KitVariant.entries.map { arrayOf(it) }
    }

    @get:Rule
    val compose = createComposeRule()

    @Before
    fun setUp() = variant.apply()

    private fun shot(name: String, mainTag: String, content: @Composable () -> Unit) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                    Box(Modifier.fillMaxSize()) {
                        CompositionLocalProvider(LocalToday provides ThreadSamples.TODAY, LocalZone provides SHOT_ZONE, LocalAttachmentImages provides FakeImages) { content() }
                    }
                }
            }
        }
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/threads_${name}_${variant.id}.png")
    }

    private val noRow = ChatRowActions({}, {}, { _, _ -> }, { _, _ -> }, {})

    @Test
    fun chats() = shot("chats", ThreadTags.CHATS) {
        ShellFrame(AppTab.THREADS, {}) {
            ChatsScreen(ThreadSamples.THREADS, ME, "Ada Lovelace", setOf("d1"), null, false, noRow, {}, {}, {}, {})
        }
    }

    @Test
    fun chatsEmptySearch() = shot("chatsEmpty", ThreadTags.CHATS) {
        ChatsScreen(ListState(emptyList(), loading = false), ME, "Ada Lovelace", emptySet(), null, false, noRow, {}, {}, {}, {})
    }

    @Test
    fun archived() = shot("archived", ThreadTags.ARCHIVED_SCREEN) {
        ArchivedScreen(ListState(ThreadSamples.THREADS.items!!.takeLast(2), loading = false), ME, {}, {}, {}, {})
    }

    @Test
    fun conversation() = shot("conversation", ThreadTags.THREAD) {
        ConversationScreen(ThreadSamples.CONVERSATION, ME, false, TextFieldValue(""), {}, ConversationActions(onBack = {}, onSend = { true }), zone = ZoneOffset.UTC)
    }

    @Test
    fun conversationComposing() = shot("composing", ThreadTags.THREAD) {
        ConversationScreen(ThreadSamples.COMPOSING, ME, false, TextFieldValue("I'll check with @[Tomas Weber](user:u3) "), {}, ConversationActions(onBack = {}, onSend = { true }), zone = ZoneOffset.UTC)
    }

    @Test
    fun conversationEmpty() = shot("conversationEmpty", ThreadTags.EMPTY) {
        ConversationScreen(ConversationState(header = ThreadSamples.HEADER, messages = emptyList(), loading = false, reconnecting = true), ME, true, TextFieldValue(""), {}, ConversationActions(onBack = {}, onSend = { true }))
    }

    @Test
    fun agentChat() = shot("agentChat", ThreadTags.THREAD) {
        ConversationScreen(ThreadSamples.AGENT_CHAT, ME, false, TextFieldValue(""), {}, ConversationActions(onBack = {}, onSend = { true }), zone = ZoneOffset.UTC)
    }

    @Test
    fun replies() = shot("replies", ThreadTags.REPLIES) {
        ConversationScreen(ThreadSamples.REPLIES, ME, false, TextFieldValue(""), {}, ConversationActions(onBack = {}, onSend = { true }), replies = true, zone = ZoneOffset.UTC)
    }

    @Test
    fun newMessage() = shot("newMessage", ThreadTags.NEW_CONVERSATION) {
        NewConversationScreen(false, ThreadSamples.THREADS.items!!, ME, { emptyList() }, {}, { _, _ -> null }, {}, {})
    }

    @Test
    fun newChannel() = shot("newChannel", ThreadTags.NEW_CONVERSATION) {
        NewConversationScreen(true, ThreadSamples.THREADS.items!!, ME, { emptyList() }, {}, { _, _ -> null }, {}, {})
    }
}

/** A tablet window: the rail, the Chats list beside the open conversation, and the empty detail. */
@RunWith(org.robolectric.RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w1000dp-h700dp-xhdpi")
class ThreadsWideScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private fun wide(name: String, selected: String?) {
        KitVariant.Light1.apply()
        RuntimeEnvironment.setQualifiers("w1000dp-h700dp-xhdpi")
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                    CompositionLocalProvider(LocalToday provides ThreadSamples.TODAY, LocalZone provides SHOT_ZONE, LocalAttachmentImages provides FakeImages) {
                        ShellFrame(AppTab.THREADS, {}) {
                            ChatsListDetail(
                                selected = selected,
                                list = { ChatsScreen(ThreadSamples.THREADS, ME, "Ada Lovelace", emptySet(), selected, false, ChatRowActions({}, {}, { _, _ -> }, { _, _ -> }, {}), {}, {}, {}, {}) },
                                detail = { beside ->
                                    ConversationScreen(ThreadSamples.CONVERSATION, ME, false, TextFieldValue(""), {}, ConversationActions(onBack = if (beside) null else ({}), onSend = { true }), zone = ZoneOffset.UTC)
                                },
                            )
                        }
                    }
                }
            }
        }
        compose.onNodeWithTag(ThreadTags.row("d1")).assertIsDisplayed()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/threads_${name}_light_1.0.png")
    }

    @Test
    fun listBesideTheConversation() {
        wide("wide", "c1")
        compose.onNodeWithTag(ThreadTags.THREAD).assertIsDisplayed()
    }

    @Test
    fun pickAConversation() {
        wide("widePick", null)
        compose.onNodeWithTag(ThreadTags.CHATS_PICK).assertIsDisplayed()
    }
}
