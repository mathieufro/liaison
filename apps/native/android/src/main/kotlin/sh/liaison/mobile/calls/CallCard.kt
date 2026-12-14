// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import sh.liaison.core.api.Timestamps
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.Avatar
import sh.liaison.mobile.threads.LocalChatZone

/** One of a call's two Knowledge documents, as the card opens it. */
data class CallDocument(val documentId: String, val summary: Boolean)

/**
 * What a conversation gives its call cards: who is in the thread, the signed-in user, and
 * where Transcript and Summary go (their Knowledge document, D64).
 */
class CallCardHost(
    val me: String,
    val people: (String) -> CallPerson?,
    val onDocument: (CallDocument) -> Unit,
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
 * member; once the call is over, Transcript and Summary for the people in the call, each
 * opening its Knowledge document (the server is the authority: it shares them with the call
 * members only). Everyone else sees "Summary visible to the people in the call".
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
                    for (p in people.take(6)) Avatar(p.name.ifBlank { "?" }, size = 24.dp, seed = p.id, testTag = "${CallTags.CARD}.person.${p.id}")
                }
            }
            val zone = LocalChatZone.current
            meta.transcriptionOffAt?.let { at ->
                val time = runCatching {
                    DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withZone(zone).format(Instant.ofEpochMilli(Timestamps.epochMs(at)!!))
                }.getOrNull()
                if (time != null) {
                    Text(stringResource(R.string.calls_ui_transcribedUntil, time), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.testTag(CallTags.CARD_TRANSCRIBED_UNTIL))
                }
            }
            val docsVisible = !live && (meta.hasSummary || meta.transcript == "available")
            if (docsVisible && !member) MembersOnly()
            if (member && !live) {
                val transcript = meta.transcriptDocumentId
                val summary = meta.summaryDocumentId
                if (transcript != null || summary != null) {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        if (transcript != null) {
                            DocumentButton(R.string.calls_ui_transcript, CallTags.CARD_TRANSCRIPT) { host.onDocument(CallDocument(transcript, summary = false)) }
                        }
                        if (summary != null) {
                            DocumentButton(R.string.calls_ui_summary, CallTags.CARD_SUMMARY) { host.onDocument(CallDocument(summary, summary = true)) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DocumentButton(label: Int, tag: String, onClick: () -> Unit) {
    TextButton(onClick = onClick, modifier = Modifier.heightIn(min = 48.dp).testTag(tag)) {
        Icon(CallIcons.Transcript, contentDescription = null, modifier = Modifier.size(16.dp))
        Text(stringResource(label), modifier = Modifier.padding(start = 6.dp))
    }
}

@Composable
private fun MembersOnly() {
    Text(stringResource(R.string.calls_ui_summaryMembersOnly), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.testTag(CallTags.CARD_MEMBERS_ONLY))
}
