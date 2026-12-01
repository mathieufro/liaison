// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import sh.liaison.core.contract.GetCallSummaryDataFollowupsItem
import sh.liaison.core.contract.GetCallSummaryDataFollowupsItemEmail
import sh.liaison.core.contract.GetCallSummaryDataFollowupsItemTask
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.Avatar
import sh.liaison.mobile.threads.LocalChatZone

/**
 * What a conversation gives its call cards: who is in the thread, the signed-in user, the
 * summary of a call (members only), and where Transcript and a follow-up go.
 */
class CallCardHost(
    val me: String,
    val people: (String) -> CallPerson?,
    val summary: (callId: String) -> CallSummarySource,
    val onTranscript: (callId: String) -> Unit,
    /** A follow-up is applied where its project or mailbox can be picked (Liaison on the web). */
    val onFollowup: (callId: String) -> Unit,
    val onShareFailed: () -> Unit = {},
)

val LocalCallCards = staticCompositionLocalOf<CallCardHost?> { null }

/** "Calling…", "Call in progress", "Call · 4:07", "Missed call", "Declined call", "Call ended: connection lost". */
@Composable
fun callCardStatus(meta: CallCardMeta): String = when (meta.status) {
    CallStatus.RINGING -> stringResource(R.string.calls_ui_cardRinging)
    CallStatus.ACTIVE -> stringResource(R.string.calls_ui_inProgress)
    CallStatus.MISSED -> stringResource(R.string.calls_ui_cardMissed)
    CallStatus.DECLINED -> stringResource(R.string.calls_ui_cardDeclined)
    CallStatus.FAILED -> stringResource(R.string.calls_ui_cardFailed)
    else -> meta.durationSec?.let { stringResource(R.string.calls_ui_cardDuration, CallLogic.duration(it)) } ?: stringResource(R.string.calls_ui_cardTitle)
}

/**
 * The call card in the conversation (ui:call-card): status and who was in it for every
 * member; the summary, follow-ups, share and Transcript only for the people in the call
 * (the server is the authority: a 403 reads as not a member). Nothing is created without a tap.
 */
@Composable
fun CallCard(meta: CallCardMeta, host: CallCardHost, modifier: Modifier = Modifier) {
    val live = meta.status.live
    val member = host.me in meta.participantIds
    val ids = if (live && meta.inCallIds != null) meta.inCallIds else meta.participantIds
    val people = ids.map { id -> host.people(id) ?: CallPerson(id, "") }
    Surface(
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        modifier = modifier.fillMaxWidth().testTag(CallTags.CARD),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val missed = meta.status == CallStatus.MISSED || meta.status == CallStatus.DECLINED
                Icon(if (missed) CallIcons.Missed else CallIcons.Call, contentDescription = null, modifier = Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(callCardStatus(meta), style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f).testTag(CallTags.CARD_STATUS))
            }
            if (people.isNotEmpty()) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    for (p in people.take(6)) Avatar(p.name.ifBlank { "?" }, size = 24.dp, testTag = "${CallTags.CARD}.person.${p.id}")
                }
            }
            val zone = LocalChatZone.current
            meta.transcriptionOffAt?.let { at ->
                val time = runCatching {
                    DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withZone(zone).format(Instant.parse(at))
                }.getOrNull()
                if (time != null) {
                    Text(stringResource(R.string.calls_ui_transcribedUntil, time), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.testTag(CallTags.CARD_TRANSCRIBED_UNTIL))
                }
            }
            if (!live && meta.hasSummary) {
                if (!member) {
                    MembersOnly()
                } else {
                    SummaryBlock(meta, host)
                }
            }
            if (member && !live && meta.transcript == "available") {
                TextButton(onClick = { host.onTranscript(meta.callId) }, modifier = Modifier.heightIn(min = 48.dp).testTag(CallTags.CARD_TRANSCRIPT)) {
                    Icon(CallIcons.Transcript, contentDescription = null, modifier = Modifier.size(16.dp))
                    Text(stringResource(R.string.calls_ui_transcript), modifier = Modifier.padding(start = 6.dp))
                }
            }
        }
    }
}

@Composable
private fun MembersOnly() {
    Text(stringResource(R.string.calls_ui_summaryMembersOnly), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.testTag(CallTags.CARD_MEMBERS_ONLY))
}

@Composable
private fun SummaryBlock(meta: CallCardMeta, host: CallCardHost) {
    val model = androidx.compose.runtime.remember(meta.callId) { host.summary(meta.callId) }
    LaunchedEffect(model) { model.load() }
    val state by model.state.collectAsState()
    val sharing by model.sharing.collectAsState()
    var expanded by rememberSaveable(meta.callId) { mutableStateOf(false) }
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    when (val s = state) {
        SummaryState.Loading -> Text(stringResource(R.string.calls_ui_summaryLoading), style = MaterialTheme.typography.labelMedium, color = quiet, modifier = Modifier.testTag(CallTags.CARD_SUMMARY_LOADING))
        SummaryState.Failed -> Text(stringResource(R.string.calls_ui_summaryFailed), style = MaterialTheme.typography.labelMedium, color = quiet, modifier = Modifier.testTag(CallTags.CARD_SUMMARY_FAILED))
        SummaryState.NotMember -> MembersOnly()
        SummaryState.None -> Unit
        is SummaryState.Ready -> Column(Modifier.testTag(CallTags.CARD_SUMMARY), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            val summary = s.summary.summary
            Text(summary.text, style = MaterialTheme.typography.bodyMedium)
            if (expanded) {
                for (p in summary.points) Row(verticalAlignment = Alignment.Top) {
                    Box(Modifier.padding(top = 7.dp, end = 8.dp).size(4.dp).background(quiet, CircleShape))
                    Text(p, style = MaterialTheme.typography.bodySmall, color = quiet)
                }
            }
            if (summary.points.isNotEmpty()) {
                TextButton(onClick = { expanded = !expanded }, modifier = Modifier.heightIn(min = 48.dp).testTag(CallTags.CARD_SUMMARY_TOGGLE)) {
                    Icon(if (expanded) CallIcons.ExpandLess else CallIcons.ExpandMore, contentDescription = null, modifier = Modifier.size(16.dp))
                    Text(stringResource(if (expanded) R.string.calls_ui_showLess else R.string.calls_ui_showMore), modifier = Modifier.padding(start = 4.dp))
                }
            }
            val followups = s.summary.followups.take(5)
            if (followups.isNotEmpty()) {
                Text(stringResource(R.string.calls_ui_followupsTitle), style = MaterialTheme.typography.labelLarge, color = quiet)
                Text(stringResource(R.string.native_calls_followupsOnWeb), style = MaterialTheme.typography.labelMedium, color = quiet)
                for (f in followups) Followup(meta.callId, f, host)
            }
            TextButton(
                onClick = { model.share { ok -> if (!ok) host.onShareFailed() } },
                enabled = !sharing,
                modifier = Modifier.heightIn(min = 48.dp).testTag(CallTags.CARD_SHARE),
            ) { Text(stringResource(R.string.calls_ui_shareSummary)) }
        }
    }
}

@Composable
private fun Followup(callId: String, f: GetCallSummaryDataFollowupsItem, host: CallCardHost) {
    when (f) {
        is GetCallSummaryDataFollowupsItemTask -> if (f.appliedTaskId != null) {
            Text(stringResource(R.string.calls_ui_taskCreatedOpen, f.title), style = MaterialTheme.typography.bodySmall, modifier = Modifier.testTag(CallTags.followup(f.n)))
        } else {
            TextButton(onClick = { host.onFollowup(callId) }, modifier = Modifier.heightIn(min = 48.dp).testTag(CallTags.followup(f.n))) {
                Text(stringResource(R.string.calls_ui_followupTask, f.title))
            }
        }
        is GetCallSummaryDataFollowupsItemEmail -> TextButton(onClick = { host.onFollowup(callId) }, modifier = Modifier.heightIn(min = 48.dp).testTag(CallTags.followup(f.n))) {
            Text(stringResource(R.string.calls_ui_followupEmail, f.subject))
        }
    }
}
