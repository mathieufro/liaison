// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shell

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.calls.CallDocumentModel
import sh.liaison.mobile.calls.CallDocumentScreen
import sh.liaison.mobile.calls.CallScreen
import sh.liaison.mobile.calls.CallScreenActions
import sh.liaison.mobile.calls.CallSettingsModel
import sh.liaison.mobile.calls.CallSettingsScreen
import sh.liaison.mobile.calls.GuestsContent
import sh.liaison.mobile.calls.GuestsModel
import sh.liaison.mobile.calls.InCallActions
import sh.liaison.mobile.calls.LiveCallEngine
import sh.liaison.mobile.calls.LocalCallPermission
import sh.liaison.mobile.calls.micGranted
import sh.liaison.mobile.threads.ConversationHost
import sh.liaison.mobile.threads.ThreadsDeps

/** The self-hosting page's media server section (the web's CALLS_DOCS_URL). */
const val CALLS_DOCS_URL = "https://github.com/mathieufro/liaison/blob/main/docs/self-hosting/calls.md"

/** The call screen and the transcript, for [workspace]. */
fun NavGraphBuilder.callsGraph(nav: NavController, workspace: WorkspaceModel, threads: ThreadsDeps, offline: () -> Boolean) {
    composable<CallRoute> {
        val controller = workspace.calls
        if (controller == null) {
            LaunchedEffect(Unit) { nav.popBackStack() }
            return@composable
        }
        val view by controller.active.collectAsStateWithLifecycle()
        val current = view
        // The call ended (or never was): the screen goes at once; the conversation shows the card.
        if (current == null) {
            LaunchedEffect(Unit) { nav.popBackStack() }
            return@composable
        }
        val context = LocalContext.current
        val scope = rememberCoroutineScope()
        // Every in-call request goes to the CALL's server, which may not be the one shown (CAL-2).
        val api = controller.callApi() ?: workspace.callsHere.api
        val callId = current.snapshot.callId
        val inCall = remember(callId, api) { InCallActions(api, scope, LiveCallEngine.takeIf { sh.liaison.calls.CallEngine.installed }) }
        val guests = remember(callId, api) { callId?.let { GuestsModel(api, it, scope) } }
        LaunchedEffect(guests) { guests?.load() }
        val guestsState = guests?.state?.collectAsStateWithLifecycle()
        val gate = LocalCallPermission.current
        val threadId = current.session?.threadId ?: current.snapshot.threadId
        val threadPeople by androidx.compose.runtime.produceState(emptyList<sh.liaison.mobile.calls.CallPerson>(), threadId, api) {
            value = threadId?.let { sh.liaison.mobile.calls.peopleOf(api, it) }.orEmpty()
        }
        val inRoom = current.snapshot.participants.map { it.userId }.toSet()
        val profile by workspace.profile.collectAsStateWithLifecycle()
        val me = profile?.userId.orEmpty()
        // Presenting: the system asks for screen capture consent, then the engine shares.
        val consent = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()) { r ->
            val data = r.data
            if (r.resultCode == android.app.Activity.RESULT_OK && data != null) controller.setScreenShare(true, data)
        }
        // The chat panel is the conversation itself, when the call runs on the server shown.
        val server = current.session?.server.orEmpty()
        val chatHere = threadId != null && (server.isEmpty() || server == workspace.server.origin)
        CallScreen(
            view = current,
            ringable = threadPeople.filter { !it.agent && it.id != me && it.id !in inRoom },
            micGranted = micGranted(context),
            actions = CallScreenActions(
                onMinimize = { nav.popBackStack() },
                onMute = controller::setMuted,
                onSpeaker = controller::setSpeaker,
                onCamera = { on ->
                    if (!on) {
                        controller.setCamera(false)
                    } else {
                        gate.withCamera { controller.setCamera(true) }
                    }
                },
                onRing = { ids -> callId?.let { id -> inCall.ring(id, ids) {} } },
                onStopTranscription = { done -> callId?.let { id -> inCall.stopTranscription(id, done) } ?: done(false) },
                onShare = { on ->
                    if (!on) {
                        controller.setScreenShare(false)
                    } else {
                        val projection = context.getSystemService(android.media.projection.MediaProjectionManager::class.java)
                        if (projection != null) consent.launch(projection.createScreenCaptureIntent())
                    }
                },
                onLeave = controller::leave,
                onOpenSettings = {
                    context.startActivity(
                        android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.fromParts("package", context.packageName, null))
                            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK),
                    )
                },
                guests = if (guests != null && guestsState != null) {
                    { GuestsContent(guestsState.value, guests::invite, guests::withdraw) }
                } else null,
                chat = if (chatHere && threadId != null) {
                    { ConversationHost(threads, threadId, null, offline, onBack = null, onReplies = {}, onClosed = {}) }
                } else null,
            ),
        )
    }
    composable<CallDocumentRoute> { e ->
        val route = e.toRoute<CallDocumentRoute>()
        val scope = rememberCoroutineScope()
        val model = remember(route.documentId) { CallDocumentModel(workspace.callsHere.api, route.documentId, scope) }
        LaunchedEffect(model) { model.load() }
        val state by model.state.collectAsStateWithLifecycle()
        CallDocumentScreen(route.summary, state, onBack = { nav.popBackStack() }, onRetry = model::load)
    }
}

/** Workspace > Calls for an admin; anyone else is sent back once the admin read says so (CAL-14). */
@Composable
fun CallSettingsHost(workspace: WorkspaceModel, onBack: () -> Unit, onOpenWebPage: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    val admin by workspace.callsHere.admin.collectAsStateWithLifecycle()
    val adminKnown by workspace.callsHere.adminKnown.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { workspace.callsHere.load() }
    if (adminKnown && !admin) {
        LaunchedEffect(Unit) { onBack() }
        return
    }
    val model = remember(workspace) { CallSettingsModel(workspace.callsHere.api, scope) }
    LaunchedEffect(model) { model.load() }
    val state by model.state.collectAsStateWithLifecycle()
    CallSettingsScreen(
        state = state,
        onBack = onBack,
        onRetry = model::load,
        onEnabled = { if (admin) model.setEnabled(it) },
        onTranscriptionDefault = { if (admin) model.setTranscriptionDefault(it) },
        onDocs = { onOpenWebPage(CALLS_DOCS_URL) },
    )
}
