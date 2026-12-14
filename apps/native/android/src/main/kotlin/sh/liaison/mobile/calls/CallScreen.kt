// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.IconToggleButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.delay
import sh.liaison.calls.CallParticipant
import sh.liaison.calls.LinkQuality
import sh.liaison.core.contract.ListCallGuestsDataItemState
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.Avatar
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SecondaryButton
import sh.liaison.mobile.ui.Field
import sh.liaison.mobile.ui.FieldKind

/** The wall clock the call surfaces read (tests and goldens pin it). */
val LocalCallNow = staticCompositionLocalOf<() -> Long> { System::currentTimeMillis }

/** The engine that draws camera video (null in previews and tests: the avatar shows). */
val LocalCallVideo = staticCompositionLocalOf<CallEnginePort?> { null }

/** The current time, ticking once a second while shown. */
@Composable
fun rememberTicker(): Long {
    val now = LocalCallNow.current
    var t by remember { mutableLongStateOf(now()) }
    LaunchedEffect(now) {
        while (true) {
            t = now()
            delay(1_000)
        }
    }
    return t
}

/** The status line (ui:call-screen): Connecting, Calling {name}, Reconnecting, else the duration. */
@Composable
fun callStatus(view: ActiveCallView, now: Long): String {
    val s = view.snapshot
    val session = view.session
    val others = s.participants.any { !it.isLocal }
    return when {
        s.reconnecting -> stringResource(R.string.calls_ui_reconnecting)
        s.phase == "connecting" -> stringResource(R.string.calls_ui_connecting)
        session?.calleeName != null && !session.group && !others -> stringResource(R.string.calls_ui_calling, session.calleeName)
        else -> {
            val secs = CallLogic.elapsedSeconds(session?.startedAt, now, session?.offsetMs ?: 0)
                ?: session?.firstOtherAtMs?.let { ((now - it) / 1000).coerceAtLeast(0) }
            secs?.let { CallLogic.duration(it) } ?: stringResource(R.string.calls_ui_inProgress)
        }
    }
}

/** The transcription consent state, always visible while in the call. */
@Composable
fun TranscriptionBadgeView(view: ActiveCallView, modifier: Modifier = Modifier, micGranted: Boolean = true) {
    val badge = CallLogic.badge(view.snapshot.transcription, view.snapshot.recorder, micGranted)
    val text = when (badge) {
        TranscriptionBadge.ON -> stringResource(R.string.calls_ui_transcribing)
        TranscriptionBadge.OTHER_DEVICE -> stringResource(R.string.calls_ui_transcribingOtherDevice)
        TranscriptionBadge.OFF -> stringResource(R.string.calls_ui_transcriptionOff)
    }
    Surface(
        shape = RoundedCornerShape(8.dp),
        color = if (badge == TranscriptionBadge.ON) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = modifier.testTag(CallTags.BADGE).semantics(mergeDescendants = true) {},
    ) {
        Row(Modifier.padding(horizontal = 8.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (badge == TranscriptionBadge.ON) Icon(CallIcons.Speaking, contentDescription = null, modifier = Modifier.size(14.dp))
            Text(text, style = MaterialTheme.typography.labelMedium)
        }
    }
}

/** What the call screen does: every action goes to the controller, the workspace or the system. */
class CallScreenActions(
    val onMinimize: () -> Unit = {},
    val onMute: (Boolean) -> Unit = {},
    val onSpeaker: (Boolean) -> Unit = {},
    val onCamera: (Boolean) -> Unit = {},
    /** Present this device's screen (true) or stop (false); null: no Share control. */
    val onShare: ((Boolean) -> Unit)? = null,
    val onRing: (List<String>) -> Unit = {},
    /** Switch transcription off for everyone; `done(false)`: the server refused or was unreachable. */
    val onStopTranscription: (done: (Boolean) -> Unit) -> Unit = { it(true) },
    val onLeave: () -> Unit = {},
    val onOpenSettings: () -> Unit = {},
    /** The guests sheet's content (null: guest invites are not offered). */
    val guests: (@Composable () -> Unit)? = null,
    /** The call's conversation (null: not offered, e.g. the call runs on another server). */
    val chat: (@Composable () -> Unit)? = null,
)

/** The stage's side panel: the people in the call or the conversation's chat. */
enum class CallPanel { PEOPLE, CHAT }

/** The stage's own dark surface, whatever the app's theme (the call view is a dark stage). */
private val StageBackground = Color(0xFF0E1014)

/**
 * The in-call screen (ui:call-screen), the immersive call view: a full-screen dark stage with
 * the participants in a grid sized to the screen (or a big stage and a filmstrip for a pin,
 * a screen share or the speaker), this device's self-view, the speaking highlight, the
 * "You are presenting" bar, and one bottom-centred control bar (mic, camera, share, more,
 * Leave). People and the conversation's chat open in a sheet on phones and in a side panel on
 * wide windows. The controls hide after a few seconds without a touch and come back on a tap;
 * the transcription state and the microphone warning never hide.
 */
@Composable
fun CallScreen(
    view: ActiveCallView,
    /** The people of the conversation not in the call (Ring… in a group). */
    ringable: List<CallPerson>,
    micGranted: Boolean,
    actions: CallScreenActions,
) {
    LiaisonTheme(darkTheme = true, dynamicColor = false) {
        CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onSurface) {
            CallStage(view, ringable, micGranted, actions)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CallStage(view: ActiveCallView, ringable: List<CallPerson>, micGranted: Boolean, actions: CallScreenActions) {
    val clock = LocalCallNow.current
    val now = rememberTicker()
    val s = view.snapshot
    val session = view.session
    val people = s.participants
    var ringing by rememberSaveable { mutableStateOf(false) }
    var guestsOpen by rememberSaveable { mutableStateOf(false) }
    var moreOpen by rememberSaveable { mutableStateOf(false) }
    var panel by rememberSaveable { mutableStateOf<CallPanel?>(null) }
    var stopping by remember { mutableStateOf(false) }
    var stopFailed by remember { mutableStateOf(false) }
    var preference by rememberSaveable { mutableStateOf(StagePreference.AUTO) }
    var pinned by rememberSaveable { mutableStateOf<String?>(null) }

    // Screen shares in the order they started; a new one clears the pin and takes the stage.
    val sharers = people.filter { it.sharing }.map { it.identity }
    var shareOrder by remember { mutableStateOf(sharers) }
    LaunchedEffect(sharers) {
        val next = CallStageLayout.nextShareOrder(shareOrder, sharers)
        pinned = CallStageLayout.nextPinOnShares(pinned, shareOrder, next)
        shareOrder = next
    }

    // The speaking highlight, debounced; the stage follows a speaker only after sustained speech.
    val latest by rememberUpdatedState(people)
    var speaking by remember { mutableStateOf(CallStageLayout.stepSpeaking(emptyMap(), people.associate { it.identity to it.speaking }, clock())) }
    var stageSpeaker by remember { mutableStateOf<String?>(null) }
    fun fold() {
        val t = clock()
        speaking = CallStageLayout.stepSpeaking(speaking, latest.associate { it.identity to it.speaking }, t)
        stageSpeaker = CallStageLayout.stepStageSpeaker(stageSpeaker, speaking, latest.filter { !it.isLocal && it.speaking }.map { it.identity }, t)
    }
    LaunchedEffect(people) { fold() }
    LaunchedEffect(Unit) {
        while (true) {
            delay(200)
            fold()
        }
    }
    val layout = CallStageLayout.choose(people, shareOrder, pinned, preference, stageSpeaker)

    // Controls: shown on joining, hidden after a few seconds without a touch, back on a tap.
    // TalkBack users keep them (an auto-hiding control cannot be reached by exploring).
    val context = LocalContext.current
    val explore = remember(context) {
        (context.getSystemService(android.content.Context.ACCESSIBILITY_SERVICE) as? android.view.accessibility.AccessibilityManager)?.isTouchExplorationEnabled == true
    }
    var controls by remember { mutableStateOf(true) }
    var touches by remember { mutableIntStateOf(0) }
    var revealTap by remember { mutableStateOf(false) }
    val sheetOpen = moreOpen || ringing || guestsOpen || panel != null
    LaunchedEffect(controls, touches, sheetOpen, explore) {
        if (controls && !sheetOpen && !explore) {
            delay(CallStageLayout.CONTROLS_HIDE_MS)
            controls = false
        }
    }
    val tilePin: (String) -> Unit = { key ->
        // The tap that brought the controls back does nothing else.
        if (revealTap) revealTap = false else pinned = if (pinned == key) null else key
    }

    BoxWithConstraints(
        Modifier
            .fillMaxSize()
            .background(StageBackground)
            .testTag(CallTags.SCREEN)
            .pointerInput(Unit) {
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                    revealTap = !controls
                    controls = true
                    touches++
                }
            },
    ) {
        val wide = maxWidth >= 720.dp
        Row(Modifier.fillMaxSize()) {
            Column(Modifier.weight(1f).fillMaxHeight().statusBarsPadding().navigationBarsPadding()) {
                AnimatedVisibility(controls, enter = fadeIn(), exit = fadeOut()) {
                    StageTopBar(view, now, actions, panel, onPanel = { p -> panel = if (panel == p) null else p })
                }
                if (s.screenSharing) PresentingBar { actions.onShare?.invoke(false) }
                if (!micGranted) {
                    Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp).testTag(CallTags.MIC_OFF)) {
                        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(stringResource(R.string.native_calls_micOff), style = MaterialTheme.typography.bodyMedium)
                            SecondaryButton(stringResource(R.string.native_you_openSystemSettings), actions.onOpenSettings, testTag = CallTags.MIC_SETTINGS)
                        }
                    }
                }
                Box(
                    Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .padding(8.dp)
                        .pointerInput(Unit) {
                            detectTapGestures { if (!revealTap) controls = false else revealTap = false }
                        },
                ) {
                    StageArea(
                        layout, people, speaking, pinned, tilePin,
                        onOverflow = { panel = CallPanel.PEOPLE },
                        onRing = if (view.session?.group == true) ({ ringing = true }) else null,
                        onInvite = if (actions.guests != null) ({ guestsOpen = true }) else null,
                    )
                    // The transcription consent state never hides with the controls.
                    TranscriptionBadgeView(view, Modifier.align(Alignment.TopStart).padding(6.dp), micGranted = micGranted)
                }
                AnimatedVisibility(controls, enter = fadeIn(), exit = fadeOut()) {
                    ControlBar(s.micEnabled, s.cameraEnabled, s.screenSharing, actions, onMore = { moreOpen = true })
                }
            }
            if (wide && panel != null) {
                Surface(color = MaterialTheme.colorScheme.surfaceContainer, modifier = Modifier.width(360.dp).fillMaxHeight().statusBarsPadding().navigationBarsPadding().testTag(CallTags.PANEL)) {
                    PanelContent(panel!!, people, actions, onPanel = { panel = it }, onClose = { panel = null })
                }
            }
        }
        if (!wide && panel != null) {
            LiaisonBottomSheet(onDismissRequest = { panel = null }, modifier = Modifier.testTag(CallTags.PANEL)) {
                Box(Modifier.fillMaxWidth().heightIn(max = this@BoxWithConstraints.maxHeight * 0.85f)) {
                    PanelContent(panel!!, people, actions, onPanel = { panel = it }, onClose = { panel = null })
                }
            }
        }
    }

    if (moreOpen) {
        LiaisonBottomSheet(onDismissRequest = { moreOpen = false }, modifier = Modifier.testTag(CallTags.MORE_SHEET)) {
            MoreContent(
                view = view,
                micGranted = micGranted,
                preference = preference,
                onPreference = { preference = it },
                stopping = stopping,
                stopFailed = stopFailed,
                onStop = {
                    stopping = true
                    stopFailed = false
                    actions.onStopTranscription { ok ->
                        // Refused or offline: the switch is usable again, and says why.
                        if (!ok) {
                            stopping = false
                            stopFailed = true
                        }
                    }
                },
                actions = actions,
                onRing = {
                    moreOpen = false
                    ringing = true
                },
                onInvite = {
                    moreOpen = false
                    guestsOpen = true
                },
            )
        }
    }
    if (ringing) {
        RingPickerSheet(ringable, stringResource(R.string.calls_ui_ringSend), onDismiss = { ringing = false }) { ids ->
            ringing = false
            actions.onRing(ids)
        }
    }
    if (guestsOpen && actions.guests != null) {
        LiaisonBottomSheet(onDismissRequest = { guestsOpen = false }, modifier = Modifier.testTag(CallTags.GUESTS)) { actions.guests.invoke() }
    }
}

/** Minimise, the conversation's name and the status line, People and Chat. */
@Composable
private fun StageTopBar(view: ActiveCallView, now: Long, actions: CallScreenActions, panel: CallPanel?, onPanel: (CallPanel) -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 4.dp).testTag(CallTags.TOP_BAR),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = actions.onMinimize, modifier = Modifier.testTag(CallTags.MINIMIZE)) {
            Icon(CallIcons.ExpandMore, contentDescription = stringResource(R.string.native_calls_minimise))
        }
        Column(Modifier.weight(1f).padding(horizontal = 4.dp)) {
            Text(view.session?.threadTitle?.ifBlank { null } ?: stringResource(R.string.calls_ui_panelLabel), style = MaterialTheme.typography.titleMedium)
            Text(callStatus(view, now), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.testTag(CallTags.STATUS))
        }
        PanelToggle(CallIcons.People, stringResource(R.string.native_calls_people), panel == CallPanel.PEOPLE, CallTags.PEOPLE) { onPanel(CallPanel.PEOPLE) }
        if (actions.chat != null) {
            PanelToggle(CallIcons.Chat, stringResource(R.string.native_calls_chat), panel == CallPanel.CHAT, CallTags.CHAT) { onPanel(CallPanel.CHAT) }
        }
    }
}

@Composable
private fun PanelToggle(icon: ImageVector, label: String, selected: Boolean, tag: String, onClick: () -> Unit) {
    IconToggleButton(checked = selected, onCheckedChange = { onClick() }, modifier = Modifier.testTag(tag)) {
        Icon(icon, contentDescription = label)
    }
}

/** "You are presenting" with Stop, above the stage while this device shares its screen. */
@Composable
private fun PresentingBar(onStop: () -> Unit) {
    Surface(color = MaterialTheme.colorScheme.primaryContainer, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp).testTag(CallTags.PRESENTING)) {
        FlowRow(
            Modifier.padding(start = 12.dp, end = 4.dp, top = 2.dp, bottom = 2.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(CallIcons.ScreenShare, contentDescription = null, modifier = Modifier.size(20.dp))
            Text(stringResource(R.string.native_calls_youArePresenting), style = MaterialTheme.typography.labelLarge, modifier = Modifier.weight(1f))
            TextButton(onClick = onStop, modifier = Modifier.heightIn(min = 48.dp).testTag(CallTags.STOP_PRESENTING)) {
                Text(stringResource(R.string.native_calls_stopPresenting))
            }
        }
    }
}

/**
 * The grid, or the big stage and its filmstrip, and the self-view (e798 design review): the
 * grid FILLS the box (cells cropped to fill, 4:3..16:9), the stage tile is never letterboxed,
 * the self-view sits inside the other person's tile at 1:1 and is an ordinary tile from three
 * people on, the filmstrip shows whole tiles only and a "+N" that opens People, and a call with
 * nobody else yet shows the waiting card.
 */
@Composable
private fun StageArea(
    layout: StageLayout,
    people: List<CallParticipant>,
    speaking: Map<String, CallStageLayout.SpeakerTrack>,
    pinned: String?,
    onPin: (String) -> Unit,
    onOverflow: () -> Unit,
    onRing: (() -> Unit)?,
    onInvite: (() -> Unit)?,
) {
    val byId = people.associateBy { it.identity }
    fun shown(id: String) = speaking[id]?.shown == true
    val gap = 8f
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val stage = layout.stage
        val w = maxWidth.value
        val h = maxHeight.value
        when {
            layout.alone -> AloneCard(layout, byId, w, h, onRing, onInvite)
            stage == null -> {
                val cells = layout.grid.size + if (layout.gridOverflow > 0) 1 else 0
                val dims = CallStageLayout.gridDims(cells, w, h, gap)
                val pinnable = layout.grid.size >= 2
                val slots: List<StageItem?> = layout.grid + if (layout.gridOverflow > 0) listOf(null) else emptyList()
                Column(
                    Modifier.fillMaxSize().testTag(CallTags.STAGE_GRID),
                    verticalArrangement = Arrangement.spacedBy(gap.dp, Alignment.CenterVertically),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    for (row in slots.chunked(dims.cols.coerceAtLeast(1))) {
                        Row(horizontalArrangement = Arrangement.spacedBy(gap.dp)) {
                            for (item in row) {
                                val size = Modifier.size(dims.tileW.dp, dims.tileH.dp)
                                if (item == null) {
                                    OverflowTile(layout.gridOverflow, onOverflow, size)
                                    continue
                                }
                                val p = byId[item.identity] ?: continue
                                key(item.key) {
                                    Box(size) {
                                        StageTile(item, p, shown(p.identity), TileSize.GRID, pinned == item.key, if (pinnable) onPin else null, Modifier.fillMaxSize())
                                        // 1:1: this device floats INSIDE the other person's tile.
                                        val self = layout.selfView?.let { s -> byId[s.identity]?.let { s to it } }
                                        if (self != null && layout.grid.size == 1) {
                                            val pip = CallStageLayout.selfViewFrame(StageRect(0f, 0f, dims.tileW, dims.tileH))
                                            Box(Modifier.offset(pip.x.dp, pip.y.dp).size(pip.w.dp, pip.h.dp).testTag(CallTags.SELF_VIEW)) {
                                                key(self.first.key) { StageTile(self.first, self.second, shown(self.second.identity), TileSize.SELF, false, null, Modifier.fillMaxSize()) }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            else -> {
                val landscape = w > h
                val filmW = 144f
                val filmH = if (landscape) 112f else 88f
                val strip: @Composable (Modifier, Int) -> Unit = { m, capacity ->
                    if (layout.filmstrip.isNotEmpty()) {
                        val (shownItems, overflow) = CallStageLayout.filmItems(layout.filmstrip, capacity)
                        val tile = Modifier.size(if (landscape) filmW.dp else (filmH * 4f / 3f).dp, filmH.dp)
                        val content: @Composable () -> Unit = {
                            for (item in shownItems) {
                                val p = byId[item.identity] ?: continue
                                key(item.key) { StageTile(item, p, shown(p.identity), TileSize.FILM, pinned == item.key, onPin, tile) }
                            }
                            if (overflow > 0) OverflowTile(overflow, onOverflow, tile)
                        }
                        if (landscape) {
                            Column(m.testTag(CallTags.FILMSTRIP), verticalArrangement = Arrangement.spacedBy(gap.dp)) { content() }
                        } else {
                            Row(m.testTag(CallTags.FILMSTRIP), horizontalArrangement = Arrangement.spacedBy(gap.dp)) { content() }
                        }
                    }
                }
                val main: @Composable (Modifier) -> Unit = { m ->
                    BoxWithConstraints(m.testTag(CallTags.STAGE_MAIN), contentAlignment = Alignment.Center) {
                        val p = byId[stage.identity]
                        // A shared screen is fitted whole (its frame fills the box); a person is
                        // cropped to fill a 4:3..16:9 tile, never letterboxed (e798 B3).
                        val frame = if (stage.screen) Modifier.fillMaxSize()
                        else CallStageLayout.stageFrame(maxWidth.value, maxHeight.value).let { Modifier.size(it.w.dp, it.h.dp) }
                        if (p != null) key(stage.key) { StageTile(stage, p, shown(p.identity), TileSize.STAGE, pinned == stage.key, onPin, frame) }
                    }
                }
                val hasStrip = layout.filmstrip.isNotEmpty()
                if (landscape) {
                    Row(horizontalArrangement = Arrangement.spacedBy(gap.dp)) {
                        main(Modifier.weight(1f).fillMaxHeight())
                        if (hasStrip) strip(Modifier.width(filmW.dp).fillMaxHeight(), CallStageLayout.filmCapacity(h, filmH, gap))
                    }
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(gap.dp)) {
                        main(Modifier.weight(1f).fillMaxWidth())
                        if (hasStrip) strip(Modifier.fillMaxWidth().height(filmH.dp), CallStageLayout.filmCapacity(w, filmH * 4f / 3f, gap))
                    }
                }
            }
        }
    }
}

/**
 * Nobody else yet: a calm card in the middle ("You're the only one here", Ring… in a group,
 * Invite a guest) above this device's own tile at grid size.
 */
@Composable
private fun AloneCard(layout: StageLayout, byId: Map<String, CallParticipant>, w: Float, h: Float, onRing: (() -> Unit)?, onInvite: (() -> Unit)?) {
    val me = layout.grid.firstOrNull()?.let { item -> byId[item.identity]?.let { item to it } }
    val (tileW, tileH) = CallStageLayout.clamp(w * 0.6f, h * 0.4f, CallStageLayout.aspectRange(w, h))
    Column(
        Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Surface(shape = RoundedCornerShape(18.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.widthIn(max = 420.dp).testTag(CallTags.ALONE)) {
            Column(Modifier.padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.native_calls_alone), style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
                Text(stringResource(R.string.calls_guest_waiting), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (onRing != null) {
                        TextButton(onClick = onRing, modifier = Modifier.heightIn(min = 48.dp).testTag(CallTags.ALONE_RING)) {
                            Icon(CallIcons.Call, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(stringResource(R.string.calls_ui_ringMenu))
                        }
                    }
                    if (onInvite != null) {
                        TextButton(onClick = onInvite, modifier = Modifier.heightIn(min = 48.dp).testTag(CallTags.ALONE_INVITE)) {
                            Icon(CallIcons.PersonAdd, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(stringResource(R.string.calls_guest_invite))
                        }
                    }
                }
            }
        }
        if (me != null) {
            key(me.first.key) { StageTile(me.first, me.second, false, TileSize.GRID, false, null, Modifier.size(tileW.dp, tileH.dp)) }
        }
    }
}

/** "+N": the people past the grid's or the filmstrip's room; a tap opens People. */
@Composable
private fun OverflowTile(count: Int, onClick: () -> Unit, modifier: Modifier) {
    val label = stringResource(R.string.native_calls_morePeople, count.toString())
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHighest,
        modifier = modifier.testTag(CallTags.OVERFLOW).semantics { contentDescription = label }.clickable(onClick = onClick),
    ) {
        Box(contentAlignment = Alignment.Center) {
            Text(stringResource(R.string.native_calls_moreCount, count.toString()), style = MaterialTheme.typography.titleMedium)
        }
    }
}


private enum class TileSize { GRID, STAGE, FILM, SELF }

/**
 * One item of the stage: a person (camera video when on, else the avatar) or a shared screen.
 * The speaking person's tile has an outline; the name chip says who, muted, a weak link and
 * a guest. A tap pins the item to the stage (or unpins it).
 */
@Composable
private fun StageTile(
    item: StageItem,
    p: CallParticipant,
    speaking: Boolean,
    size: TileSize,
    pinned: Boolean,
    onPin: ((String) -> Unit)?,
    modifier: Modifier = Modifier,
) {
    val mark = stringResource(R.string.calls_ui_guestTileName, "%s")
    val typed = if (p.guest) CallLogic.guestName(p.name) { it } else p.name.ifBlank { "?" }
    val name = when {
        p.isLocal -> stringResource(R.string.calls_ui_you)
        p.guest -> mark.replace("%s", typed)
        else -> typed
    }
    val label = if (item.screen) stringResource(R.string.calls_ui_screenOf, name) else name
    val video = LocalCallVideo.current
    val outline = speaking && !item.screen
    Surface(
        shape = RoundedCornerShape(if (size == TileSize.SELF || size == TileSize.FILM) 10.dp else 14.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        border = when {
            outline -> BorderStroke(3.dp, MaterialTheme.colorScheme.primary)
            pinned -> BorderStroke(2.dp, MaterialTheme.colorScheme.outline)
            // The self-view floats on the other person's picture: an edge sets it apart.
            size == TileSize.SELF -> BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
            else -> null
        },
        modifier = modifier.testTag(if (item.screen) CallTags.screenTile(p.identity) else CallTags.tile(p.identity)),
    ) {
        Box(Modifier.fillMaxSize()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                when {
                    item.screen && p.isLocal -> Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(12.dp)) {
                        // Never this device's own screen (a mirror of a mirror): a calm card.
                        Icon(CallIcons.ScreenShare, contentDescription = null, modifier = Modifier.size(32.dp))
                        Text(stringResource(R.string.native_calls_youArePresenting), style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center)
                    }
                    item.screen -> {
                        val track = p.screenTrack
                        if (track != null && video != null) {
                            key(p.identity, track) {
                                AndroidView(
                                    factory = { ctx -> video.createScreenView(ctx, p.identity) ?: android.view.View(ctx) },
                                    onRelease = { v -> video.releaseVideoView(v) },
                                    modifier = Modifier.fillMaxSize(),
                                )
                            }
                        } else {
                            Icon(CallIcons.ScreenShare, contentDescription = null, modifier = Modifier.size(40.dp))
                        }
                    }
                    else -> {
                        val track = p.videoTrack
                        if (p.cameraEnabled && track != null && video != null) {
                            // A new view per (person, camera track): a late, unmuted or replaced
                            // track gets one; the old one is released.
                            key(p.identity, track) {
                                AndroidView(
                                    factory = { ctx -> video.createVideoView(ctx, p.identity) ?: android.view.View(ctx) },
                                    onRelease = { v -> video.releaseVideoView(v) },
                                    modifier = Modifier.fillMaxSize(),
                                )
                            }
                        } else {
                            val avatar = when (size) {
                                TileSize.STAGE -> 96.dp
                                TileSize.GRID -> 64.dp
                                else -> 40.dp
                            }
                            Avatar(if (p.isLocal) p.name.ifBlank { name } else typed, size = avatar, seed = p.identity, testTag = "${CallTags.tile(p.identity)}.avatar")
                        }
                    }
                }
            }
            // The tap target sits over the tile without merging it (the avatar keeps its tag).
            if (onPin != null) {
                val pinLabel = stringResource(if (pinned) R.string.native_calls_unpin else R.string.native_calls_pin)
                Box(
                    Modifier
                        .matchParentSize()
                        .testTag(CallTags.pin(item.key))
                        .semantics { contentDescription = label }
                        .clickable(onClickLabel = pinLabel) { onPin(item.key) },
                )
            }
            // This device's own screen already says "You are presenting".
            if (!(item.screen && p.isLocal)) NameChip(label, p, item.screen, speaking, size, Modifier.align(Alignment.BottomStart).padding(6.dp))
            if (pinned) {
                Icon(CallIcons.Pin, contentDescription = stringResource(R.string.native_calls_pin), modifier = Modifier.align(Alignment.TopEnd).padding(8.dp).size(18.dp))
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun NameChip(label: String, p: CallParticipant, screen: Boolean, speaking: Boolean, size: TileSize, modifier: Modifier) {
    Surface(shape = RoundedCornerShape(8.dp), color = Color.Black.copy(alpha = 0.55f), contentColor = Color.White, modifier = modifier) {
        FlowRow(
            Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            if (!screen && speaking) Icon(CallIcons.Speaking, contentDescription = stringResource(R.string.native_calls_speaking), modifier = Modifier.size(14.dp))
            if (!screen && !p.micEnabled) Icon(CallIcons.MicOff, contentDescription = stringResource(R.string.native_calls_muted), modifier = Modifier.size(14.dp))
            Text(label, style = if (size == TileSize.FILM || size == TileSize.SELF) MaterialTheme.typography.labelSmall else MaterialTheme.typography.labelMedium)
            if (!screen && p.guest && size != TileSize.FILM && size != TileSize.SELF) {
                Text(stringResource(R.string.calls_ui_guestBadge), style = MaterialTheme.typography.labelSmall, color = Color.White.copy(alpha = 0.8f))
            }
            if (!screen && (p.quality == LinkQuality.POOR || p.quality == LinkQuality.LOST)) {
                Icon(CallIcons.Signal, contentDescription = qualityLabel(p.quality), modifier = Modifier.size(14.dp))
            }
        }
    }
}

/** Mic, camera, share, more, and the red Leave, centred at the bottom (the web's order). */
@Composable
private fun ControlBar(mic: Boolean, camera: Boolean, presenting: Boolean, actions: CallScreenActions, onMore: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 12.dp).testTag(CallTags.CONTROLS),
        horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RoundControl(if (mic) CallIcons.Mic else CallIcons.MicOff, stringResource(if (mic) R.string.calls_ui_mute else R.string.calls_ui_unmute), !mic, CallTags.MUTE) { actions.onMute(mic) }
        RoundControl(if (camera) CallIcons.Camera else CallIcons.CameraOff, stringResource(if (camera) R.string.calls_ui_cameraOff else R.string.calls_ui_cameraOn), !camera, CallTags.CAMERA) { actions.onCamera(!camera) }
        val share = actions.onShare
        if (share != null) {
            RoundControl(
                if (presenting) CallIcons.StopScreenShare else CallIcons.ScreenShare,
                stringResource(if (presenting) R.string.native_calls_stopPresenting else R.string.calls_ui_shareScreen),
                presenting,
                CallTags.SHARE,
            ) { share(!presenting) }
        }
        RoundControl(CallIcons.MoreVert, stringResource(R.string.calls_ui_moreCallOptions), false, CallTags.MORE, onClick = onMore)
        val leave = stringResource(R.string.calls_ui_leave)
        FilledIconButton(
            onClick = actions.onLeave,
            modifier = Modifier.size(width = 72.dp, height = 56.dp).testTag(CallTags.LEAVE),
            shape = RoundedCornerShape(28.dp),
            // The system red of Leave call is the only red of the screen.
            colors = IconButtonDefaults.filledIconButtonColors(containerColor = MaterialTheme.colorScheme.error, contentColor = MaterialTheme.colorScheme.onError),
        ) { Icon(CallIcons.CallEnd, contentDescription = leave) }
    }
}

@Composable
private fun RoundControl(icon: ImageVector, label: String, toggled: Boolean, tag: String, onClick: () -> Unit) {
    FilledTonalIconButton(
        onClick = onClick,
        modifier = Modifier.size(56.dp).testTag(tag),
        colors = if (toggled) {
            IconButtonDefaults.filledTonalIconButtonColors(containerColor = MaterialTheme.colorScheme.inverseSurface, contentColor = MaterialTheme.colorScheme.inverseOnSurface)
        } else {
            IconButtonDefaults.filledTonalIconButtonColors(containerColor = MaterialTheme.colorScheme.surfaceContainerHighest)
        },
    ) { Icon(icon, contentDescription = label) }
}

/** More: layout, speaker, transcription, Ring…, invite a guest, the system settings. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MoreContent(
    view: ActiveCallView,
    micGranted: Boolean,
    preference: StagePreference,
    onPreference: (StagePreference) -> Unit,
    stopping: Boolean,
    stopFailed: Boolean,
    onStop: () -> Unit,
    actions: CallScreenActions,
    onRing: () -> Unit,
    onInvite: () -> Unit,
) {
    val s = view.snapshot
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(stringResource(R.string.native_calls_layout), style = MaterialTheme.typography.titleSmall)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            for ((pref, res) in listOf(StagePreference.AUTO to R.string.native_calls_layoutAuto, StagePreference.TILED to R.string.native_calls_layoutTiled, StagePreference.SPOTLIGHT to R.string.native_calls_layoutSpotlight)) {
                FilterChip(
                    selected = preference == pref,
                    onClick = { onPreference(pref) },
                    label = { Text(stringResource(res)) },
                    modifier = Modifier.heightIn(min = 48.dp).testTag(CallTags.layout(pref.name.lowercase())),
                )
            }
        }
        SheetRow(CallIcons.Speaker, stringResource(if (s.speakerOn) R.string.native_calls_speakerOff else R.string.native_calls_speakerOn), CallTags.SPEAKER) { actions.onSpeaker(!s.speakerOn) }
        TranscriptionBadgeView(view, micGranted = micGranted)
        if (s.transcription) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Column(Modifier.weight(1f)) {
                    Text(stringResource(R.string.calls_ui_transcriptionSwitch), style = MaterialTheme.typography.bodyLarge)
                    Text(stringResource(R.string.calls_ui_transcriptionSwitchHelp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                val label = stringResource(R.string.calls_ui_transcriptionSwitch)
                Switch(
                    checked = true,
                    enabled = !stopping,
                    onCheckedChange = { on -> if (!on) onStop() },
                    modifier = Modifier.testTag(CallTags.TRANSCRIPTION_SWITCH).semantics { contentDescription = label },
                )
            }
        }
        if (stopFailed) {
            Text(
                stringResource(R.string.native_calls_transcriptionOffFailed),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.testTag(CallTags.TRANSCRIPTION_FAILED).semantics { liveRegion = LiveRegionMode.Polite },
            )
        }
        if (view.session?.group == true) SheetRow(CallIcons.Call, stringResource(R.string.calls_ui_ringMenu), CallTags.RING, onRing)
        if (actions.guests != null) SheetRow(CallIcons.PersonAdd, stringResource(R.string.calls_guest_invite), CallTags.INVITE, onInvite)
        SheetRow(null, stringResource(R.string.native_you_openSystemSettings), CallTags.MORE_SETTINGS, actions.onOpenSettings)
    }
}

@Composable
private fun SheetRow(icon: ImageVector?, label: String, tag: String, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(RoundedCornerShape(8.dp)).clickable(onClick = onClick).testTag(tag).padding(horizontal = 4.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        if (icon != null) Icon(icon, contentDescription = null) else Spacer(Modifier.size(24.dp))
        Text(label, style = MaterialTheme.typography.bodyLarge)
    }
}

/** People in the call, or the conversation's chat, with tabs when both are offered. */
@Composable
private fun PanelContent(panel: CallPanel, people: List<CallParticipant>, actions: CallScreenActions, onPanel: (CallPanel) -> Unit, onClose: () -> Unit) {
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                PanelTab(stringResource(R.string.native_calls_people), panel == CallPanel.PEOPLE, "people") { onPanel(CallPanel.PEOPLE) }
                if (actions.chat != null) PanelTab(stringResource(R.string.native_calls_chat), panel == CallPanel.CHAT, "chat") { onPanel(CallPanel.CHAT) }
            }
            IconButton(onClick = onClose, modifier = Modifier.testTag(CallTags.PANEL_CLOSE)) {
                Icon(CallIcons.Close, contentDescription = stringResource(R.string.kernel_close))
            }
        }
        when (panel) {
            CallPanel.PEOPLE -> LazyColumn(Modifier.fillMaxWidth()) {
                items(people, key = { it.identity }) { p -> PersonRow(p) }
            }
            CallPanel.CHAT -> Box(Modifier.fillMaxSize()) { actions.chat?.invoke() }
        }
    }
}

@Composable
private fun PanelTab(label: String, selected: Boolean, id: String, onClick: () -> Unit) {
    FilterChip(selected = selected, onClick = onClick, label = { Text(label) }, modifier = Modifier.heightIn(min = 48.dp).testTag(CallTags.panelTab(id)))
}

@Composable
private fun PersonRow(p: CallParticipant) {
    val mark = stringResource(R.string.calls_ui_guestTileName, "%s")
    val typed = if (p.guest) CallLogic.guestName(p.name) { it } else p.name.ifBlank { "?" }
    val name = when {
        p.isLocal -> stringResource(R.string.calls_ui_you)
        p.guest -> mark.replace("%s", typed)
        else -> typed
    }
    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Avatar(if (p.isLocal) p.name.ifBlank { name } else typed, size = 36.dp, seed = p.identity, testTag = "call.person.${p.identity}")
        Text(name, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
        if (p.sharing) Icon(CallIcons.ScreenShare, contentDescription = stringResource(R.string.calls_ui_screenOf, name), modifier = Modifier.size(18.dp))
        if (!p.micEnabled) Icon(CallIcons.MicOff, contentDescription = stringResource(R.string.native_calls_muted), modifier = Modifier.size(18.dp))
    }
}

@Composable
private fun qualityLabel(q: LinkQuality): String = stringResource(
    when (q) {
        LinkQuality.EXCELLENT -> R.string.calls_ui_qualityExcellent
        LinkQuality.GOOD -> R.string.calls_ui_qualityGood
        LinkQuality.POOR -> R.string.calls_ui_qualityPoor
        LinkQuality.LOST -> R.string.calls_ui_qualityLost
        LinkQuality.UNKNOWN -> R.string.calls_ui_qualityUnknown
    },
)

/**
 * The app-wide call bar away from the call's screen: "Call in {thread}", the duration or
 * Reconnecting, the Transcribing badge, Mute, Back to call, Leave call.
 */
@Composable
fun CallBar(view: ActiveCallView, onMute: (Boolean) -> Unit, onBack: () -> Unit, onLeave: () -> Unit, modifier: Modifier = Modifier) {
    val now = rememberTicker()
    val s = view.snapshot
    Surface(color = MaterialTheme.colorScheme.secondaryContainer, modifier = modifier.fillMaxWidth().testTag(CallTags.BAR)) {
        FlowRow(
            Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f).heightIn(min = 48.dp), verticalArrangement = Arrangement.Center) {
                Text(stringResource(R.string.calls_ui_miniBarLabel, view.session?.threadTitle.orEmpty()), style = MaterialTheme.typography.labelLarge)
                Text(callStatus(view, now), style = MaterialTheme.typography.labelMedium)
            }
            TranscriptionBadgeView(view)
            IconButton(onClick = { onMute(s.micEnabled) }, modifier = Modifier.testTag(CallTags.BAR_MUTE)) {
                Icon(if (s.micEnabled) CallIcons.Mic else CallIcons.MicOff, contentDescription = stringResource(if (s.micEnabled) R.string.calls_ui_mute else R.string.calls_ui_unmute))
            }
            TextButton(onClick = onBack, modifier = Modifier.heightIn(min = 48.dp).testTag(CallTags.BAR_BACK)) { Text(stringResource(R.string.calls_ui_backToCall)) }
            IconButton(
                onClick = onLeave,
                modifier = Modifier.testTag(CallTags.BAR_LEAVE),
                colors = IconButtonDefaults.iconButtonColors(contentColor = MaterialTheme.colorScheme.error),
            ) { Icon(CallIcons.CallEnd, contentDescription = stringResource(R.string.calls_ui_leave)) }
        }
    }
}

/**
 * The in-app ring while the app is in front (beside the system's): "{name} is calling",
 * "In {thread}" for a group, the busy line, Decline and Answer. Nothing else of the thread.
 */
@Composable
fun IncomingCallCard(ring: IncomingRing, groupTitle: String?, onAnswer: () -> Unit, onDecline: () -> Unit, modifier: Modifier = Modifier) {
    Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surfaceContainerHighest, shadowElevation = 6.dp, modifier = modifier.fillMaxWidth().testTag(CallTags.INCOMING)) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(R.string.calls_ui_incomingFrom, ring.callerName), style = MaterialTheme.typography.titleMedium)
            if (groupTitle != null) Text(stringResource(R.string.calls_ui_incomingIn, groupTitle), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (ring.inAnotherCall) {
                Text(stringResource(R.string.calls_ui_inAnotherCall), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.testTag(CallTags.INCOMING_BUSY))
            }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                androidx.compose.material3.Button(
                    onClick = onDecline,
                    colors = androidx.compose.material3.ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error, contentColor = MaterialTheme.colorScheme.onError),
                    modifier = Modifier.heightIn(min = 48.dp).testTag(CallTags.INCOMING_DECLINE),
                ) { Text(stringResource(R.string.calls_ui_decline)) }
                PrimaryButton(stringResource(R.string.calls_ui_answer), onAnswer, testTag = CallTags.INCOMING_ANSWER)
            }
        }
    }
}

/** The guests sheet (ui:call-guests): Invite by name or email, the guest list, Withdraw. */
@Composable
fun GuestsContent(state: GuestsState, onInvite: (String, Boolean) -> Unit, onWithdraw: (String) -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    var emailAfterCall by rememberSaveable { mutableStateOf(false) }
    val send = { onInvite(query, emailAfterCall); emailAfterCall = false }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(stringResource(R.string.calls_guest_invite), style = MaterialTheme.typography.titleMedium)
        Field(query, { query = it }, stringResource(R.string.calls_guest_invitePlaceholder), FieldKind.Text, testTag = CallTags.GUEST_FIELD, enabled = !state.sending, onImeAction = { send() })
        // The whole row is the checkbox: one target, named by its text for TalkBack.
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp)
                .toggleable(value = emailAfterCall, enabled = !state.sending, role = Role.Checkbox, onValueChange = { emailAfterCall = it })
                .testTag(CallTags.GUEST_EMAIL_AFTER),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Checkbox(emailAfterCall, onCheckedChange = null, enabled = !state.sending)
            Text(stringResource(R.string.calls_guest_emailAfterCall), style = MaterialTheme.typography.bodyMedium)
        }
        PrimaryButton(stringResource(R.string.calls_guest_inviteSend), { send() }, Modifier.fillMaxWidth(), enabled = query.isNotBlank() && !state.sending, testTag = CallTags.GUEST_INVITE)
        state.outcome?.let { o ->
            val text = when (o) {
                is InviteOutcome.Sent -> stringResource(R.string.calls_guest_inviteSent, o.email)
                is InviteOutcome.Already -> stringResource(R.string.calls_guest_inviteAlready, o.email)
                is InviteOutcome.Refused -> o.message ?: stringResource(R.string.native_calls_noConnection)
            }
            Text(text, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.testTag(CallTags.GUEST_OUTCOME))
        }
        if (state.guests.isNotEmpty()) {
            Text(stringResource(R.string.calls_guest_guestsTitle), style = MaterialTheme.typography.titleSmall)
            LazyColumn(Modifier.heightIn(max = 320.dp)) {
                items(state.guests.size) { i ->
                    val g = state.guests[i]
                    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag(CallTags.guest(g.id)), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Column(Modifier.weight(1f)) {
                            Text(g.name.ifBlank { g.email }, style = MaterialTheme.typography.bodyLarge)
                            Text(guestStateLabel(g.state), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        if (g.state != ListCallGuestsDataItemState.WITHDRAWN) {
                            TextButton(
                                onClick = { onWithdraw(g.id) },
                                enabled = g.id !in state.withdrawing,
                                modifier = Modifier.heightIn(min = 48.dp).testTag(CallTags.guestWithdraw(g.id)),
                            ) { Text(stringResource(R.string.calls_guest_withdraw)) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun guestStateLabel(s: ListCallGuestsDataItemState): String = stringResource(
    when (s) {
        ListCallGuestsDataItemState.ADMITTED -> R.string.calls_guest_state_admitted
        ListCallGuestsDataItemState.IN_CALL -> R.string.calls_guest_state_in_call
        ListCallGuestsDataItemState.LEFT -> R.string.calls_guest_state_left
        ListCallGuestsDataItemState.WITHDRAWN -> R.string.calls_guest_state_withdrawn
        else -> R.string.calls_guest_state_invited
    },
)

