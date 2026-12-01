// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.Avatar
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.ui.Field
import sh.liaison.mobile.ui.FieldKind

/** Test tags of the call surfaces (accessibility identifiers). */
object CallTags {
    const val BUTTON = "call.button"
    const val RING_MENU = "call.ringMenu"
    const val RING_PICKER = "call.ringPicker"
    const val RING_FILTER = "call.ringPicker.filter"
    const val RING_SEND = "call.ringPicker.send"
    const val RING_EMPTY = "call.ringPicker.empty"
    fun ringPerson(id: String) = "call.ringPicker.person.$id"

    const val JOIN_BAR = "call.joinBar"
    const val JOIN_BAR_PEOPLE = "call.joinBar.people"
    const val JOIN = "call.joinBar.join"

    const val INCOMING = "call.incoming"
    const val INCOMING_ANSWER = "call.incoming.answer"
    const val INCOMING_DECLINE = "call.incoming.decline"
    const val INCOMING_BUSY = "call.incoming.busy"

    const val SCREEN = "call.screen"
    const val STATUS = "call.status"
    const val MINIMIZE = "call.minimize"
    const val BADGE = "call.transcription.badge"
    const val TRANSCRIPTION_SWITCH = "call.transcription.switch"
    const val TRANSCRIPTION_FAILED = "call.transcription.failed"
    fun tile(identity: String) = "call.tile.$identity"
    const val MUTE = "call.mute"
    const val SPEAKER = "call.speaker"
    const val CAMERA = "call.camera"
    const val RING = "call.ring"
    const val INVITE = "call.invite"
    const val LEAVE = "call.leave"
    const val MIC_OFF = "call.micOff"
    const val MIC_SETTINGS = "call.micOff.settings"
    const val STAGE = "call.stage"
    const val STAGE_GRID = "call.stage.grid"
    const val STAGE_MAIN = "call.stage.main"
    const val FILMSTRIP = "call.stage.filmstrip"
    const val SELF_VIEW = "call.stage.self"
    const val CONTROLS = "call.controls"
    const val TOP_BAR = "call.topBar"
    const val SHARE = "call.share"
    const val MORE = "call.more"
    const val MORE_SHEET = "call.more.sheet"
    const val MORE_SETTINGS = "call.more.settings"
    fun layout(id: String) = "call.layout.$id"
    const val PRESENTING = "call.presenting"
    const val STOP_PRESENTING = "call.presenting.stop"
    const val PEOPLE = "call.people"
    const val CHAT = "call.chat"
    const val PANEL = "call.panel"
    const val PANEL_CLOSE = "call.panel.close"
    fun panelTab(id: String) = "call.panel.tab.$id"
    fun screenTile(identity: String) = "call.tile.$identity.screen"
    fun pin(key: String) = "call.pin.$key"

    const val BAR = "call.bar"
    const val BAR_MUTE = "call.bar.mute"
    const val BAR_BACK = "call.bar.back"
    const val BAR_LEAVE = "call.bar.leave"

    const val GUESTS = "call.guests"
    const val GUEST_FIELD = "call.guests.field"
    const val GUEST_INVITE = "call.guests.invite"
    const val GUEST_OUTCOME = "call.guests.outcome"
    const val GUEST_EMAIL_AFTER = "call.guests.emailAfterCall"
    fun guest(id: String) = "call.guests.guest.$id"
    fun guestWithdraw(id: String) = "call.guests.withdraw.$id"

    const val CARD = "call.card"
    const val CARD_STATUS = "call.card.status"
    const val CARD_TRANSCRIBED_UNTIL = "call.card.transcribedUntil"
    const val CARD_MEMBERS_ONLY = "call.card.membersOnly"
    const val CARD_SUMMARY = "call.card.summary"
    const val CARD_SUMMARY_LOADING = "call.card.summaryLoading"
    const val CARD_SUMMARY_FAILED = "call.card.summaryFailed"
    const val CARD_SUMMARY_TOGGLE = "call.card.summaryToggle"
    const val CARD_SHARE = "call.card.share"
    const val CARD_TRANSCRIPT = "call.card.transcript"

    const val TRANSCRIPT = "callTranscript"
    const val TRANSCRIPT_LIST = "callTranscript.lines"
    const val TRANSCRIPT_LOADING = "callTranscript.loading"
    const val TRANSCRIPT_FAILED = "callTranscript.failed"
    const val TRANSCRIPT_MEMBERS_ONLY = "callTranscript.membersOnly"
    const val TRANSCRIPT_EMPTY = "callTranscript.empty"
    fun line(i: Int) = "callTranscript.line.$i"

    const val SETTINGS_ROW = "you.calls"
    const val SETTINGS = "settings.calls"
    const val SETTINGS_ENABLED = "settings.calls.enabled"
    const val SETTINGS_HEALTH = "settings.calls.health"
    const val SETTINGS_DOCS = "settings.calls.docs"
    const val SETTINGS_NO_RING = "settings.calls.phonesWillNotRing"
    const val SETTINGS_TRANSCRIPTION = "settings.calls.transcriptionDefault"
    const val SETTINGS_FAILED = "settings.calls.loadFailed"
    const val SETTINGS_SAVE_FAILED = "settings.calls.saveFailed"
}

/** What the conversation's nav bar knows to draw its Call control. */
data class CallEntryState(
    /** Capability available, the thread can hold a call, this device is not in its call. */
    val visible: Boolean,
    val group: Boolean,
    val live: LiveCall?,
    /** The other humans of the conversation (the people a call can ring). */
    val others: List<CallPerson>,
)

/** The state of [threadId]'s Call control (ui:call-entry), from the workspace's calls and the thread. */
fun callEntryState(
    available: Boolean,
    thread: CallableThread?,
    me: String,
    live: LiveCall?,
    inThisCall: Boolean,
): CallEntryState {
    if (thread == null) return CallEntryState(false, false, null, emptyList())
    val can = available && CallLogic.canCall(thread, me) && !inThisCall
    return CallEntryState(can, CallLogic.isGroup(thread, me), live, CallLogic.otherHumans(thread.people, me))
}

/**
 * The Call control in the conversation's nav bar: icon-only, 48 dp, labelled "Call {name}"
 * (1:1), "Start a call (rings nobody)" (group) or "Join the call" (a call runs there); in a
 * group with no call yet, "Ring…" beside it opens the ring picker.
 */
@Composable
fun CallNavActions(state: CallEntryState, onCall: () -> Unit, onCallAndRing: (List<String>) -> Unit) {
    if (!state.visible) return
    var picking by rememberSaveable { mutableStateOf(false) }
    val label = when {
        state.live != null -> stringResource(R.string.calls_ui_joinCall)
        state.group -> stringResource(R.string.calls_ui_callGroup)
        else -> stringResource(R.string.calls_ui_callPerson, state.others.firstOrNull()?.name.orEmpty())
    }
    IconButton(onClick = onCall, modifier = Modifier.testTag(CallTags.BUTTON)) {
        Icon(CallIcons.Call, contentDescription = label)
    }
    if (state.group && state.live == null) {
        IconButton(onClick = { picking = true }, modifier = Modifier.testTag(CallTags.RING_MENU)) {
            Icon(CallIcons.ExpandMore, contentDescription = stringResource(R.string.calls_ui_ringMenu))
        }
    }
    if (picking) {
        RingPickerSheet(
            candidates = state.others,
            actionLabel = stringResource(R.string.calls_ui_ringStartAndRing),
            onDismiss = { picking = false },
            onRing = { ids ->
                picking = false
                onCallAndRing(ids)
            },
        )
    }
}

/**
 * "Ring people in this conversation" as a sheet: human members only (the caller passes
 * them), "Find a person", "No one to ring"; [actionLabel] rings the picked people.
 */
@Composable
fun RingPickerSheet(candidates: List<CallPerson>, actionLabel: String, onDismiss: () -> Unit, onRing: (List<String>) -> Unit) {
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(CallTags.RING_PICKER)) {
        RingPickerContent(candidates, actionLabel, onRing)
    }
}

@Composable
fun RingPickerContent(candidates: List<CallPerson>, actionLabel: String, onRing: (List<String>) -> Unit) {
    var filter by rememberSaveable { mutableStateOf("") }
    var picked by remember { mutableStateOf(setOf<String>()) }
    val shown = candidates.filter { !it.agent && it.name.contains(filter.trim(), ignoreCase = true) }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(stringResource(R.string.calls_ui_ringPickerTitle), style = MaterialTheme.typography.titleMedium)
        if (candidates.isEmpty()) {
            Text(stringResource(R.string.calls_ui_ringPickerEmpty), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.testTag(CallTags.RING_EMPTY))
            return@Column
        }
        Field(filter, { filter = it }, stringResource(R.string.calls_ui_ringPickerFilter), FieldKind.Text, testTag = CallTags.RING_FILTER)
        LazyColumn(Modifier.heightIn(max = 360.dp)) {
            items(shown, key = { it.id }) { p ->
                val on = p.id in picked
                Row(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .toggleable(value = on, role = Role.Checkbox) { picked = if (it) picked + p.id else picked - p.id }
                        .testTag(CallTags.ringPerson(p.id)),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Checkbox(checked = on, onCheckedChange = null)
                    Avatar(p.name.ifBlank { "?" }, size = 32.dp, testTag = "${CallTags.ringPerson(p.id)}.avatar")
                    Text(p.name, modifier = Modifier.weight(1f))
                }
                HorizontalDivider()
            }
        }
        PrimaryButton(actionLabel, { onRing(picked.toList()) }, Modifier.fillMaxWidth(), enabled = picked.isNotEmpty(), testTag = CallTags.RING_SEND)
    }
}

/**
 * "Call in progress, Join" (ui:call-entry, group bar): quiet, no sound, nothing of the
 * call's content; shown in a group whose call runs without this device.
 */
@Composable
fun CallJoinBar(people: List<CallPerson>, onJoin: () -> Unit, modifier: Modifier = Modifier) {
    Surface(color = MaterialTheme.colorScheme.surfaceContainer, modifier = modifier.fillMaxWidth().testTag(CallTags.JOIN_BAR)) {
        Row(
            Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(CallIcons.Call, contentDescription = null, modifier = Modifier.size(18.dp), tint = MaterialTheme.colorScheme.primary)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(stringResource(R.string.calls_ui_inProgress), style = MaterialTheme.typography.labelLarge)
                if (people.isNotEmpty()) {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.testTag(CallTags.JOIN_BAR_PEOPLE)) {
                        for (p in people.take(3)) Avatar(p.name.ifBlank { "?" }, size = 20.dp, testTag = "${CallTags.JOIN_BAR}.avatar.${p.id}")
                        Text(
                            stringResource(R.string.calls_ui_inCallWith, people.joinToString(", ") { it.name }),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
            PrimaryButton(stringResource(R.string.calls_ui_join), onJoin, testTag = CallTags.JOIN)
        }
    }
}

/** The conversation screen's call parts: the nav bar control and the group Join bar. */
class ConversationCalls(
    val entry: CallEntryState,
    /** Non-null: the "Call in progress, Join" bar shows, with the people in the call. */
    val joinBar: List<CallPerson>?,
    val onCall: () -> Unit,
    val onCallAndRing: (List<String>) -> Unit,
    val onJoin: () -> Unit,
)

/** The Join bar's people: a group whose call runs without this device (null: no bar). */
fun joinBarPeople(entry: CallEntryState, people: List<CallPerson>): List<CallPerson>? {
    val live = entry.live ?: return null
    if (!entry.visible || !entry.group) return null
    val ids = live.participantIds.toSet()
    return people.filter { it.id in ids }
}
