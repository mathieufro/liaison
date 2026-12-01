// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.threads.ChatMessage
import sh.liaison.mobile.threads.ThreadHeader

/** Where the call surfaces lead in the shell (the call screen, a transcript, the web). */
class CallNavigation(
    val onOpenCall: () -> Unit = {},
    val onTranscript: (callId: String) -> Unit = {},
    /** A path of the workspace on the web (a follow-up's project or mailbox pick). */
    val onWebPath: (path: String) -> Unit = {},
)

val LocalCallNavigation = staticCompositionLocalOf { CallNavigation() }

/**
 * Runs an action that needs the microphone (Call, Join, Answer): the permissions are asked
 * then, never at launch (RECORD_AUDIO, and POST_NOTIFICATIONS for the ongoing-call
 * notification on 13+). The action runs whatever the answer: without the microphone the
 * call still hears the others, and the call screen says the microphone is off.
 */
interface CallPermissionGate {
    fun withMicrophone(action: () -> Unit)

    /** The camera permission at the first camera tap; [action] runs only when granted. */
    fun withCamera(action: () -> Unit)
}

/** Runs every action at once (previews, tests). */
object OpenGate : CallPermissionGate {
    override fun withMicrophone(action: () -> Unit) = action()

    override fun withCamera(action: () -> Unit) = action()
}

val LocalCallPermission = staticCompositionLocalOf<CallPermissionGate> { OpenGate }

/** The conversation's people (for Ring… in the call screen), empty when it cannot be read. */
suspend fun peopleOf(api: sh.liaison.core.api.LiaisonApi, threadId: String): List<CallPerson> = try {
    (api.getThread(threadId) as? sh.liaison.core.contract.GetThreadDataMember)?.participants.orEmpty().map { p ->
        when (p) {
            is sh.liaison.core.contract.GetThreadDataMemberParticipantsItemUser -> CallPerson(p.id, p.name.orEmpty(), p.avatarUrl)
            is sh.liaison.core.contract.GetThreadDataMemberParticipantsItemAgent -> CallPerson(p.id, p.name.orEmpty(), agent = true)
            else -> CallPerson("", "", agent = true)
        }
    }.filter { it.id.isNotEmpty() }
} catch (e: kotlin.coroutines.cancellation.CancellationException) {
    throw e
} catch (_: sh.liaison.core.api.ApiError) {
    emptyList()
}

fun micGranted(context: Context): Boolean =
    ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

/** The permission gate of the shell's activity. */
@Composable
fun rememberCallPermissionGate(): CallPermissionGate {
    val context = LocalContext.current
    var pending by remember { mutableStateOf<(() -> Unit)?>(null) }
    var pendingCamera by remember { mutableStateOf<(() -> Unit)?>(null) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        val run = pending
        pending = null
        run?.invoke()
    }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val run = pendingCamera
        pendingCamera = null
        if (granted) run?.invoke()
    }
    return remember(launcher, camera) {
        object : CallPermissionGate {
            override fun withMicrophone(action: () -> Unit) {
                val wanted = buildList {
                    add(Manifest.permission.RECORD_AUDIO)
                    if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
                }.filter { ContextCompat.checkSelfPermission(context, it) != PackageManager.PERMISSION_GRANTED }
                if (wanted.isEmpty()) {
                    action()
                } else {
                    pending = action
                    launcher.launch(wanted.toTypedArray())
                }
            }

            override fun withCamera(action: () -> Unit) {
                if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    action()
                } else {
                    pendingCamera = action
                    camera.launch(Manifest.permission.CAMERA)
                }
            }
        }
    }
}

/** The ongoing-call notification or the lock-screen call screen asked for the app's call screen. */
object CallScreenRequests {
    private val _pending = MutableStateFlow(false)

    /** A request waits (one-shot: [consume] clears it, so a recomposition never re-opens the screen). */
    val pending: StateFlow<Boolean> = _pending.asStateFlow()

    /** The app's own door ([CallScreenTapActivity], not exported) asks for the call screen. */
    fun request() {
        _pending.value = true
    }

    fun consume() {
        _pending.value = false
    }
}

/** The newest call card among the loaded messages. */
fun latestCard(messages: List<ChatMessage>?): CallCardMeta? =
    messages.orEmpty().asReversed().firstNotNullOfOrNull { CallLogic.card(it.item.metadata) }

/**
 * The conversation's call parts for [threadId] of [workspace]: its Call control, Join bar
 * and what its call cards read (null: the build has no call engine).
 */
@Composable
fun rememberConversationCalls(workspace: WorkspaceModel, threadId: String, header: ThreadHeader?, messages: List<ChatMessage>?, me: String): Pair<ConversationCalls?, CallCardHost?> {
    val calls = workspace.callsHere
    val controller = calls.controller ?: return null to null
    androidx.compose.runtime.LaunchedEffect(calls) { calls.load() }
    val capability by calls.capability.collectAsStateWithLifecycle()
    val events by calls.events.collectAsStateWithLifecycle()
    val active by controller.active.collectAsStateWithLifecycle()
    val nav = LocalCallNavigation.current
    val gate = LocalCallPermission.current
    val scope = rememberCoroutineScope()
    val summaries = remember(threadId) { mutableMapOf<String, CallSummarySource>() }
    val people = header?.people.orEmpty()
    val cardHost = remember(threadId, people, me) {
        CallCardHost(
            me = me,
            people = { id -> people.firstOrNull { it.id == id } },
            summary = { id -> summaries.getOrPut(id) { CallSummaryModel(calls.api, id, scope) } },
            onTranscript = nav.onTranscript,
            onFollowup = { nav.onWebPath("/threads/$threadId") },
        )
    }
    if (header == null) return null to cardHost
    val thread = CallableThread(header.type, header.hiddenFromList, people)
    val inThis = active != null && controller.inCallOn(threadId)
    val live = CallLogic.liveCall(threadId, events[threadId], latestCard(messages))
    val entry = callEntryState(capability?.available == true, thread, me, live, inThis)
    val title = when (val n = header.name) {
        is sh.liaison.mobile.threads.ConversationName.Title -> n.text
        else -> entry.others.joinToString(", ") { it.name }
    }
    val start: (List<String>) -> Unit = { ring ->
        gate.withMicrophone {
            controller.start(workspace.server.origin, threadId, title, entry.others.singleOrNull()?.name?.takeIf { !entry.group && entry.live == null }, entry.group, ring)
            nav.onOpenCall()
        }
    }
    return ConversationCalls(
        entry = entry,
        joinBar = joinBarPeople(entry, people),
        onCall = { start(emptyList()) },
        onCallAndRing = { start(it) },
        onJoin = { start(emptyList()) },
    ) to cardHost
}

/**
 * The 1:1 ringback while the other person has not joined ("Calling {name}…"), in the
 * call's audio stream; silent everywhere else, and gone with the call.
 */
@Composable
fun Ringback(view: ActiveCallView?) {
    val ringing = view != null && view.snapshot.phase == "connected" && view.session?.calleeName != null &&
        view.session.group.not() && view.snapshot.participants.none { !it.isLocal }
    DisposableEffect(ringing) {
        val tone = if (ringing) runCatching { ToneGenerator(AudioManager.STREAM_VOICE_CALL, 60) }.getOrNull() else null
        tone?.let { runCatching { it.startTone(ToneGenerator.TONE_SUP_RINGTONE) } }
        onDispose {
            tone?.let { runCatching { it.stopTone(); it.release() } }
        }
    }
}
