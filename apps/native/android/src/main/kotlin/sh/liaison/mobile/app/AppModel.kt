// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.app

import sh.liaison.core.auth.secondFactorRequired
import sh.liaison.core.auth.AccountDeletion
import sh.liaison.mobile.you.AccountDeletionModel
import sh.liaison.mobile.you.CoreAccountDeleter
import sh.liaison.mobile.you.DeletionNotice
import sh.liaison.mobile.you.ServerEntry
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
import sh.liaison.core.auth.grants
import sh.liaison.core.contract.SyncBadgeRequest
import sh.liaison.core.contract.WsClientFrameHelloNotificationPermission
import sh.liaison.core.contract.WsClientFrameHelloViewing
import sh.liaison.core.realtime.RealtimePresence
import sh.liaison.core.realtime.RealtimeSession
import sh.liaison.mobile.agent.AgentDesk
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.RouteResult
import sh.liaison.core.routing.Router
import sh.liaison.core.routing.RouterContext
import sh.liaison.core.server.ServerConnection
import sh.liaison.core.server.ServerOrigin
import sh.liaison.mobile.push.PushCoordinator
import sh.liaison.mobile.push.PushPermissionGate
import sh.liaison.mobile.push.PushReceipts
import sh.liaison.mobile.signin.SignInFlow
import sh.liaison.mobile.signin.SignInHost
import sh.liaison.mobile.signin.SignInStep

/** The scope that keeps an admin's export while the workspace is suspended (server suspension.ts). */
internal const val ORG_ADMIN_SCOPE = "kernel:org:admin"

/** The export window's end to show: for an admin, while it is still ahead; else null. */
internal fun suspensionAdminUntil(suspension: sh.liaison.core.api.OrgSuspension, admin: Boolean, nowMs: Long): String? {
    val until = suspension.accessUntil ?: return null
    val at = runCatching { java.time.Instant.parse(until).toEpochMilli() }.getOrNull() ?: return null
    return if (admin && at > nowMs) until else null
}

/** Which whole-screen state the app is in. */
sealed interface AppPhase {
    /** Launch, before the saved servers are read (one frame). */
    data object Starting : AppPhase

    /** No session on the current server: onboarding and sign-in ([AppModel.signIn]). */
    data object Onboarding : AppPhase

    /** Signed in on [server]: the tabs ([AppModel.workspace]). */
    data class Signed(val server: ServerOrigin) : AppPhase

    /**
     * Signed in on [server], whose admins must use two-step verification and this one has not set
     * it up yet (the session's `secondFactorRequired`): its setup comes before the tabs.
     */
    data class SecondFactorRequired(val server: ServerOrigin) : AppPhase

    /** A 426 (S10): this app is below the server's minimum. */
    data class ClientUpdateRequired(val message: String?) : AppPhase

    /** The server predates the native token channel (S11): "This server needs an update". */
    data class ServerUpdateRequired(val host: String) : AppPhase

    /**
     * The workspace on [server] is suspended or closed for billing (403 `org_suspended`).
     * [adminUntil]: the export window's end, only for an admin while it is ahead.
     */
    data class OrgSuspended(val server: ServerOrigin, val contact: String?, val adminUntil: String?) : AppPhase
}

data class AppUiState(
    val phase: AppPhase = AppPhase.Starting,
    /** The calm offline line: no network, or the server did not answer (S17). */
    val offline: Boolean = false,
    /**
     * Signed in, the network is up, but the workspace's server does not answer: its host
     * (web WorkspaceUnreachable). The offline line names it and offers Retry.
     */
    val unreachableHost: String? = null,
    /** The app lock covers everything until the user unlocks. */
    val locked: Boolean = false,
    val appLockEnabled: Boolean = false,
    /** A link named another server: the confirm screen (S12), never a silent switch. */
    val confirm: RouteResult.ConfirmServerSwitch? = null,
    /**
     * Counts fresh sign-ins: the tabs keep their back stacks across a confirm screen or a
     * sign-in left with back (P2W-3, P2W-20), and start again from Home after a sign-in.
     */
    val shellSession: Int = 0,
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
    /** A monotonic clock in ms (tests move it to age a lock prompt). */
    private val nowMs: () -> Long = { System.nanoTime() / 1_000_000 },
) : ViewModel(), SignInHost {
    private val scope: CoroutineScope = scopeOverride ?: viewModelScope

    /** The device check before a session start, an Allow or a plan approval (SES-4). */
    val deviceAuth = PlatformAuthenticator()
    private val connections = mutableMapOf<ServerOrigin, ServerConnection>()
    private val watched = mutableSetOf<ServerOrigin>()
    /** A delete went out without an answer: if this server's session now ends, the account is gone. */
    private var pendingDeletionCheck: ServerOrigin? = null
    /** The deletion flow on screen: one per visit ([newDeletion]'s flowId), the same across a rotation. */
    private var deletionFlow: Pair<String, AccountDeletionModel>? = null

    /**
     * Servers this device was signed in to and is not any more (sign-out, account deletion,
     * a session the server ended), for You > Servers. The registry itself holds signed-in
     * servers only: a push for a server outside it is dropped unseen (P2A-9).
     */
    private val signedOut = SignedOutServers(env.secureStore, env.allowEmulatorHost)

    private val _state = MutableStateFlow(AppUiState(appLockEnabled = env.appLock.enabled.value, locked = env.appLock.enabled.value))
    private val _workspace = MutableStateFlow<WorkspaceModel?>(null)
    private val _desk = MutableStateFlow<AgentDesk?>(null)
    private val _signIn = MutableStateFlow<SignInFlow?>(null)
    private val _navigation = MutableStateFlow<RouteResult.Open?>(null)
    private val networkOnline = MutableStateFlow(env.connectivity.online.value)
    private val serverUnreachable = MutableStateFlow(false)

    val state: StateFlow<AppUiState> = _state.asStateFlow()
    val workspace: StateFlow<WorkspaceModel?> = _workspace.asStateFlow()

    /** The workspace's agent side: decision queue, approvals, live agent turns (null before sign-in). */
    val desk: StateFlow<AgentDesk?> = _desk.asStateFlow()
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

    /** Receipts a push could not post when it came (P2A-1): sent again on each foreground. */
    val receipts = PushReceipts(env.secureStore, { push.registrar(it) }, env.allowEmulatorHost)

    /** The process is in front (ON_START until ON_STOP). */
    val inForeground: Boolean get() = foreground

    /** When the notification permission prompt is due (after the first sign-in, at a calm moment). */
    val pushPermission = PushPermissionGate(env.push.promptMemory, env.push.sdk) { env.push.notificationsAllowed() }

    /** The thread or session on screen (set from the shell; read from the FCM thread). */
    @Volatile private var onScreen: Pair<ServerOrigin, String>? = null

    private var realtime: RealtimeSession? = null
    @Volatile private var foreground = false
    private var wasInBackground = false

    /**
     * When a lock prompt opened (null when none is up): the system credential screen it may
     * open is not "leaving the app". A prompt whose answer never came (the activity was
     * recreated under it) stops counting after [AUTH_PROMPT_MAX_MS], so it cannot hold the
     * lock off for good (P2F-4).
     */
    @Volatile private var authenticatingSince: Long? = null

    private val authenticating: Boolean
        get() = authenticatingSince?.let { nowMs() - it < AUTH_PROMPT_MAX_MS } ?: false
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
        // Files of servers this device no longer holds a session for go (one that ended while away).
        env.attachments?.let { a -> scope.launch(env.cacheDispatcher) { a.keepOnly(env.registry.servers().mapNotNull { ServerOrigin.parse(it.origin, env.allowEmulatorHost)?.origin }) } }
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
        signedOut.remove(server)
        env.registry.add(server)
        _state.update { it.copy(shellSession = it.shellSession + 1) }
        if (connection(server).auth.secondFactorRequired()) {
            // The web's gate: nothing else opens until two-step verification is on.
            stopRealtime()
            setPhase(AppPhase.SecondFactorRequired(server))
            return
        }
        enterWorkspace(server)
        push.registerAll()
    }

    /** The API of the server whose two-step setup is required (the gate's setup runs on it). */
    fun secondFactorApi(server: ServerOrigin): sh.liaison.core.api.LiaisonApi = connection(server).api

    /** Two-step verification is on (the session was refreshed): the tabs open. */
    fun secondFactorDone(server: ServerOrigin) {
        scope.launch {
            if (connection(server).auth.secondFactorRequired()) return@launch
            enterWorkspace(server)
            push.registerAll()
        }
    }

    /** Sign out from the two-step gate: the session ends and the sign-in opens again. */
    fun leaveSecondFactorGate(server: ServerOrigin) {
        scope.launch {
            runCatching { connection(server).signIn.logout() }
            signedOut.add(server)
            enterOnboarding()
            _signIn.value?.startAt(server)
        }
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
        // MSEC-4: "Add a server" or a link to a signed-out server leaves this workspace:
        // its unlocked mailbox's keys are zeroed now, not left to the garbage collector.
        _workspace.value?.lockMailbox()
        _workspace.value = null
        // The desk left behind may still hold a session (a link to another server, back to the
        // sign-in): its queued decisions go now under that session, never dropped; one the
        // server cannot take stays stored for that user. A session already ended cleared it.
        leaveDesk()
        _desk.value = null
        _signIn.value = SignInFlow(
            scope = scope,
            host = this,
            cloud = env.cloudSignIn,
            signup = env.cloudSignup,
            signupMemory = env.signupMemory,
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
        // The server being left keeps no unlocked mailbox: its keys are zeroed now (T4.3).
        _workspace.value?.lockMailbox()
        stopRealtime()
        // Add-on bundles are kept for the server in use only.
        env.addons?.keepOnly(server.origin)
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
            deviceAuth = deviceAuth,
            calls = env.calls,
        )
        ws.setMailboxForeground(foreground)
        _workspace.value = ws
        // Another server's queued decisions go now, under the session that made them; the new
        // desk resends its stored ones only after, so nothing is posted twice (P3A-9).
        val leaving = leaveDesk()
        val desk = AgentDesk(conn, scope, env.secureStore, monotonic = env.monotonic, window = env.decisionWindowMs)
        _desk.value = desk
        _signIn.value = null
        setPhase(AppPhase.Signed(server))
        scope.launch {
            val bound = ws.open()
            leaving?.join()
            if (bound != null && _desk.value === desk) desk.opened()
            if (bound != null && foreground && _workspace.value === ws) startRealtime(ws)
        }
        pushPermission.onSignedIn()
        awaitCalmMoment(ws)
    }

    /** Sends the current desk's queued decisions under its own session; the job ends when they are answered. */
    private fun leaveDesk(): Job? {
        val old = _desk.value ?: return null
        return scope.launch { old.leave() }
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
        realtime?.client?.sendPresence()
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
            conn.api.orgSuspended.filterNotNull().collect { suspension ->
                if (_workspace.value?.server != conn.origin) return@collect
                val admin = runCatching { conn.api.auth.grants(ORG_ADMIN_SCOPE) }.getOrDefault(false)
                setPhase(AppPhase.OrgSuspended(conn.origin, suspension.contact, suspensionAdminUntil(suspension, admin, nowMs = System.currentTimeMillis())))
            }
        }
        scope.launch {
            conn.auth.state.collect { state ->
                if (state is AuthState.SignedOut && state.reason == SignOutReason.SESSION_ENDED) sessionEnded(conn.origin)
            }
        }
    }

    /** The server refused the refresh (revoked, reuse, expired): that server signs out. */
    private fun sessionEnded(server: ServerOrigin) {
        _desk.value?.takeIf { it.connection.origin == server }?.sessionEnded()
        val ws = _workspace.value
        if (ws?.server == server) ws.forget()
        sh.liaison.mobile.bugreport.RecentLogs.clear(server.origin)
        // A delete whose answer was lost, then this: the account is gone, and the notice says so.
        if (pendingDeletionCheck == server) {
            pendingDeletionCheck = null
            _deletionNotice.value = DeletionNotice(server.label, AccountDeletion.AccountDeleted)
        }
        signedOut.add(server)
        env.registry.remove(server)
        env.attachments?.clearServer(server.origin)
        env.addons?.clearServer(server.origin)
        forgetNotices(server)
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

    /** "Sign out": ends the current server's session (the server revokes it), then leaves it. */
    fun signOut() {
        val ws = _workspace.value ?: return
        scope.launch {
            // What this user queued goes first, while the session still authenticates it.
            _desk.value?.takeIf { it.connection === ws.connection }?.beforeSignOut(online = env.connectivity.online.value)
            stopRealtime()
            // A call on this server closes first (last piece, /leave) while the session holds.
            env.calls?.closeFor(ws.server.origin)
            // With the push row's id the server drops it together with the session.
            ws.connection.signIn.logout(push.deviceId(ws.server))
            // Off this device before any network step can stall (offline sign-out, P2A-9):
            // from here a push for this server is dropped unseen and its notices are gone.
            signedOut.add(ws.server)
            env.registry.remove(ws.server)
            env.attachments?.clearServer(ws.server.origin)
            env.addons?.clearServer(ws.server.origin)
            // A share still waiting for a conversation never reaches the next person to sign in.
            sh.liaison.mobile.threads.SharedInbox.cancel()
            forgetNotices(ws.server)
            push.afterSignOut(ws.server)
            ws.forget()
            leaveServer()
        }
    }

    /** The signed-out [server]'s notifications, its waiting tap, what was on screen. */
    private fun forgetNotices(server: ServerOrigin) {
        env.notices.clear(server)
        env.calls?.onSignedOut(server.origin)
        sh.liaison.mobile.bugreport.RecentLogs.clear(server.origin)
        if (onScreen?.first == server) onScreen = null
        if (_navigation.value?.server.let { it == null || it == server }) _navigation.value = null
    }

    /**
     * Whether this device still holds a session for the push's [server] (any thread: the
     * registry is a state flow). A push for a server signed out here is never shown.
     */
    fun holdsSession(server: String): Boolean {
        val origin = ServerOrigin.parse(server, env.allowEmulatorHost) ?: return false
        return env.registry.contains(origin)
    }

    // ---- You: servers and account deletion (T2.9) --------------------------------------------

    private val _deletionNotice = MutableStateFlow<DeletionNotice?>(null)

    /** The account was deleted (S15): shown over sign-in until dismissed. */
    val deletionNotice: StateFlow<DeletionNotice?> = _deletionNotice.asStateFlow()

    fun dismissDeletionNotice() {
        _deletionNotice.value = null
    }

    /** Every server this device knows, signed in or not, the current one marked (You > Servers, charter ui:servers). */
    fun serverEntries(): List<ServerEntry> {
        val current = _workspace.value?.server
        val signedIn = signedInServers()
        return signedIn.map { ServerEntry(it.origin, it.label, it == current) } +
            signedOut.servers().filter { it !in signedIn }.map { ServerEntry(it.origin, it.label, current = false, signedIn = false) }
    }

    /** You > Servers: a signed-in server shows its tabs at once; a signed-out one opens its sign-in (back returns). */
    fun switchServer(origin: String) {
        val server = ServerOrigin.parse(origin, env.allowEmulatorHost) ?: return
        if (server == _workspace.value?.server) return
        if (!connection(server).auth.isSignedIn) {
            enterOnboarding()
            _signIn.value?.startAt(server)
            return
        }
        env.registry.setCurrent(server)
        enterWorkspace(server)
    }

    /** You > Servers > Add: the sign-in, with system back returning to the tabs ([returnFromSignIn]). */
    fun addServer() = enterOnboarding()

    /** Back from a sign-in started from the tabs: the current server's tabs again. */
    fun returnFromSignIn(): Boolean {
        if (_state.value.phase != AppPhase.Onboarding) return false
        val server = env.registry.current()?.takeIf { connection(it).auth.isSignedIn } ?: signedInServers().firstOrNull() ?: return false
        env.registry.setCurrent(server)
        enterWorkspace(server)
        return true
    }

    /**
     * The deletion flow of the screen visit [flowId] for the current server (You > Security >
     * Delete my account): the one already running for that visit, else a new one, put back
     * where [saved] says after a process death.
     */
    fun newDeletion(flowId: String, saved: List<String> = emptyList()): AccountDeletionModel? {
        val ws = _workspace.value ?: return null
        val server = ws.server
        deletionFlow?.let { (id, model) -> if (id == flowId && model.host == server.label) return model }
        val model = AccountDeletionModel(
            host = server.label,
            email = ws.profile.value?.email.orEmpty(),
            passwordOffered = ws.profile.value?.passwordConfirmsDeletion == true,
            deleter = CoreAccountDeleter(ws.connection.signIn),
            scope = scope,
            isOffline = { _state.value.offline },
            onDeleted = { accountDeleted(server, it) },
            onUnconfirmed = { checkUnconfirmedDeletion(server) },
        )
        if (saved.isNotEmpty()) model.restore(saved)
        deletionFlow = flowId to model
        return model
    }

    /** The delete's answer was lost: a fresh read tells whether the session still exists. */
    private fun checkUnconfirmedDeletion(server: ServerOrigin) {
        val ws = _workspace.value?.takeIf { it.server == server } ?: return
        pendingDeletionCheck = server
        ws.refreshHome()
    }

    /** The account is gone (S15): the core already forgot the session; leave like a sign-out. */
    internal fun accountDeleted(server: ServerOrigin, outcome: AccountDeletion) {
        pendingDeletionCheck = null
        deletionFlow = null
        _deletionNotice.value = DeletionNotice(server.label, outcome)
        stopRealtime()
        signedOut.add(server)
        env.registry.remove(server)
        forgetNotices(server)
        // The server erased the account's push rows; this ends the local record.
        scope.launch { push.afterSignOut(server) }
        val ws = _workspace.value
        if (ws?.server == server) {
            ws.forget()
            leaveServer()
        }
    }

    /** "This server needs an update": back to the sign-in to pick another server. */
    fun backToSignIn() = enterOnboarding(SignInStep.SelfHosted)

    /** Retry on the suspended screen: forget the refusal and open the workspace; a new 403 brings it back. */
    fun retrySuspended() {
        val ws = _workspace.value ?: return
        ws.connection.api.clearOrgSuspension()
        setPhase(AppPhase.Signed(ws.server))
        ws.refreshHome()
    }

    private fun setPhase(phase: AppPhase) = _state.update { it.copy(phase = phase) }

    private fun updateOffline() {
        val signedIn = _state.value.phase is AppPhase.Signed || _workspace.value != null
        val unreachable = networkOnline.value && signedIn && serverUnreachable.value
        _state.update {
            it.copy(
                offline = !networkOnline.value || (signedIn && serverUnreachable.value),
                unreachableHost = if (unreachable) _workspace.value?.server?.host.orEmpty() else null,
            )
        }
    }

    /** Retry on the "Can't reach your workspace" line: ask the server now. */
    fun retryServer() {
        _workspace.value?.refreshHome()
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
        _workspace.value?.setMailboxForeground(true)
        backgroundJob?.cancel()
        backgroundJob = null
        if (wasInBackground && _state.value.appLockEnabled && !authenticating) _state.update { it.copy(locked = true) }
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
        if (_workspace.value != null) {
            push.registerAll()
            scope.launch {
                receipts.flush()
                settleNotices()
            }
        }
        realtime?.client?.sendPresence()
        // A signup waiting for its activation may have been paid on the web meanwhile.
        _signIn.value?.onResume()
    }

    /** The process went to the background (ON_STOP): the socket closes after a grace period. */
    fun onBackground() {
        foreground = false
        // Mailbox client jobs pause in the background (the drain in flight is cancelled).
        _workspace.value?.setMailboxForeground(false)
        // Recorded even under a lock prompt (P2F-4): Home pressed while it is up is a real
        // trip away, and the return decides with the prompt answered (or gone stale).
        wasInBackground = true
        // Locked as the app leaves (P2A-11): the recents card and the return show the lock.
        // Not under the prompt's own credential screen, which stops the activity too.
        if (_state.value.appLockEnabled && !authenticating) _state.update { it.copy(locked = true) }
        // Away at once (P2A-12): the server pushes what arrives during the grace period.
        realtime?.client?.sendPresence()
        // A decision inside its Undo window is sent now: the app may not come back.
        _desk.value?.onBackground()
        backgroundJob?.cancel()
        backgroundJob = scope.launch {
            delay(realtimeGraceMs)
            realtime?.disconnect()
        }
    }

    /**
     * The foreground badge sync (S18 rule 5): asks each signed-in server which of its
     * notifications in the shade are now read or resolved, and withdraws those. Android
     * draws the launcher badge from the notifications themselves, so the count is not kept.
     */
    private suspend fun settleNotices() {
        for (server in signedInServers()) {
            val keys = env.notices.settleKeys(server).take(SETTLE_KEYS_MAX)
            if (keys.isEmpty()) continue
            try {
                val answer = connection(server).api.syncBadge(SyncBadgeRequest(settle = keys))
                env.notices.withdraw(server, answer.settled.toSet())
            } catch (_: ApiError) {
                // Offline or refused: the next foreground asks again.
            }
        }
    }

    private fun startRealtime(ws: WorkspaceModel) {
        if (realtime != null) return
        val conn = ws.connection
        val session = try {
            val transport = env.realtimeTransport?.invoke(conn) ?: conn.api.webSocketTransport()
            conn.openRealtime(env.connectivity, scope, presence = presence(conn.origin), transport = transport)
        } catch (_: ApiError) {
            return
        }
        realtime = session
        ws.attachRealtime(session)
        _desk.value?.takeIf { it.connection === conn }?.attachRealtime(session)
        session.connect()
    }

    /** What the socket tells the server about this device: in front or not, the thread read. */
    private fun presence(server: ServerOrigin) = RealtimePresence(
        viewing = {
            val screen = onScreen?.takeIf { it.first == server && foreground }
            WsClientFrameHelloViewing(focused = foreground, threadIds = listOfNotNull(screen?.second))
        },
        notificationPermission = {
            if (env.push.notificationsAllowed()) WsClientFrameHelloNotificationPermission.GRANTED else WsClientFrameHelloNotificationPermission.DENIED
        },
    )

    private fun stopRealtime() {
        backgroundJob?.cancel()
        realtime?.disconnect()
        realtime = null
        _workspace.value?.attachRealtime(null)
        _desk.value?.attachRealtime(null)
    }

    /** The live socket, for tests and the debug screen. */
    internal val realtimeSession: RealtimeSession? get() = realtime

    // ---- app lock ---------------------------------------------------------------------------

    /** The user passed the biometric or device-credential prompt. */
    fun unlocked() = _state.update { it.copy(locked = false) }

    /** A lock prompt opened ([authenticationEnded] when it answered). */
    fun authenticationStarted() {
        authenticatingSince = nowMs()
    }

    fun authenticationEnded() {
        authenticatingSince = null
    }

    /** The device has no screen lock any more: nothing can be asked, so the lock goes off. */
    fun lockUnusable() {
        env.appLock.setEnabled(false)
        unlocked()
    }

    /** Turned on only after a successful prompt (the screen asks first), off at once. */
    fun setAppLock(enabled: Boolean) = env.appLock.setEnabled(enabled)

    // ---- links and pushes -------------------------------------------------------------------

    private fun routerContext(): RouterContext {
        val current = env.registry.current()?.takeIf { connection(it).auth.isSignedIn }
        val signedIn = env.registry.servers().mapNotNull { ServerOrigin.parse(it.origin, env.allowEmulatorHost) }.filter { connection(it).auth.isSignedIn }.toSet()
        return RouterContext(current, signedIn, env.allowEmulatorHost)
    }

    /** A link the system handed the app (`liaison://…`, a Cloud host); false when it is not one the app routes. */
    fun handleLink(link: String): Boolean {
        // A connection's or MCP server's sign-in coming back from the system browser (D15): the
        // current session redeems it when it started that flow, else it is dropped. Never routed.
        if (link.startsWith(sh.liaison.core.connections.OAuthLink.PREFIX)) {
            val api = _workspace.value?.connection?.api ?: return true
            scope.launch { sh.liaison.core.connections.ConnectionsClient.forSession(api).completeOAuth(link) }
            return true
        }
        val result = Router.route(link, routerContext())
        handle(result)
        return result != RouteResult.Ignored
    }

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
        val invite = result.destination
        if (invite is Destination.Join) {
            result.server?.let { join(it, invite) }
            return
        }
        val target = result.server
        if (target != null && result.switchesServer && _workspace.value?.server != target) {
            env.registry.setCurrent(target)
            enterWorkspace(target)
        }
        // Not signed in yet: the destination waits for the sign-in.
        _navigation.value = result
    }

    /** Chats, at its list (a share from another app waits there for a conversation). */
    fun showChats() {
        _navigation.value = RouteResult.Open(server = null, destination = Destination.ThreadsList, backStack = listOf(Destination.ThreadsList))
    }

    fun consumeNavigation() {
        _navigation.value = null
    }

    /** An invitation (S13a): the join screen of the workspace its link names. */
    private fun join(server: ServerOrigin, invite: Destination.Join) {
        enterOnboarding()
        _signIn.value?.startJoin(server, invite.token)
    }

    /** The confirm screen's Connect: a known server becomes current, else its sign-in opens. */
    fun confirmSwitch() {
        val confirm = _state.value.confirm ?: return
        _state.update { it.copy(confirm = null) }
        val target = confirm.target
        val invite = confirm.then?.destination as? Destination.Join
        if (invite != null) {
            join(target, invite)
            return
        }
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

        /** How long an unanswered lock prompt still counts as up (a device credential takes a while). */
        const val AUTH_PROMPT_MAX_MS: Long = 120_000

        /** The most settle keys one badge sync carries (the server takes up to 200). */
        const val SETTLE_KEYS_MAX = 100

        /** How long Home stays on screen before the notification prompt may come. */
        const val PUSH_PROMPT_CALM_MS: Long = 1_500
    }
}

