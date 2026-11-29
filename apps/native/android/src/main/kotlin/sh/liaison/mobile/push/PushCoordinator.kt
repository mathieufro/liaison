// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.push

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import sh.liaison.core.api.ApiError
import sh.liaison.core.platform.ClientPlatform
import sh.liaison.core.platform.SecureStore
import sh.liaison.core.push.PushRegistrar
import sh.liaison.core.push.UnregisterOutcome
import sh.liaison.core.server.ServerConnection
import sh.liaison.core.server.ServerOrigin

/** This device's FCM token; null when the build has no Firebase (push off) or FCM fails. */
interface PushTokenSource {
    suspend fun token(): String?
}

/**
 * Keeps this device registered for push on every server it is signed in to (spec S18,
 * core [PushRegistrar], app "native", platform android): on launch, sign-in, a new FCM
 * token, and when notifications get allowed; registration waits while notifications are
 * off (nothing could be shown). After a local sign-out it unregisters with the receipt
 * credential, and a pending unregister is retried on the next launch. All work runs on
 * [scope] (the model's), so the registrars are touched from one thread only.
 */
class PushCoordinator(
    private val tokens: PushTokenSource?,
    private val store: SecureStore,
    private val scope: CoroutineScope,
    private val connection: (ServerOrigin) -> ServerConnection,
    private val signedInServers: () -> List<ServerOrigin>,
    private val notificationsAllowed: () -> Boolean,
) {
    private val registrars = mutableMapOf<ServerOrigin, PushRegistrar>()

    /** Push is built in (a google-services.json was given to the build). */
    val available: Boolean get() = tokens != null

    fun registrar(server: ServerOrigin): PushRegistrar =
        registrars.getOrPut(server) { PushRegistrar(connection(server).api, store, ClientPlatform.ANDROID, null) }

    /** Registers the current token on every signed-in server. */
    fun registerAll(): Job = scope.launch {
        if (tokens == null || !notificationsAllowed()) return@launch
        val token = tokens.token() ?: return@launch
        registerEverywhere(token, refresh = false)
    }

    /** FCM issued a new token ([LiaisonMessagingService.onNewToken]). */
    fun onNewToken(token: String): Job = scope.launch {
        if (!notificationsAllowed()) return@launch
        registerEverywhere(token, refresh = true)
    }

    private suspend fun registerEverywhere(token: String, refresh: Boolean) {
        val servers = signedInServers()
        val multiServer = servers.size > 1
        for (server in servers) {
            try {
                val registrar = registrar(server)
                if (refresh) registrar.onTokenRefresh(token, multiServer) else registrar.register(token, multiServer)
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                // Offline or refused: the next launch, foreground or token refresh tries again.
            }
        }
    }

    /** The push row id to hand `logout(deviceId)` so the server drops it with the session. */
    suspend fun deviceId(server: ServerOrigin): String? = registrar(server).registration()?.takeIf { !it.orphaned }?.id

    /** After the user signed out of [server] on this device. */
    suspend fun afterSignOut(server: ServerOrigin): UnregisterOutcome = registrar(server).unregisterAfterSignOut()

    /** Launch: unregisters left pending by an offline sign-out on [servers]. */
    fun retryPending(servers: List<ServerOrigin>): Job = scope.launch {
        for (server in servers) registrar(server).retryPendingUnregister()
    }
}
