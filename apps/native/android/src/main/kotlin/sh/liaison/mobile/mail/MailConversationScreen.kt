// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.mail

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AssistChip
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import sh.liaison.core.mail.MailAttachment
import sh.liaison.core.mail.MailContent
import sh.liaison.core.mail.MailLabels
import sh.liaison.core.mail.MailMessage
import sh.liaison.core.mail.MailPermissions
import sh.liaison.core.mail.MailboxState
import sh.liaison.core.mail.MailboxStatus
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.Avatar
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.Pill
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags

class MailConversationActions(
    /** Back to the list; null when the list shows beside the conversation (wide windows). */
    val onBack: (() -> Unit)? = {},
    val onRetry: () -> Unit = {},
    val onOlder: () -> Unit = {},
    val onReply: (MailMessage, all: Boolean) -> Unit = { _, _ -> },
    val onForward: (MailMessage) -> Unit = {},
    val onArchive: () -> Unit = {},
    val onTrash: () -> Unit = {},
    val onRestore: () -> Unit = {},
    val onStar: (Boolean) -> Unit = {},
    val onUnread: () -> Unit = {},
    val onShowImages: (String) -> Unit = {},
    val onAlwaysImages: (MailMessage) -> Unit = {},
    val onAttachment: (MailAttachment) -> Unit = {},
    val onUnlock: () -> Unit = {},
    val onLock: () -> Unit = {},
    val onAlarm: () -> Unit = {},
    val onDismissNotice: () -> Unit = {},
)

/**
 * One conversation (charter app-tab:mail:conversation): its messages, each with
 * sender, recipients and time, the body in the no-script view (remote images only
 * once allowed, through the server's proxy), files to save, and the actions the
 * person's scopes allow. A sealed message reads "This message is encrypted" until
 * the mailbox is unlocked, and "could not be opened" if this keyring cannot open it:
 * never an empty body.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun MailConversationScreen(
    state: MailConversationState,
    mailbox: MailboxState,
    permissions: MailPermissions,
    offline: Boolean,
    actions: MailConversationActions,
    resources: MailResources?,
) {
    // Mail content on screen: no screenshot, a blank app-switcher card.
    MailSecureWindow()
    val row = state.row
    val list = androidx.compose.foundation.lazy.rememberLazyListState()
    // As in Mail: the subject is the page's heading; the bar names it only once it scrolls away.
    val headerGone by remember { derivedStateOf { list.firstVisibleItemIndex > 0 } }
    Scaffold(
        modifier = Modifier.testTag(MailTags.CONVERSATION),
        contentWindowInsets = androidx.compose.foundation.layout.WindowInsets(0.dp),
        topBar = {
            TopAppBar(
                title = {
                    if (headerGone && state.messages != null) {
                        Text(
                            state.subject()?.takeIf { it.isNotBlank() } ?: stringResource(R.string.mail_noSubject),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                },
                navigationIcon = {
                    actions.onBack?.let { back ->
                        IconButton(onClick = back, modifier = Modifier.testTag(AppTags.BACK)) {
                            Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.kernel_back))
                        }
                    }
                },
                actions = {
                    if (row != null && permissions.write) {
                        IconButton(onClick = { actions.onStar(!row.isStarred) }, modifier = Modifier.testTag(MailTags.STAR)) {
                            Icon(if (row.isStarred) MailIcons.Star else MailIcons.StarOutline, contentDescription = stringResource(if (row.isStarred) R.string.mail_unstar else R.string.mail_star))
                        }
                        IconButton(onClick = actions.onUnread, modifier = Modifier.testTag(MailTags.UNREAD)) {
                            Icon(MailIcons.MarkUnread, contentDescription = stringResource(R.string.mail_markUnread))
                        }
                        if (row.status == "open") {
                            IconButton(onClick = actions.onArchive, modifier = Modifier.testTag(MailTags.ARCHIVE)) {
                                Icon(MailIcons.Archive, contentDescription = stringResource(R.string.mail_archive))
                            }
                            IconButton(onClick = actions.onTrash, modifier = Modifier.testTag(MailTags.TRASH)) {
                                Icon(MailIcons.Delete, contentDescription = stringResource(R.string.native_mail_moveToTrash))
                            }
                        } else {
                            IconButton(onClick = actions.onRestore, modifier = Modifier.testTag(MailTags.RESTORE)) {
                                Icon(MailIcons.MoveToInbox, contentDescription = stringResource(R.string.native_mail_restore))
                            }
                        }
                    }
                },
            )
        },
    ) { insets ->
        Column(Modifier.fillMaxSize().padding(insets)) {
            if (offline) OfflineBanner(Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            val sealed = state.messages.orEmpty().any { it.isSealed }
            if (sealed) MailboxBanner(mailbox, actions.onUnlock, actions.onLock, actions.onAlarm)
            state.notice?.let { MailNoticeLine(it, actions.onDismissNotice) }
            if (state.attachmentFailed) {
                Text(
                    stringResource(R.string.native_mail_attachmentFailed),
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.padding(horizontal = 16.dp).testTag(MailTags.ATTACHMENT_FAILED),
                )
            }
            when {
                state.messages == null && state.loading -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                state.messages == null -> ErrorState(
                    stringResource(if (state.forbidden) R.string.mail_conversationUnavailable else R.string.mail_conversationLoadFailed),
                    onRetry = if (state.forbidden) null else actions.onRetry,
                )
                // Edge to edge: no tab bar under a conversation on a phone (D34); the last message clears the gesture bar.
                else -> LazyColumn(
                    Modifier.fillMaxSize().testTag(MailTags.MESSAGES),
                    state = list,
                    contentPadding = androidx.compose.foundation.layout.WindowInsets.navigationBars.asPaddingValues(),
                ) {
                    // The header: the subject, then the conversation's labels (envelope, never
                    // sealed; the first two as on the web) as the kit's pills.
                    item(key = "subject") {
                        val labels = MailLabels.visible(row?.labels.orEmpty()).take(2)
                        Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                state.subject()?.takeIf { it.isNotBlank() } ?: stringResource(if (sealed && mailbox.status != MailboxStatus.UNLOCKED) R.string.native_mail_lockedRow else R.string.mail_noSubject),
                                style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold),
                                modifier = Modifier.semantics { heading() }.testTag(MailTags.CONVERSATION_SUBJECT),
                            )
                            if (labels.isNotEmpty()) {
                                FlowRow(
                                    Modifier.testTag(MailTags.LABELS),
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    verticalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    labels.forEach { label -> Pill(label) }
                                }
                            }
                        }
                    }
                    // The apps' panels, folded into one row under the header (D35 #12).
                    row?.id?.let { id ->
                        item(key = "addonSlots") {
                            sh.liaison.mobile.apphost.AddOnSlotCards("mail:conversation:banner", id, hostKey = "mailConversationId", collapsed = true)
                        }
                    }
                    if (state.olderCursor != null) {
                        item(key = "older") {
                            TextButton(onClick = actions.onOlder, enabled = !state.loadingOlder, modifier = Modifier.padding(horizontal = 8.dp).testTag(MailTags.OLDER)) {
                                Text(stringResource(R.string.native_mail_olderMessages))
                            }
                        }
                    }
                    items(state.messages, key = { it.id }) { m ->
                        MessageView(m, state, permissions, actions, resources)
                        HorizontalDivider()
                    }
                }
            }
        }
    }
}

/**
 * The sender as Mail shows it: avatar, name and time, then "To:" folded to the first recipient
 * and a count until tapped. Everything wraps; nothing is cut at a large font scale.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SenderRow(m: MailMessage) {
    val name = m.from?.display ?: stringResource(R.string.mail_unknownSender)
    var shown by rememberSaveable(m.id) { mutableStateOf(false) }
    val everyone = m.to + m.cc
    Row(Modifier.fillMaxWidth().testTag(MailTags.SENDER), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        // The name is read beside it: the picture is decoration here.
        Avatar(name, size = 36.dp, seed = m.from?.email ?: name, modifier = Modifier.clearAndSetSemantics { })
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            FlowRow(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                Text(name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(end = 8.dp))
                Text(
                    m.sentAt?.let { sh.liaison.mobile.shell.displayTime(it) }.orEmpty(),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            val secondary = MaterialTheme.typography.bodySmall
            val muted = MaterialTheme.colorScheme.onSurfaceVariant
            when {
                everyone.isEmpty() -> Unit
                everyone.size == 1 -> Text(stringResource(R.string.mail_to2) + " " + everyone.single().display, style = secondary, color = muted)
                shown -> Column(
                    Modifier
                        .clickable(onClickLabel = stringResource(R.string.native_mail_hideRecipients)) { shown = false }
                        .testTag(MailTags.RECIPIENTS),
                ) {
                    if (m.to.isNotEmpty()) Text(stringResource(R.string.mail_to2) + " " + m.to.joinToString { it.display }, style = secondary, color = muted)
                    if (m.cc.isNotEmpty()) Text(stringResource(R.string.mail_cc2) + " " + m.cc.joinToString { it.display }, style = secondary, color = muted)
                }
                else -> Text(
                    stringResource(R.string.mail_to2) + " " + everyone.first().display + ", " +
                        pluralStringResource(R.plurals.native_mail_moreRecipients, everyone.size - 1, everyone.size - 1),
                    style = secondary,
                    color = muted,
                    modifier = Modifier
                        .clickable(onClickLabel = stringResource(R.string.native_mail_showRecipients)) { shown = true }
                        .testTag(MailTags.RECIPIENTS),
                )
            }
        }
    }
}

@Composable
private fun MessageView(
    m: MailMessage,
    state: MailConversationState,
    permissions: MailPermissions,
    actions: MailConversationActions,
    resources: MailResources?,
) {
    Column(Modifier.fillMaxWidth().padding(16.dp).testTag(MailTags.message(m.id)), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        SenderRow(m)
        m.sentBy?.let { Text(stringResource(R.string.native_mail_sentBy, it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        val html = state.html(m)
        val text = state.text(m)
        when {
            m.isSealed && m.id in state.unopenable -> Text(stringResource(R.string.native_mail_unopenable), color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag(MailTags.UNOPENABLE))
            m.isSealed && m.id !in state.opened -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.testTag(MailTags.LOCKED_MESSAGE)) {
                Icon(AppIcons.Lock, contentDescription = null)
                Text(stringResource(R.string.native_mail_lockedBody), style = MaterialTheme.typography.bodyMedium)
            }
            !html.isNullOrBlank() && resources != null -> {
                val allowed = state.imagesAllowed(m)
                if (!allowed && MailContent.remoteImageCount(html) > 0) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(stringResource(R.string.mail_imagesFromThisSenderAreHidden), style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                        TextButton(onClick = { actions.onShowImages(m.id) }, modifier = Modifier.testTag(MailTags.SHOW_IMAGES)) { Text(stringResource(R.string.mail_loadImages)) }
                        if (permissions.write) {
                            TextButton(onClick = { actions.onAlwaysImages(m) }, modifier = Modifier.testTag(MailTags.ALWAYS_IMAGES)) { Text(stringResource(R.string.mail_alwaysForThisSender)) }
                        }
                    }
                }
                MailHtmlView(html, allowed, m.attachments, resources, Modifier.fillMaxWidth().heightIn(min = 48.dp))
            }
            !text.isNullOrBlank() -> Text(text, style = MaterialTheme.typography.bodyMedium)
            else -> Text(stringResource(R.string.mail_noContent), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        val files = m.attachments.filter { !it.inline || it.contentId == null }
        if (files.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                for (a in files) {
                    AssistChip(
                        onClick = { actions.onAttachment(a) },
                        enabled = state.busyAttachment == null,
                        label = { Text(a.filename) },
                        leadingIcon = { Icon(MailIcons.Attach, contentDescription = null) },
                        modifier = Modifier.testTag(MailTags.attachment(a.id)),
                    )
                }
            }
        }
        if (permissions.write && !(m.isSealed && m.id !in state.opened)) {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                TextButton(onClick = { actions.onReply(m, false) }, modifier = Modifier.testTag(MailTags.REPLY)) { Text(stringResource(R.string.mail_reply2)) }
                TextButton(onClick = { actions.onReply(m, true) }, modifier = Modifier.testTag(MailTags.REPLY_ALL)) { Text(stringResource(R.string.mail_replyAll)) }
                TextButton(onClick = { actions.onForward(m) }, modifier = Modifier.testTag(MailTags.FORWARD)) { Text(stringResource(R.string.native_mail_forward)) }
            }
        }
    }
}
