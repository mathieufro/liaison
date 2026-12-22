// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.withStyle
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import sh.liaison.core.contract.ListThreadMessagesDataItem
import sh.liaison.core.markdown.InlineTokens
import sh.liaison.mobile.R
import sh.liaison.mobile.shell.LocalToday

/** Test tags of the Chats and conversation screens. */
object ThreadTags {
    const val CHATS = "chats.screen"
    const val CHATS_SEARCH = "chats.search"
    const val CHATS_COMPOSE = "chats.compose"
    const val CHATS_NEW_MESSAGE = "chats.compose.message"
    const val CHATS_NEW_CHANNEL = "chats.compose.channel"
    const val SHARE_BANNER = "chats.share"
    const val SHARE_CANCEL = "chats.share.cancel"
    const val CAMERA_OFF = "attach.cameraOff"
    const val CAMERA_OFF_SETTINGS = "attach.cameraOff.settings"
    const val CHATS_ARCHIVED = "chats.archived"
    const val CHATS_LIST = "chats.list"
    const val CHATS_MORE_CHANNELS = "chats.moreChannels"
    const val CHATS_EMPTY_SEARCH = "chats.noMatch"
    const val CHATS_PICK = "chats.pick"
    fun row(id: String) = "threads.row.$id"
    fun section(name: String) = "chats.section.$name"
    const val ROW_ACTIONS = "chats.rowActions"
    const val ACTION_PIN = "chats.action.pin"
    const val ACTION_MUTE = "chats.action.mute"
    const val ACTION_ARCHIVE = "chats.action.archive"
    const val ACTION_READ = "chats.action.read"
    const val ARCHIVED_SCREEN = "chats.archived.screen"
    fun unarchive(id: String) = "chats.archived.unarchive.$id"

    const val THREAD = "thread.screen"
    const val THREAD_TITLE = "thread.title"
    const val THREAD_CHANNEL_GLYPH = "thread.channelGlyph"
    const val AGENT_TURN_AUTHOR = "thread.agentTurnAuthor"
    const val THREAD_MENU = "thread.menu"
    const val THREAD_MENU_PIN = "thread.menu.pin"
    const val THREAD_MENU_MUTE = "thread.menu.mute"
    const val THREAD_MENU_ARCHIVE = "thread.menu.archive"
    const val THREAD_MENU_DETAILS = "thread.menu.details"
    const val THREAD_MENU_LEAVE = "thread.menu.leave"
    const val LEAVE_CONFIRM = "thread.leave.confirm"
    const val LEAVE_CANCEL = "thread.leave.cancel"
    const val DETAILS_SHEET = "thread.details"
    const val MESSAGES = "thread.messages"
    fun message(key: String) = "thread.message.$key"
    fun bubble(key: String) = "thread.message.$key.bubble"
    const val AGENT_HEADER = "thread.agentHeader"
    fun day(date: LocalDate) = "thread.day.$date"
    const val UNREAD_MARKER = "thread.unreadMarker"
    const val LOADING_OLDER = "thread.loadingOlder"
    const val NEW_BELOW = "thread.newBelow"
    const val EMPTY = "thread.empty"
    const val TYPING = "thread.typing"
    const val RECONNECTING = "thread.reconnecting"
    fun reaction(messageKey: String, emoji: String) = "thread.reaction.$messageKey.$emoji"
    fun replies(messageKey: String) = "thread.replies.$messageKey"
    fun attachment(id: String) = "thread.attachment.$id"

    const val ACTIONS_SHEET = "thread.actions"
    fun quickReact(emoji: String) = "thread.actions.react.$emoji"
    const val MORE_EMOJI = "thread.actions.moreEmoji"
    const val ACTION_REPLY = "thread.actions.reply"
    const val ACTION_QUOTE = "thread.actions.quote"
    const val ACTION_COPY = "thread.actions.copy"
    const val ACTION_EDIT = "thread.actions.edit"
    const val ACTION_DELETE = "thread.actions.delete"
    const val DELETE_CONFIRM = "thread.delete.confirm"
    const val DELETE_CANCEL = "thread.delete.cancel"
    const val EDIT_FIELD = "thread.edit.field"
    const val EDIT_SAVE = "thread.edit.save"
    const val EDIT_CANCEL = "thread.edit.cancel"
    const val REACTIONS_SHEET = "thread.reactions"
    fun removeReaction(emoji: String) = "thread.reactions.remove.$emoji"
    const val REACTIONS_ADD = "thread.reactions.add"
    const val EMOJI_PICKER = "thread.emojiPicker"
    fun emoji(emoji: String) = "thread.emoji.$emoji"

    const val COMPOSER = "thread.composer"
    const val COMPOSER_FIELD = "thread.composer.field"
    const val COMPOSER_SEND = "thread.composer.send"
    const val COMPOSER_ATTACH = "thread.composer.attach"
    const val COMPOSER_EMOJI = "thread.composer.emoji"
    const val COMPOSER_HOLD = "thread.composer.hold"
    const val QUOTE_BAR = "thread.composer.quote"
    const val QUOTE_REMOVE = "thread.composer.quote.remove"
    const val ATTACH_SHEET = "thread.attach"
    const val ATTACH_CAMERA = "thread.attach.camera"
    const val ATTACH_PHOTOS = "thread.attach.photos"
    const val ATTACH_FILES = "thread.attach.files"
    fun pending(id: String) = "thread.pending.$id"
    fun pendingRemove(id: String) = "thread.pending.remove.$id"
    fun pendingRetry(id: String) = "thread.pending.retry.$id"
    const val MENTIONS = "thread.mentions"
    fun mention(id: String) = "thread.mention.$id"

    const val REPLIES = "replies.screen"

    const val NEW_CONVERSATION = "new.screen"
    const val NEW_TO_FIELD = "new.to"
    const val NEW_NAME_FIELD = "new.name"
    const val NEW_SUBMIT = "new.submit"
    fun newChip(id: String) = "new.chip.$id"
    fun newSuggestion(id: String) = "new.suggestion.$id"
    fun newConversation(id: String) = "new.conversation.$id"
}

/** An agent's raw name in the user's language: "{User}'s agent", "Personal agent", "Deleted user". */
@Composable
@ReadOnlyComposable
fun agentDisplayName(raw: String): String {
    if (raw == AgentNames.DELETED_USER) return stringResource(R.string.kernel_deletedUser)
    if (raw == AgentNames.PERSONAL) return stringResource(R.string.kernel_agents_kindPersonal)
    val owner = AgentNames.ownerOf(raw)
    return if (owner != null) stringResource(R.string.kernel_agents_ownersAgent, owner) else raw
}

@Composable
@ReadOnlyComposable
fun conversationName(name: ConversationName): String =
    when (name) {
        is ConversationName.Title -> name.text
        is ConversationName.Agent -> agentDisplayName(name.rawName)
        is ConversationName.People -> name.firstNames.map { if (it == AgentNames.DELETED_USER) stringResource(R.string.kernel_deletedUser) else it }.joinToString(", ")
        ConversationName.JustYou -> stringResource(R.string.kernel_threadsUi_justYou)
    }

/** A message's author as shown: an agent by its own name (never the human), a person by theirs. */
@Composable
@ReadOnlyComposable
fun authorName(m: ListThreadMessagesDataItem): String {
    val raw = m.authorName?.takeIf { it.isNotBlank() }
    return if (m.authorType == "agent") {
        raw?.let { agentDisplayName(it) } ?: stringResource(R.string.kernel_threadsUi_agent)
    } else {
        raw?.let { if (it == AgentNames.DELETED_USER) stringResource(R.string.kernel_deletedUser) else it } ?: ""
    }
}

@Composable
@ReadOnlyComposable
fun typingText(line: ChatLogic.TypingLine): String =
    when (line) {
        is ChatLogic.TypingLine.One -> stringResource(R.string.kernel_threadsUi_typingOne, line.name)
        is ChatLogic.TypingLine.Two -> stringResource(R.string.kernel_threadsUi_typingTwo, line.a, line.b)
        is ChatLogic.TypingLine.Many -> stringResource(R.string.kernel_threadsUi_typingMany, line.count.toString())
    }

@Composable
@ReadOnlyComposable
private fun today(): LocalDate = LocalToday.current ?: LocalDate.now(ZoneId.systemDefault())

/** The day separator: Today, Yesterday, then the localized date. */
@Composable
@ReadOnlyComposable
fun dayLabel(date: LocalDate): String {
    val today = today()
    return when (date) {
        today -> stringResource(R.string.kernel_homeSidebar_today)
        today.minusDays(1) -> stringResource(R.string.native_conversation_yesterday)
        else -> {
            val locale = androidx.compose.ui.platform.LocalConfiguration.current.locales[0]
            val skeleton = if (date.year == today.year) "EEEEdMMMM" else "EEEEdMMMMy"
            DateTimeFormatter.ofPattern(android.text.format.DateFormat.getBestDateTimePattern(locale, skeleton), locale).format(date)
        }
    }
}

/** The time of a message in the locale's clock (`9:41 AM` in en-US, `09:41` in fr), like the list's. */
fun clockTime(iso: String, zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault()): String {
    val ms = ChatLogic.epochMs(iso) ?: return ""
    val pattern = android.text.format.DateFormat.getBestDateTimePattern(locale, "jm")
    return DateTimeFormatter.ofPattern(pattern, locale).format(java.time.Instant.ofEpochMilli(ms).atZone(zone))
}

/** A message's text with its mentions as chips (a soft container, never an alarm colour). */
@Composable
fun messageText(content: String): AnnotatedString {
    val chip = SpanStyle(
        color = MaterialTheme.colorScheme.onSecondaryContainer,
        background = MaterialTheme.colorScheme.secondaryContainer,
        fontWeight = FontWeight.Medium,
    )
    return remember(content, chip) {
        buildAnnotatedString {
            for (part in Mentions.parts(content)) {
                when (part) {
                    is TextPart.Plain -> append(part.text)
                    is TextPart.Mention -> withStyle(chip) { append(InlineTokens.chipText(part.ref, part.label)) }
                }
            }
        }
    }
}

/** The composer shows `@[Label](user:id)` as `@Label`, styled as a chip. */
class MentionTransformation(private val chipColor: Color, private val chipBackground: Color) : VisualTransformation {
    override fun filter(text: AnnotatedString): TransformedText {
        val display = Mentions.Display(text.text)
        val shown = buildAnnotatedString {
            append(display.shown)
            for (r in display.mentionRanges) addStyle(SpanStyle(color = chipColor, background = chipBackground), r.first, r.last + 1)
        }
        return TransformedText(
            shown,
            object : OffsetMapping {
                override fun originalToTransformed(offset: Int): Int = display.toShown(offset)

                override fun transformedToOriginal(offset: Int): Int = display.toWire(offset)
            },
        )
    }

    override fun equals(other: Any?): Boolean = other is MentionTransformation && other.chipColor == chipColor && other.chipBackground == chipBackground

    override fun hashCode(): Int = chipColor.hashCode() * 31 + chipBackground.hashCode()
}

/** "12 KB", "3.4 MB": a file's size for its row. */
fun fileSize(bytes: Double): String =
    when {
        bytes >= 1_000_000 -> String.format(Locale.getDefault(), "%.1f MB", bytes / 1_000_000) // native-i18n-ignore: unit symbol
        bytes >= 1_000 -> String.format(Locale.getDefault(), "%.0f KB", bytes / 1_000) // native-i18n-ignore: unit symbol
        else -> String.format(Locale.getDefault(), "%.0f B", bytes) // native-i18n-ignore: unit symbol
    }
