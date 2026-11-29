// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.server

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import sh.liaison.core.api.ApiError
import sh.liaison.core.realtime.Connectivity
import sh.liaison.core.realtime.RealtimeSession

/**
 * For Swift: one connection's realtime socket on the main thread. Swift cannot build a
 * Kotlin `CoroutineScope` or `StateFlow`, so this holds both: the device's network state
 * (the app feeds it from its path monitor) and the main-thread scope the session runs on.
 *
 * [open] when the app becomes active (it reuses the live session of the bound user, or
 * builds one after a sign-in or an account switch); [close] once the app has stayed in the
 * background. The session itself ends with the user's session (ServerConnection).
 */
class RealtimeHost(private val connection: ServerConnection) : Connectivity {
    private val onlineState = MutableStateFlow(true)
    private var scope: CoroutineScope? = null
    private var session: RealtimeSession? = null

    override val online: StateFlow<Boolean> = onlineState.asStateFlow()

    /** The device can (or cannot) reach the network; the cache and the socket follow. */
    fun setOnline(value: Boolean) {
        onlineState.value = value
        connection.cache?.setOnline(value)
    }

    /** Connects (or resumes) the bound user's socket; [ApiError.SignedOut] before a profile is loaded. */
    @Throws(ApiError::class)
    fun open(): RealtimeSession {
        val bound = connection.sessionScope.value
        val live = session
        if (live != null && live.sessionScope == bound) {
            live.onForeground()
            return live
        }
        close()
        val next = MainScope()
        scope = next
        val opened = connection.openRealtime(this, next)
        session = opened
        opened.connect()
        return opened
    }

    /** Drops the socket; [open] builds it again. */
    fun close() {
        session?.disconnect()
        session = null
        scope?.cancel()
        scope = null
    }

    /** Whether a socket is held (tests and the app's lifecycle logs). */
    val isOpen: Boolean get() = session != null
}
