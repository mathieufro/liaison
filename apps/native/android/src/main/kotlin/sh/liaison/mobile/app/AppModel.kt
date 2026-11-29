// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.app

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import sh.liaison.core.api.ApiError
import sh.liaison.core.auth.AuthState
import sh.liaison.core.auth.SignOutReason
import sh.liaison.core.realtime.RealtimeSession
import sh.liaison.core.routing.RouteResult
import sh.liaison.core.routing.Router
import sh.liaison.core.routing.RouterContext
import sh.liaison.core.server.ServerConnection
import sh.liaison.core.server.ServerOrigin
import sh.liaison.mobile.push.PushCoordinator
import sh.liaison.mobile.push.PushPermissionGate
import sh.liaison.mobile.signin.SignInFlow
import sh.liaison.mobile.signin.SignInHost
import sh.liaison.mobile.signin.SignInStep

/** Which whole-screen state the app is in. */
sealed interface AppPhase {
    /** Launch, before the saved servers are read (one frame). */
    data object Starting : AppPhase

    /** No session on the current server: onboarding and sign-in ([AppModel.signIn]). */
    data object Onboarding : AppPhase

    /** Signed in on [server]: the tabs ([AppModel.workspace]). */
    data class Signed(val server: ServerOrigin) : AppPhase

    /** A 426 (S10): this app is below the server's minimum. */
    data class ClientUpdateRequired(val message: String?) : AppPhase

    /** The server predates the native token channel (S11): "This server needs an update". */
    data class ServerUpdateRequired(val host: String) : AppPhase
}

data class AppUiState(
    val phase: AppPhase = AppPhase.Starting,
    /** The calm offline line: no network, or the server did not answer (S17). */
    val offline: Boolean = false,
    /** The app lock covers everything until the user unlocks. */
    val locked: Boolean = false,
    val appLockEnabled: Boolean = false,
    /** A link named another server: the confirm screen (S12), never a silent switch. */
    val confirm: RouteResult.ConfirmServerSwitch? = null,
)

/**
 * The app's one model, app scoped (held by the Application's ViewModelStore so the
 * process lifecycle reaches it): which server is current, its connection and workspace,
 * the sign-in flow, the realtime socket's lifecycle (open in the foreground, closed
 * [REALTIME_GRACE_MS] after the app went to the background), update screens, the
 * offline line, the app lock, links and pushes.
 */
class AppModel(
    private val env: AppEnvironment,
    scopeOverride: CoroutineScope? = null,
    /** How long the socket stays open in the background (tests shorten it). */
    private val realtimeGraceMs: Long = REALTIME_GRACE_MS,
) : ViewModel(), SignInHost {
    private val scope: CoroutineScope = scopeOverride ?: viewModelScope
    private val connections = mutableMapOf<ServerOrigin, ServerConnection>()
    private val watched = mutableSetOf<ServerOrigin>()

    private val _state = MutableStateFlow(AppUiState(appLockEnabled = env.appLock.enabled.value, locked = env.appLock.enabled.value))
    private val _workspace = MutableStateFlow<WorkspaceModel?>(null)
    private val _signIn = MutableStateFlow<SignInFlow?>(null)
    private val _navigation = MutableStateFlow<RouteResult.Open?>(null)
    private val networkOnline = MutableStateFlow(env.connectivity.online.value)
    private val serverUnreachable = MutableStateFlow(false)

    val state: StateFlow<AppUiState> = _state.asStateFlow()
    val workspace: StateFlow<WorkspaceModel?> = _workspace.asStateFlow()
    val signIn: StateFlow<SignInFlow?> = _signIn.asStateFlow()

    /** A link or push to open in the tabs; the shell builds its back stack, then [consumeNavigation]. */
    val navigation: StateFlow<RouteResult.Open?> = _navigation.asStateFlow()

    /** Push registration on every signed-in server (S18). */
    val push = PushCoordinator(
        tokens = env.push.tokens,
        store = env.secureStore,
        scope = scope,
        connection = ::connection,
        signedInServers = ::signedInServers,
        notificationsAllowed = env.push.notificationsAllowed,
    )

    /** When the notification permission prompt is due (after the first sign-in, at a calm moment). */
    val pushPermission = PushPermissionGate(env.push.promptMemory, env.push.sdk) { env.push.notificationsAllowed() }

    /** The thread or session on screen (set from the shell; read from the FCM thread). */
    @Volatile private var onScreen: Pair<ServerOrigin, String>? = null

    private var realtime: RealtimeSession? = null
    @Volatile private var foreground = false
    private var wasInBackground = false
    private var backgroundJob: Job? = null

    init {
        scope.launch {
            env.connectivity.online.collect { online ->
                networkOnline.value = online
                env.cache?.setOnline(online)
                if (online) serverUnreachable.value = false
                updateOffline()
            }
        }
        scope.launch {
            env.appLock.enabled.collect { on -> _state.update { it.copy(appLockEnabled = on, locked = it.locked && on) } }
        }
        start()
    }

    private fun start() {
        val current = env.registry.current()
        if (current != null && connection(current).auth.isSignedIn) enterWorkspace(current) else enterOnboarding()
        val servers = env.registry.servers().mapNotNull { ServerOrigin.parse(it.origin, env.allowEmulatorHost) }
        push.retryPending(servers.filter { !connection(it).auth.isSignedIn })
        push.registerAll()
    }

    private fun signedInServers(): List<ServerOrigin> =
        env.registry.servers().mapNotNull { ServerOrigin.parse(it.origin, env.allowEmulatorHost) }.filter { connection(it).auth.isSignedIn }

    // ---- SignInHost -------------------------------------------------------------------------

    override fun connection(server: ServerOrigin): ServerConnection = connections.getOrPut(server) { env.connectionFor(server) }

    override suspend fun signedIn(server: ServerOrigin) {
        env.registry.add(server)
        enterWorkspace(server)
        push.registerAll()
    }

    override fun updateRequired(error: ApiError) {
        when (error) {
            is ApiError.ClientUpdateRequired -> setPhase(AppPhase.ClientUpdateRequired(error.serverMessage.takeIf { it.isNotBlank() }))
            is ApiError.ServerUpdateRequired -> {
                val host = _workspace.value?.server?.host ?: (signInServer() ?: env.registry.current())?.host ?: ""
                setPhase(AppPhase.ServerUpdateRequired(host))
            }
            else -> Unit
        }
    }

    // ---- phases -----------------------------------------------------------------------------

    private fun enterOnboarding(initial: SignInStep = SignInStep.CloudEmail) {
        stopRealtime()
        _workspace.value = null
        _signIn.value = SignInFlow(
            scope = scope,
            host = this,
            cloud = env.cloudSignIn,
            signup = env.cloudSignup,
            locale = env.locale,
            allowEmulatorHost = env.allowEmulatorHost,
            initial = initial,
        )
        serverUnreachable.value = false
        pushPermission.onSignedOut()
        onScreen = null
        updateOffline()
        setPhase(AppPhase.Onboarding)
    }

    private fun enterWorkspace(server: ServerOrigin) {
        stopRealtime()
        val conn = connection(server)
        watch(conn)
        val ws = WorkspaceModel(
            connection = conn,
            scope = scope,
            store = env.secureStore,
            cacheDispatcher = env.cacheDispatcher,
            onUnreachable = { unreachable ->
                serverUnreachable.value = unreachable
                updateOffline()
            },
            onError = { updateRequired(it) },
        )
        _workspace.value = ws
        _signIn.value = null
        setPhase(AppPhase.Signed(server))
        scope.launch {
            val bound = ws.open()
            if (bound != null && foreground && _workspace.value === ws) startRealtime(ws)
        }
        pushPermission.onSignedIn()
        awaitCalmMoment(ws)
    }

    /**
     * The calm moment for the notification prompt: Home has shown its content, then
     * [PUSH_PROMPT_CALM_MS] passed with the app in front, unlocked, nothing over it.
     */
    private fun awaitCalmMoment(ws: WorkspaceModel) {
        if (pushPermission.state.value != PushPermissionGate.State.AWAITING_CALM_MOMENT) return
        scope.launch {
            ws.home.first { it.items != null && !it.loading }
            delay(PUSH_PROMPT_CALM_MS)
            val ui = _state.value
            if (_workspace.value === ws && foreground && !ui.locked && ui.confirm == null) pushPermission.onCalmMoment()
        }
    }

    /** The system notification prompt answered: registers when it was allowed. */
    fun pushPermissionAnswered(granted: Boolean) {
        pushPermission.onAnswered()
        if (granted) push.registerAll()
    }

    /** FCM issued a new token. */
    fun onPushToken(token: String) {
        push.onNewToken(token)
    }

    /** The shell's screen: the thread (or session) shown, null for any other screen. */
    fun screenShows(id: String?) {
        val server = _workspace.value?.server
        onScreen = if (id != null && server != null) server to id else null
    }

    /** Whether a push about [ids] on [server] is about what the user is looking at now. */
    fun isOnScreen(server: String, ids: List<String>): Boolean {
        if (!foreground) return false
        val screen = onScreen ?: return false
        val origin = ServerOrigin.parse(server, env.allowEmulatorHost) ?: return false
        return origin == screen.first && screen.second in ids
    }

    /** Once per connection: its 426 and its session's end reach the app. */
    private fun watch(conn: ServerConnection) {
        if (!watched.add(conn.origin)) return
        scope.launch {
            conn.api.clientUpdateRequired.filterNotNull().collect { setPhase(AppPhase.ClientUpdateRequired(it.message.takeIf { m -> m.isNotBlank() })) }
        }
        scope.launch {
            conn.auth.state.collect { state ->
                if (state is AuthState.SignedOut && state.reason == SignOutReason.SESSION_ENDED) sessionEnded(conn.origin)
            }
        }
    }

    /** The server refused the refresh (revoked, reuse, expired): that server signs out. */
    private fun sessionEnded(server: ServerOrigin) {
        val ws = _workspace.value
        if (ws?.server == server) ws.forget()
        env.registry.remove(server)
        // The server dropped the push rows with the session; this ends the local record.
        scope.launch { push.afterSignOut(server) }
        if (_workspace.value?.server == server) leaveServer()
    }

    /** After the current server's session ended: another signed-in server, else onboarding. */
    private fun leaveServer() {
        val next = env.registry.servers().mapNotNull { ServerOrigin.parse(it.origin, env.allowEmulatorHost) }.firstOrNull { connection(it).auth.isSignedIn }
        if (next != null) {
            env.registry.setCurrent(next)
            enterWorkspace(next)
        } else {
            enterOnboarding()
        }
    }

    /** "Log out": ends the current server's session (the server revokes it), then leaves it. */
    fun signOut() {
        val ws = _workspace.value ?: return
        scope.launch {
            stopRealtime()
            // With the push row's id the server drops it together with the session.
            ws.connection.signIn.logout(push.deviceId(ws.server))
            push.afterSignOut(ws.server)
            ws.forget()
            env.registry.remove(ws.server)
            leaveServer()
        }
    }

    /** "This server needs an update": back to the sign-in to pick another server. */
    fun backToSignIn() = enterOnboarding(SignInStep.SelfHosted)

    private fun setPhase(phase: AppPhase) = _state.update { it.copy(phase = phase) }

    private fun updateOffline() {
        val signedIn = _state.value.phase is AppPhase.Signed || _workspace.value != null
        _state.update { it.copy(offline = !networkOnline.value || (signedIn && serverUnreachable.value)) }
    }

    private fun signInServer(): ServerOrigin? =
        when (val step = _signIn.value?.state?.value?.step) {
            is SignInStep.ServerEmail -> step.server
            is SignInStep.ServerCode -> step.server
            is SignInStep.ServerPassword -> step.server
            is SignInStep.Totp -> step.server
            is SignInStep.Confirm -> step.server
            else -> null
        }

    // ---- lifecycle and realtime -------------------------------------------------------------

    /** The process came to the foreground (ProcessLifecycleOwner ON_START). */
    fun onForeground() {
        foreground = true
        backgroundJob?.cancel()
        backgroundJob = null
        if (wasInBackground && _state.value.appLockEnabled) _state.update { it.copy(locked = true) }
        wasInBackground = false
        val session = realtime
        if (session != null) {
            session.connect()
            session.onForeground()
        } else {
            _workspace.value?.let { ws -> if (ws.connection.sessionScope.value != null) startRealtime(ws) }
        }
        // Re-asserted on each foreground (a dropped row comes back; a switch turned on in
        // Settings starts the registration). Not before anybody signed in.
        if (_workspace.value != null) push.registerAll()
    }

    /** The process went to the background (ON_STOP): the socket closes after a grace period. */
    fun onBackground() {
        foreground = false
        wasInBackground = true
        backgroundJob?.cancel()
        backgroundJob = scope.launch {
            delay(realtimeGraceMs)
            realtime?.disconnect()
        }
    }

    private fun startRealtime(ws: WorkspaceModel) {
        if (realtime != null) return
        val conn = ws.connection
        val session = try {
            val transport = env.realtimeTransport?.invoke(conn) ?: conn.api.webSocketTransport()
            conn.openRealtime(env.connectivity, scope, transport = transport)
        } catch (_: ApiError) {
            return
        }
        realtime = session
        session.connect()
    }

    private fun stopRealtime() {
        backgroundJob?.cancel()
        realtime?.disconnect()
        realtime = null
    }

    /** The live socket, for tests and the debug screen. */
    internal val realtimeSession: RealtimeSession? get() = realtime

    // ---- app lock ---------------------------------------------------------------------------

    /** The user passed the biometric or device-credential prompt. */
    fun unlocked() = _state.update { it.copy(locked = false) }

    /** Turned on only after a successful prompt (the screen asks first), off at once. */
    fun setAppLock(enabled: Boolean) = env.appLock.setEnabled(enabled)

    // ---- links and pushes -------------------------------------------------------------------

    private fun routerContext(): RouterContext {
        val current = env.registry.current()?.takeIf { connection(it).auth.isSignedIn }
        val signedIn = env.registry.servers().mapNotNull { ServerOrigin.parse(it.origin, env.allowEmulatorHost) }.filter { connection(it).auth.isSignedIn }.toSet()
        return RouterContext(current, signedIn, env.allowEmulatorHost)
    }

    /** A link the system handed the app (`liaison://…`, a Cloud host). */
    fun handleLink(link: String) = handle(Router.route(link, routerContext()))

    /** A notification tap (the FCM data map). */
    fun handlePush(payload: Map<String, String>) = handle(Router.routePush(payload, routerContext()))

    private fun handle(result: RouteResult) {
        when (result) {
            RouteResult.Ignored -> Unit
            is RouteResult.ConfirmServerSwitch -> _state.update { it.copy(confirm = result) }
            is RouteResult.Open -> open(result)
        }
    }

    private fun open(result: RouteResult.Open) {
        val target = result.server
        if (target != null && result.switchesServer && _workspace.value?.server != target) {
            env.registry.setCurrent(target)
            enterWorkspace(target)
        }
        // Not signed in yet: the destination waits for the sign-in.
        _navigation.value = result
    }

    fun consumeNavigation() {
        _navigation.value = null
    }

    /** The confirm screen's Connect: a known server becomes current, else its sign-in opens. */
    fun confirmSwitch() {
        val confirm = _state.value.confirm ?: return
        _state.update { it.copy(confirm = null) }
        val target = confirm.target
        if (confirm.known || (env.registry.contains(target) && connection(target).auth.isSignedIn)) {
            env.registry.setCurrent(target)
            enterWorkspace(target)
            confirm.then?.let { _navigation.value = it.copy(server = target) }
        } else {
            confirm.then?.let { _navigation.value = it.copy(server = target) }
            enterOnboarding()
            _signIn.value?.startAt(target)
        }
    }

    fun cancelSwitch() = _state.update { it.copy(confirm = null) }

    /** Waits until the workspace has bound its user (tests). */
    internal suspend fun awaitBound() {
        val ws = _workspace.filterNotNull().first()
        ws.connection.sessionScope.filterNotNull().first()
    }

    override fun onCleared() {
        stopRealtime()
    }

    companion object {
        /** How long the socket stays open after the app left the foreground. */
        const val REALTIME_GRACE_MS: Long = 30_000

        /** How long Home stays on screen before the notification prompt may come. */
        const val PUSH_PROMPT_CALM_MS: Long = 1_500
    }
}

