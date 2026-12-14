// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.mail

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import sh.liaison.core.mail.MailFolder
import sh.liaison.core.mail.MailRow
import sh.liaison.core.mail.MailboxState
import sh.liaison.core.mail.MailboxStatus
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.LiaisonIcons
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags

/** What the list does on a tap (the models' calls; tests pass no-ops). */
class MailListActions(
    val onBack: (() -> Unit)? = null,
    val onOpen: (String) -> Unit = {},
    val onFolder: (MailFolder) -> Unit = {},
    val onSearch: (String) -> Unit = {},
    val onRefresh: () -> Unit = {},
    val onLoadMore: () -> Unit = {},
    val onCompose: () -> Unit = {},
    val onStar: (String, Boolean) -> Unit = { _, _ -> },
    val onUnlock: () -> Unit = {},
    val onLock: () -> Unit = {},
    val onAlarm: () -> Unit = {},
    val onDismissNotice: () -> Unit = {},
)

/**
 * The mail list (charter app-tab:mail:inbox): folders (every inbox, each account,
 * assigned to me, starred, sent, trash), search, rows with sender, subject and
 * snippet, paging to the end. A private mailbox shows the locked panel until it
 * is unlocked; its rows read "Encrypted message" meanwhile, never an empty
 * subject. Offline: the cached rows (metadata only) under the offline banner.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MailListScreen(state: MailListState, mailbox: MailboxState, offline: Boolean, actions: MailListActions) {
    // Kept while any opened text is still in state (a late open racing a lock), not only while UNLOCKED.
    MailSecureWindow(active = mailbox.status == MailboxStatus.UNLOCKED || state.opened.isNotEmpty())
    var folders by rememberSaveable { mutableStateOf(false) }
    Scaffold(
        modifier = Modifier.testTag(MailTags.LIST),
        contentWindowInsets = androidx.compose.foundation.layout.WindowInsets(0.dp),
        topBar = {
            TopAppBar(
                title = {
                    TextButton(onClick = { folders = true }, modifier = Modifier.testTag(MailTags.FOLDERS)) {
                        Text(folderLabel(state.folder, state), style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Icon(LiaisonIcons.ExpandMore, contentDescription = stringResource(R.string.native_mail_folders))
                    }
                },
                navigationIcon = {
                    if (actions.onBack != null) {
                        IconButton(onClick = actions.onBack, modifier = Modifier.testTag(AppTags.BACK)) {
                            Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.kernel_back))
                        }
                    }
                },
                actions = {
                    if (state.permissions.write) {
                        IconButton(onClick = actions.onCompose, modifier = Modifier.testTag(MailTags.COMPOSE)) {
                            Icon(MailIcons.Edit, contentDescription = stringResource(R.string.mail_compose))
                        }
                    }
                },
            )
        },
    ) { insets ->
        Column(Modifier.fillMaxSize().padding(insets)) {
            if (offline) OfflineBanner(Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            MailboxBanner(mailbox, actions.onUnlock, actions.onLock, actions.onAlarm, state.jobs)
            OutlinedTextField(
                value = state.search,
                onValueChange = actions.onSearch,
                placeholder = { Text(stringResource(R.string.mail_searchConversations)) },
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(MailTags.SEARCH),
            )
            state.notice?.let { MailNoticeLine(it, actions.onDismissNotice) }
            Box(Modifier.fillMaxSize()) { ListBody(state, actions) }
        }
    }
    if (folders) {
        LiaisonBottomSheet(onDismissRequest = { folders = false }, modifier = Modifier.testTag(MailTags.FOLDER_SHEET)) {
            val all = MailFolder.FIXED.take(1) + state.accounts.map { MailFolder.Account(it.id) } + MailFolder.FIXED.drop(1)
            for (folder in all) {
                Text(
                    folderLabel(folder, state),
                    style = MaterialTheme.typography.bodyLarge,
                    fontWeight = if (folder == state.folder) FontWeight.SemiBold else FontWeight.Normal,
                    modifier = Modifier.fillMaxWidth().clickable {
                        folders = false
                        actions.onFolder(folder)
                    }.padding(horizontal = 24.dp, vertical = 14.dp).testTag(MailTags.folder(folder.key)),
                )
            }
        }
    }
}

@Composable
private fun folderLabel(folder: MailFolder, state: MailListState): String = when (folder) {
    MailFolder.Inbox -> stringResource(R.string.mail_inbox)
    is MailFolder.Account -> state.accounts.firstOrNull { it.id == folder.accountId }?.emailAddress ?: stringResource(R.string.mail_inbox)
    MailFolder.AssignedToMe -> stringResource(R.string.mail_assignedToMe)
    MailFolder.Starred -> stringResource(R.string.mail_starred)
    MailFolder.Sent -> stringResource(R.string.mail_sent)
    MailFolder.Trash -> stringResource(R.string.mail_trash)
}

@Composable
private fun ListBody(state: MailListState, actions: MailListActions) {
    val rows = state.shown
    when {
        rows == null && (state.loading || state.isSearch) -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(Modifier.testTag(MailTags.LOADING))
        }
        rows == null || (state.failed && rows.isEmpty()) -> ErrorState(
            stringResource(R.string.native_mail_loadFailed),
            onRetry = actions.onRefresh,
            modifier = Modifier.testTag(MailTags.LOAD_FAILED),
        )
        state.isSearch && state.searchFailed -> ErrorState(stringResource(R.string.native_mail_searchFailed), onRetry = { actions.onSearch(state.search) })
        rows.isEmpty() -> EmptyState(
            stringResource(if (state.isSearch) R.string.mail_noMatchingConversations else R.string.mail_noConversations),
            modifier = Modifier.testTag(MailTags.EMPTY),
        )
        else -> {
            val list = rememberLazyListState()
            val nearEnd by remember { derivedStateOf { list.layoutInfo.visibleItemsInfo.lastOrNull()?.index?.let { it >= list.layoutInfo.totalItemsCount - 5 } == true } }
            LaunchedEffect(nearEnd, state.nextCursor) { if (nearEnd && state.nextCursor != null && !state.loadMoreFailed) actions.onLoadMore() }
            LazyColumn(Modifier.fillMaxSize().testTag(MailTags.ROWS), state = list) {
                items(rows, key = { it.id }) { row ->
                    MailRowView(row, state, actions)
                    HorizontalDivider()
                }
                if (!state.isSearch && state.nextCursor != null) {
                    item(key = "more") {
                        Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) {
                            if (state.loadMoreFailed) {
                                TextButton(onClick = actions.onLoadMore, modifier = Modifier.testTag(MailTags.LOAD_MORE)) { Text(stringResource(R.string.native_mail_retry)) }
                            } else {
                                CircularProgressIndicator()
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MailRowView(row: MailRow, state: MailListState, actions: MailListActions) {
    val opened = state.opened[row.id]
    val sender = row.senderName?.takeIf { it.isNotBlank() } ?: row.senderEmail ?: stringResource(R.string.mail_unknownSender)
    val subject = when {
        row.isSealed -> opened?.subject ?: stringResource(R.string.native_mail_lockedRow)
        else -> row.subject?.takeIf { it.isNotBlank() } ?: stringResource(R.string.mail_noSubject)
    }
    val snippet = if (row.isSealed) opened?.snippet else row.snippet
    Row(
        Modifier.fillMaxWidth().clickable { actions.onOpen(row.id) }.padding(horizontal = 16.dp, vertical = 10.dp).testTag(MailTags.row(row.id)),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    sender,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = if (row.isRead) FontWeight.Normal else FontWeight.Bold,
                    // Two lines, so a long name wraps at large text sizes instead of being cut.
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Text(row.lastMessageAt?.let { sh.liaison.mobile.shell.displayRowTime(it) }.orEmpty(), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                if (row.isSealed && opened == null) Icon(AppIcons.Lock, contentDescription = null, modifier = Modifier.padding(end = 2.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(subject, style = MaterialTheme.typography.bodyMedium, fontWeight = if (row.isRead) FontWeight.Normal else FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (!snippet.isNullOrBlank()) {
                Text(snippet, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
        if (state.permissions.write) {
            IconButton(onClick = { actions.onStar(row.id, !row.isStarred) }, modifier = Modifier.testTag(MailTags.star(row.id))) {
                Icon(
                    if (row.isStarred) MailIcons.Star else MailIcons.StarOutline,
                    contentDescription = stringResource(if (row.isStarred) R.string.mail_unstar else R.string.mail_star),
                    tint = if (row.isStarred) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
fun MailNoticeLine(notice: MailNotice, onDismiss: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(MailTags.NOTICE), verticalAlignment = Alignment.CenterVertically) {
        Text(
            stringResource(if (notice == MailNotice.OFFLINE) R.string.native_mail_offlineWrite else R.string.native_mail_actionFailed),
            style = MaterialTheme.typography.bodyMedium,
            modifier = Modifier.weight(1f),
        )
        IconButton(onClick = onDismiss) { Icon(LiaisonIcons.Close, contentDescription = stringResource(R.string.native_mail_dismiss)) }
    }
}

/** The mail screens' test tags (UI tests and screenshot goldens find their parts by these). */
object MailTags {
    const val LIST = "mail.list"
    const val FOLDERS = "mail.folders"
    const val FOLDER_SHEET = "mail.folders.sheet"
    const val COMPOSE = "mail.compose"
    const val SEARCH = "mail.search"
    const val LABELS = "mail.conversation.labels"
    const val CONVERSATION_SUBJECT = "mail.conversation.subject"
    const val SENDER = "mail.message.sender"
    const val RECIPIENTS = "mail.message.recipients"
    const val ROWS = "mail.rows"
    const val LOADING = "mail.loading"
    const val LOAD_FAILED = "mail.loadFailed"
    const val EMPTY = "mail.empty"
    const val LOAD_MORE = "mail.loadMore"
    const val NOTICE = "mail.notice"
    const val LOCKED_PANEL = "mail.mailbox.locked"
    const val UNLOCK = "mail.mailbox.unlock"
    const val LOCK = "mail.mailbox.lock"
    const val UNLOCK_SHEET = "mail.mailbox.sheet"
    const val PASSWORD = "mail.mailbox.password"
    const val SUBMIT = "mail.mailbox.submit"
    const val PASSKEY = "mail.mailbox.passkey"
    const val UNLOCK_ERROR = "mail.mailbox.error"
    const val NO_METHOD = "mail.mailbox.noMethod"
    const val ALARM = "mail.mailbox.alarm"
    const val JOBS = "mail.mailbox.jobs"
    const val JOBS_PROGRESS = "mail.mailbox.jobs.progress"
    const val ALARM_OPEN = "mail.mailbox.alarm.open"
    const val ALARM_ERROR = "mail.mailbox.alarm.error"
    const val CONVERSATION = "mail.conversation"
    const val HTML = "mail.message.html"
    const val SHOW_IMAGES = "mail.message.showImages"
    const val ALWAYS_IMAGES = "mail.message.alwaysImages"
    const val OLDER = "mail.conversation.older"
    const val REPLY = "mail.conversation.reply"
    const val REPLY_ALL = "mail.conversation.replyAll"
    const val FORWARD = "mail.conversation.forward"
    const val ARCHIVE = "mail.conversation.archive"
    const val TRASH = "mail.conversation.trash"
    const val RESTORE = "mail.conversation.restore"
    const val STAR = "mail.conversation.star"
    const val UNREAD = "mail.conversation.unread"
    const val LOCKED_MESSAGE = "mail.message.locked"
    const val UNOPENABLE = "mail.message.unopenable"
    const val ATTACHMENT_FAILED = "mail.attachment.failed"
    const val COMPOSER = "mail.composer"
    const val CLOSE = "mail.composer.close"
    const val CC_BCC = "mail.composer.ccBcc"
    const val MESSAGES = "mail.conversation.messages"
    const val TO = "mail.composer.to"
    const val CC = "mail.composer.cc"
    const val BCC = "mail.composer.bcc"
    const val SUBJECT = "mail.composer.subject"
    const val BODY = "mail.composer.body"
    const val SEND = "mail.composer.send"
    const val ATTACH = "mail.composer.attach"
    const val FROM = "mail.composer.from"
    const val COMPOSE_ERROR = "mail.composer.error"
    const val MAYBE_SENT = "mail.composer.maybeSent"
    const val SEND_AGAIN = "mail.composer.sendAgain"
    const val COMMERCIAL = "mail.composer.commercial"
    const val WORK_ROW = "work.row.mail"

    fun folder(key: String) = "mail.folder.$key"
    fun row(id: String) = "mail.row.$id"
    fun star(id: String) = "mail.row.star.$id"
    fun message(id: String) = "mail.message.$id"
    fun attachment(id: String) = "mail.attachment.$id"
    fun file(localId: String) = "mail.composer.file.$localId"
}
