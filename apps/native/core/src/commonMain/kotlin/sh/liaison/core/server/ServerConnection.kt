// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.server

import io.ktor.client.engine.HttpClientEngine
import kotlin.coroutines.cancellation.CancellationException
import kotlin.random.Random
import kotlin.time.ExperimentalTime
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.getAndUpdate
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.api.RetryPolicy
import sh.liaison.core.auth.AuthStore
import sh.liaison.core.auth.SignIn
import sh.liaison.core.cache.CacheInvalidator
import sh.liaison.core.cache.LiaisonCache
import sh.liaison.core.contract.GetOwnProfileData
import sh.liaison.core.log.Logger
import sh.liaison.core.log.NoopLogger
import sh.liaison.core.log.TraceId
import sh.liaison.core.platform.ClientInfo
import sh.liaison.core.platform.SecureStore
import sh.liaison.core.platform.platformHttpEngine
import sh.liaison.core.realtime.AgentStreamReducer
import sh.liaison.core.realtime.ApiTicketSource
import sh.liaison.core.realtime.Clock
import sh.liaison.core.realtime.Connectivity
import sh.liaison.core.realtime.InMemoryCursorStore
import sh.liaison.core.realtime.RealtimeClient
import sh.liaison.core.realtime.RealtimePresence
import sh.liaison.core.realtime.RealtimeSession
import sh.liaison.core.realtime.StreamStateSource
import sh.liaison.core.realtime.WsTransport

/**
 * Everything the app holds for one server: its session, its typed client, its sign-in
 * flows, and the per-user state built on them (P1C-4, P1C-6).
 *
 * Whose data it is: [loadProfile] (after sign-in, and at launch) names the signed-in user
 * and binds [sessionScope]; the cache rows, the realtime cursor and the live agent turns
 * are kept under that scope. Binding a different user (an account switch) drops every
 * other account's rows on this server, and when the session ends for any reason (logout,
 * refresh refused, reuse revoked) the server's per-user rows, cursors and live turns go.
 */
class ServerConnection(
    val origin: ServerOrigin,
    client: ClientInfo,
    store: SecureStore,
    logger: Logger = NoopLogger,
    engine: HttpClientEngine = platformHttpEngine(),
    retryPolicy: RetryPolicy = RetryPolicy(),
    /** The device's offline cache, shared by every server (null: nothing is cached). */
    val cache: LiaisonCache? = null,
    /** Where the cache's (blocking) SQLite calls run. */
    private val cacheDispatcher: CoroutineDispatcher = Dispatchers.Default,
) {
    /** For Swift: the platform engine and the default retry policy. */
    constructor(origin: ServerOrigin, client: ClientInfo, store: SecureStore, logger: Logger) :
        this(origin, client, store, logger, platformHttpEngine(), RetryPolicy())

    /** For Swift and Android: with the device's cache. */
    constructor(origin: ServerOrigin, client: ClientInfo, store: SecureStore, logger: Logger, cache: LiaisonCache) :
        this(origin, client, store, logger, platformHttpEngine(), RetryPolicy(), cache)

    val auth: AuthStore = AuthStore(origin, store, logger)
    val api: LiaisonApi = LiaisonApi(origin, client, auth, logger, engine, retryPolicy)
    val signIn: SignIn = SignIn(api, auth)

    private val bound = MutableStateFlow<SessionScope?>(null)
    private val realtimeSessions = MutableStateFlow<List<RealtimeSession>>(emptyList())

    /** The signed-in user on this server, once [loadProfile] named them; null when signed out. */
    val sessionScope: StateFlow<SessionScope?> = bound.asStateFlow()

    init {
        auth.onSessionEnded { endUserState() }
    }

    /**
     * The signed-in user's profile, which binds [sessionScope] to them (and caches it).
     * Call it after sign-in and at launch, before [openRealtime].
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun loadProfile(traceId: String = TraceId.next()): GetOwnProfileData {
        val profile = api.getOwnProfile(traceId)
        bind(SessionScope(origin, profile.orgId, profile.id))
        cache?.let { c -> withContext(cacheDispatcher) { c.putProfile(origin, profile) } }
        return profile
    }

    /**
     * [scope]'s user is the one signed in here now. Another user bound before (an account
     * switch, also across launches: the cache keeps only [scope]'s rows on this server)
     * loses their rows, cursor and live turns.
     */
    suspend fun bind(scope: SessionScope) {
        require(scope.server == origin) { "A scope of ${scope.server} bound to $origin" }
        val previous = bound.getAndUpdate { scope }
        if (previous != null && previous != scope) endRealtime { it.sessionScope != scope }
        cache?.let { c -> withContext(cacheDispatcher) { c.keepOnly(scope) } }
    }

    /**
     * The realtime socket, agent stream reducer and cache invalidator of the bound user
     * ([loadProfile] first, else [ApiError.SignedOut]). [scope] must run on one confined
     * dispatcher (Main, or a single-thread one). [transport] defaults to the server's
     * WebSocket over the platform engine with the native headers.
     */
    @Throws(ApiError::class)
    fun openRealtime(
        connectivity: Connectivity,
        scope: CoroutineScope,
        presence: RealtimePresence = RealtimePresence(),
        clock: Clock = SystemClock,
        random: Random = Random.Default,
        transport: WsTransport = api.webSocketTransport(),
    ): RealtimeSession {
        val sessionScope = bound.value ?: throw ApiError.SignedOut(null)
        val reducer = AgentStreamReducer(
            StreamStateSource { threadId -> api.getAgentStreamState(threadId) as? JsonObject },
            scope,
            clock,
        )
        val cursors = cache?.cursors ?: InMemoryCursorStore()
        val session = RealtimeSession(
            sessionScope = sessionScope,
            scope = scope,
            agentStreams = reducer,
            clientFactory = { handler ->
                RealtimeClient(
                    wsBaseUrl = origin.wsOrigin,
                    tickets = ApiTicketSource(api),
                    transport = transport,
                    cursors = cursors,
                    cursorScope = { sessionScope.takeIf { bound.value == it } },
                    connectivity = connectivity,
                    scope = scope,
                    clock = clock,
                    random = random,
                    presence = presence,
                    handler = handler,
                )
            },
            invalidator = cache?.let { CacheInvalidator(it, sessionScope) },
            cacheDispatcher = cacheDispatcher,
            clock = clock,
        )
        realtimeSessions.update { it + session }
        return session
    }

    /** For Swift: the default presence, clock, random and transport. */
    @Throws(ApiError::class)
    fun openRealtime(connectivity: Connectivity, scope: CoroutineScope): RealtimeSession =
        openRealtime(connectivity, scope, RealtimePresence())

    /** The session ended: the server's per-user rows and cursors, and every live socket and turn, go. */
    private suspend fun endUserState() {
        bound.value = null
        endRealtime { true }
        cache?.let { c -> withContext(cacheDispatcher) { c.clearSessions(origin) } }
    }

    private fun endRealtime(which: (RealtimeSession) -> Boolean) {
        var ended: List<RealtimeSession> = emptyList()
        realtimeSessions.update { all ->
            ended = all.filter(which)
            all - ended.toSet()
        }
        ended.forEach { it.end() }
    }

    private object SystemClock : Clock {
        @OptIn(ExperimentalTime::class)
        override fun nowMs(): Long = kotlin.time.Clock.System.now().toEpochMilliseconds()
    }
}
