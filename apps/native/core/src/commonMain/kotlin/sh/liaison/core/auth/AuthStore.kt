// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.auth

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import sh.liaison.core.api.ApiError
import sh.liaison.core.log.LogLevel
import sh.liaison.core.log.Logger
import sh.liaison.core.log.NoopLogger
import sh.liaison.core.server.ServerOrigin
import sh.liaison.core.platform.SecureStore

/** Why a server has no session on this device. */
enum class SignOutReason {
    /** Nothing was ever stored for this server. */
    NOT_SIGNED_IN,

    /** The user signed out (logout). */
    USER,

    /** The server refused the refresh token: expired, revoked, or reuse detected. */
    SESSION_ENDED,

    /** The user deleted their account (and maybe the workspace) from this device. */
    ACCOUNT_DELETED,
}

sealed interface AuthState {
    data object SignedIn : AuthState

    data class SignedOut(val reason: SignOutReason) : AuthState
}

/** What the refresh route answered, as far as the session is concerned. */
sealed interface RefreshOutcome {
    data class Rotated(val accessToken: String, val refreshToken: String?) : RefreshOutcome

    /** 401: the presented refresh token is not (or no longer) good. */
    data object Rejected : RefreshOutcome

    /**
     * 409 `REFRESH_RACE` (A11): the presented token was rotated under 30 s ago and the
     * answer carrying its successor never arrived (or another call is rotating it). The
     * session is alive: present the same token again after a pause, and the server answers
     * the rotation it kept for this client (its lost-response reissue).
     */
    data object Race : RefreshOutcome
}

/** Presents one refresh token to the server. Other failures (offline, 5xx, 426) throw. */
fun interface Refresher {
    suspend fun refresh(refreshToken: String, traceId: String): RefreshOutcome
}

/**
 * One server's session on this device (S11, Components). The refresh token lives in the
 * [SecureStore] under [storageKey], the access token in memory only.
 *
 * Refresh is single flight: one [Mutex] per server, and a caller whose access token was
 * rejected refreshes only when that token is still the current one (else someone already
 * refreshed and it gets the new token). In process only: on iOS the app is the only
 * refresher (the notification extension never refreshes) and Android runs one process
 * (P1R-5).
 *
 * A started rotation always lands (P1C-2): the refresh call and the write of its successor
 * run NonCancellable inside the mutex, so a caller that goes away (a screen left, a task
 * cancelled) after the server rotated never leaves the spent token stored.
 *
 * Refresh race (P1R-4 as amended by A11): the token presented is always re-read from the
 * store, never a cached copy. A 409 REFRESH_RACE is not an ended session: the store waits
 * (backoff [RACE_BACKOFF_MS], at most 35 s in all, past the server's 30 s race window) and
 * presents the same stored token again, which reaches the server's lost-response reissue;
 * a race is never a sign-out. On a 401 the store is read again: when it now holds a
 * different token (another writer rotated meanwhile), that one is tried once; otherwise,
 * or when that one is refused too, this server is signed out.
 */
class AuthStore(
    val server: ServerOrigin,
    private val store: SecureStore,
    private val logger: Logger = NoopLogger,
    /** Where [SecureStore] calls run (they may block). */
    private val io: CoroutineDispatcher = Dispatchers.Default,
) {
    private val mutex = Mutex()
    private var accessToken: String? = null
    private val json = Json { ignoreUnknownKeys = true }
    private val sessionEndListeners = MutableStateFlow<List<suspend (SignOutReason) -> Unit>>(emptyList())

    private val _state = MutableStateFlow<AuthState>(
        if (store.get(storageKey) != null) AuthState.SignedIn else AuthState.SignedOut(SignOutReason.NOT_SIGNED_IN),
    )

    val state: StateFlow<AuthState> = _state.asStateFlow()

    /** The [SecureStore] key of this server's refresh token. */
    val storageKey: String get() = storageKeyFor(server)

    val isSignedIn: Boolean get() = _state.value == AuthState.SignedIn

    /**
     * Runs [listener] whenever this server's session ends on this device, whatever the
     * reason (logout, refresh refused, reuse revoked): the per-user state (cache rows,
     * realtime cursor, live agent turns) goes with it. Called under the store's lock: a
     * listener never calls back into this store.
     */
    internal fun onSessionEnded(listener: suspend (SignOutReason) -> Unit) {
        sessionEndListeners.update { it + listener }
    }

    /** Stores a fresh session (a sign-in). */
    suspend fun saveSession(accessToken: String, refreshToken: String) {
        mutex.withLock {
            withContext(NonCancellable) { writeRefreshToken(refreshToken) }
            this.accessToken = accessToken
            _state.value = AuthState.SignedIn
        }
    }

    /** The stored refresh token, read from the store. */
    suspend fun storedRefreshToken(): String? = readRefreshToken()

    /** Forgets this server's tokens on this device. */
    suspend fun signOutLocally(reason: SignOutReason) {
        withContext(NonCancellable) { mutex.withLock { clearLocked(reason) } }
    }

    /**
     * Ends the session (logout, P1C-3): under the same lock as refresh, so the token
     * [present] gets is the live one, never one a refresh in flight is about to spend. The
     * local tokens go whatever [present] did (it throwing included, cancellation too).
     */
    internal suspend fun endSession(present: suspend (refreshToken: String?) -> Unit) {
        withContext(NonCancellable) {
            mutex.withLock {
                try {
                    present(readRefreshToken())
                } finally {
                    clearLocked(SignOutReason.USER)
                }
            }
        }
    }

    /** The current access token, refreshing first when there is none in memory. */
    internal suspend fun accessToken(refresher: Refresher, traceId: String): String =
        mutex.withLock { accessToken } ?: refreshAfterRejected(null, refresher, traceId)

    /** The access token in memory now (null: none yet), for a forced refresh. */
    internal suspend fun currentAccessToken(): String? = mutex.withLock { accessToken }

    /**
     * A new access token after [rejected] got a 401 (null: there was none). Throws
     * [ApiError.SignedOut] when the session ended, [ApiError.Http] 409 when the race did not
     * settle within its budget (the session is kept).
     */
    internal suspend fun refreshAfterRejected(rejected: String?, refresher: Refresher, traceId: String): String =
        mutex.withLock {
            val current = accessToken
            if (current != null && current != rejected) return@withLock current
            accessToken = null
            var presented = readRefreshToken() ?: run {
                withContext(NonCancellable) { clearLocked(SignOutReason.NOT_SIGNED_IN) }
                throw ApiError.SignedOut(traceId)
            }
            var retriedWithReplacement = false
            var raceRetry = 0
            while (true) {
                // P1C-2: once presented, the rotation and the write of its successor finish
                // even when the caller is cancelled meanwhile.
                val outcome = withContext(NonCancellable) {
                    val answer = refresher.refresh(presented, traceId)
                    if (answer is RefreshOutcome.Rotated) {
                        val next = answer.refreshToken
                        if (next == null) {
                            // The server rotated (the presented token is spent) but kept the
                            // successor in a cookie: it has no native mode. Nothing to keep.
                            clearLocked(SignOutReason.SESSION_ENDED)
                            throw ApiError.ServerUpdateRequired("The server returned no refresh token to a native client", traceId)
                        }
                        writeRefreshToken(next)
                        accessToken = answer.accessToken
                        _state.value = AuthState.SignedIn
                    }
                    answer
                }
                when (outcome) {
                    is RefreshOutcome.Rotated -> {
                        logger.log(LogLevel.INFO, "auth: refreshed ${server.host}", traceId)
                        return@withLock outcome.accessToken
                    }
                    RefreshOutcome.Race -> {
                        val wait = RACE_BACKOFF_MS.getOrNull(raceRetry)
                            ?: throw ApiError.Http(409, REFRESH_RACE_CODE, "The session refresh did not settle", traceId)
                        raceRetry++
                        logger.log(LogLevel.INFO, "auth: refresh race on ${server.host}; retrying in $wait ms", traceId)
                        delay(wait)
                        // Same token, unless another writer stored a newer one meanwhile.
                        presented = readRefreshToken() ?: presented
                    }
                    RefreshOutcome.Rejected -> {
                        val stored = readRefreshToken()
                        if (!retriedWithReplacement && stored != null && stored != presented) {
                            logger.log(LogLevel.INFO, "auth: refresh refused, the store holds a newer token; retrying once", traceId)
                            retriedWithReplacement = true
                            presented = stored
                            continue
                        }
                        logger.log(LogLevel.WARN, "auth: refresh refused; signing ${server.host} out", traceId)
                        withContext(NonCancellable) { clearLocked(SignOutReason.SESSION_ENDED) }
                        throw ApiError.SignedOut(traceId)
                    }
                }
            }
            @Suppress("UNREACHABLE_CODE")
            error("unreachable")
        }

    private suspend fun clearLocked(reason: SignOutReason) {
        val hadSession = accessToken != null || _state.value == AuthState.SignedIn
        accessToken = null
        withContext(io) { store.remove(storageKey) }
        // Already signed out with no session to clear: keep the first reason. A call in flight
        // when the server ended the session clears again (no refresh token left); replacing
        // SESSION_ENDED with NOT_SIGNED_IN would hide the end from a watcher that reads the
        // state a moment late (a StateFlow keeps only the latest value).
        val current = _state.value
        _state.value = if (!hadSession && current is AuthState.SignedOut) current else AuthState.SignedOut(reason)
        if (hadSession) {
            for (listener in sessionEndListeners.value) {
                try {
                    listener(reason)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    logger.log(LogLevel.WARN, "auth: a session-end cleanup failed (${e::class.simpleName})", null)
                }
            }
        }
    }

    private suspend fun readRefreshToken(): String? =
        withContext(io) { store.get(storageKey) }?.let {
            runCatching { json.decodeFromString(StoredSession.serializer(), it).refreshToken }.getOrNull()
        }

    private suspend fun writeRefreshToken(token: String) {
        withContext(io) { store.set(storageKey, json.encodeToString(StoredSession.serializer(), StoredSession(token))) }
    }

    @Serializable
    private data class StoredSession(val refreshToken: String)

    companion object {
        /** The error code of a refresh race (409, A11). */
        const val REFRESH_RACE_CODE: String = "REFRESH_RACE"

        /**
         * The pauses between presentations of a token the server answered with a race: 35 s
         * in all, past the server's 30 s race window, after which it reissues.
         */
        val RACE_BACKOFF_MS: List<Long> = listOf(1_000, 2_000, 4_000, 8_000, 8_000, 8_000, 4_000)

        fun storageKeyFor(server: ServerOrigin): String = "liaison.native.session@${server.origin}"
    }
}
