// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.push

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.DeletePushTokenRequest
import sh.liaison.core.contract.DeletePushTokenRequestPlatform
import sh.liaison.core.contract.PostNotificationReceiptRequest
import sh.liaison.core.contract.PostNotificationReceiptRequestOutcome
import sh.liaison.core.contract.PostNotificationReceiptRequestSurface
import sh.liaison.core.contract.RegisterPushTokenRequest
import sh.liaison.core.contract.RegisterPushTokenRequestApp
import sh.liaison.core.contract.RegisterPushTokenRequestEnvironment
import sh.liaison.core.log.LogLevel
import sh.liaison.core.log.Logger
import sh.liaison.core.log.NoopLogger
import sh.liaison.core.platform.ClientPlatform
import sh.liaison.core.platform.SecureStore
import sh.liaison.core.server.ServerOrigin

/** Which APNs host the build's tokens belong to (iOS only): an Xcode build is sandbox. */
enum class PushEnvironment(internal val wire: RegisterPushTokenRequestEnvironment) {
    SANDBOX(RegisterPushTokenRequestEnvironment.SANDBOX),
    PRODUCTION(RegisterPushTokenRequestEnvironment.PRODUCTION),
}

/** This device's registration on one server, kept in the [SecureStore]. */
@Serializable
data class PushRegistration(
    val id: String,
    /** Authorizes receipts and `POST /api/push/unregister` only, never a session (`lnr_...`). */
    val receiptCredential: String,
    val token: String,
    /** A local sign-out whose unregister did not reach the server yet. */
    val pendingUnregister: Boolean = false,
    /**
     * The server refused [receiptCredential] at unregister (P1C-11: a register whose answer
     * was lost rotated it). The server's row for [token] may still be there: the next
     * sign-in's [PushRegistrar.register] replaces it (same token) or deletes it by token.
     */
    val orphaned: Boolean = false,
)

enum class UnregisterOutcome {
    /** Nothing was registered from this device on this server. */
    NOTHING_REGISTERED,

    /** The server stopped pushes to this device (or already had: the same 204). */
    UNREGISTERED,

    /** The server could not be reached: kept, [PushRegistrar.retryPendingUnregister] retries. */
    PENDING,
}

/**
 * Registers this device's push token with one server and takes it back (spec S18,
 * grounding §4). [register] runs on sign-in and on every token refresh: `POST
 * /api/push/tokens {platform, token, environment, app:"native", multiServer}`; the answer's
 * receipt credential (rotated on every registration) is kept in the [SecureStore] under
 * [storageKey] for the receipt path (the iOS app hands it to its notification extension).
 * A token the OS replaced is deleted on the server once the new one is registered.
 *
 * After a local sign-out (no session left), [unregisterAfterSignOut] calls `POST
 * /api/push/unregister` with the receipt credential, so a signed-out device gets no push.
 * When the server ended the session itself (refresh refused, reuse revoked), it already
 * deleted the rows; the same call answers 204 and the local record goes.
 */
class PushRegistrar(
    private val api: LiaisonApi,
    private val store: SecureStore,
    private val platform: ClientPlatform,
    /** iOS: the build's APNs environment; Android: null. */
    private val environment: PushEnvironment?,
    private val logger: Logger = NoopLogger,
    private val io: CoroutineDispatcher = Dispatchers.Default,
) {
    /** For Swift and Android: the default logger and dispatcher. */
    constructor(api: LiaisonApi, store: SecureStore, platform: ClientPlatform, environment: PushEnvironment?) :
        this(api, store, platform, environment, NoopLogger, Dispatchers.Default)

    private val mutex = Mutex()
    private val json = Json { ignoreUnknownKeys = true }
    private val server: ServerOrigin get() = api.server

    val storageKey: String get() = storageKeyFor(server)

    /**
     * Registers [deviceToken] (sign-in, app start, token refresh). [multiServer]: the
     * device is signed in to more than one server, so the server prefixes its label.
     * Throws [ApiError.SignedOut] when this server has no session.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun register(deviceToken: String, multiServer: Boolean): PushRegistration =
        mutex.withLock {
            if (!api.auth.isSignedIn) throw ApiError.SignedOut(null)
            val previous = read()
            val answer = api.registerPushToken(
                RegisterPushTokenRequest(
                    app = RegisterPushTokenRequestApp.NATIVE,
                    environment = environment?.wire,
                    multiServer = multiServer,
                    platform = wirePlatform,
                    token = deviceToken,
                ),
            )
            // The server answers no credential for a voip token (rings write no receipts).
            // This registrar registers alert tokens, so a null keeps the credential already
            // held for this server rather than dropping the receipt path.
            val credential = answer.receiptCredential
                ?: previous?.receiptCredential
                ?: throw ApiError.Decode("push: the server answered no receipt credential", null, null)
            val registration = PushRegistration(answer.id, credential, deviceToken)
            write(registration)
            logger.log(LogLevel.INFO, "push: registered on ${server.host}", null)
            if (previous != null && previous.token != deviceToken) {
                // The OS replaced the token: the old row would only collect failed sends.
                try {
                    api.deletePushToken(DeletePushTokenRequest(wirePlatform, previous.token))
                } catch (e: ApiError) {
                    logger.log(LogLevel.INFO, "push: old token not deleted on ${server.host} (${e::class.simpleName})", e.traceId)
                }
            }
            registration
        }

    /** The OS issued a new token: registers it when signed in, else nothing (sign-in will). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun onTokenRefresh(deviceToken: String, multiServer: Boolean): PushRegistration? =
        if (api.auth.isSignedIn) register(deviceToken, multiServer) else null

    /** This server's registration on this device, if any. */
    suspend fun registration(): PushRegistration? = mutex.withLock { read() }

    /** The receipt credential the notification extension posts receipts with. */
    suspend fun receiptCredential(): String? = registration()?.takeIf { !it.orphaned }?.receiptCredential

    /**
     * Reports what became of push [notificationId] on this device (S18 receipts), with
     * this server's receipt credential: no session needed. Returns the outcome the server
     * keeps (the strongest so far), or null when this device holds no usable credential
     * for the server or the server has no delivery of it to this device (404). Other
     * failures throw: the caller may retry a receipt it could not deliver.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun postReceipt(
        notificationId: String,
        outcome: PostNotificationReceiptRequestOutcome,
        appState: String? = null,
        reason: String? = null,
        deviceId: String? = null,
    ): PostNotificationReceiptRequestOutcome? {
        val credential = receiptCredential() ?: return null
        return try {
            api.postNotificationReceipt(
                credential,
                PostNotificationReceiptRequest(
                    appState = appState,
                    deviceId = deviceId,
                    notificationId = notificationId,
                    outcome = outcome,
                    reason = reason,
                    surface = wireSurface,
                ),
            ).outcome
        } catch (e: ApiError.Http) {
            if (e.status == 404) null else throw e
        }
    }

    /**
     * Drops this server's registration on this device without calling the server: after
     * an account deletion the server deleted the push rows and the credential with it.
     */
    @Throws(CancellationException::class)
    suspend fun forget() {
        mutex.withLock { withContext(io) { store.remove(storageKey) } }
    }

    /**
     * After the user signed out of this server on this device: stops pushes with the
     * receipt credential (no session needed). Offline or a failing server keeps the
     * record as pending for [retryPendingUnregister]; any other answer ends it.
     */
    @Throws(CancellationException::class)
    suspend fun unregisterAfterSignOut(): UnregisterOutcome =
        mutex.withLock {
            val registration = read()?.takeIf { !it.orphaned } ?: return@withLock UnregisterOutcome.NOTHING_REGISTERED
            try {
                api.unregisterPushDevice(registration.receiptCredential)
            } catch (e: ApiError) {
                val transient =
                    e is ApiError.Offline || e is ApiError.RateLimited ||
                        (e is ApiError.Http && e.isServerError)
                if (transient) {
                    write(registration.copy(pendingUnregister = true))
                    logger.log(LogLevel.WARN, "push: unregister on ${server.host} pending (${e::class.simpleName})", e.traceId)
                    return@withLock UnregisterOutcome.PENDING
                }
                // A refused credential is one the server no longer holds; its row for this
                // token may still exist (a register whose answer was lost rotated it). Keep
                // the token so the next sign-in replaces or deletes that row (P1C-11).
                write(registration.copy(pendingUnregister = false, orphaned = true))
                logger.log(LogLevel.INFO, "push: unregister on ${server.host} refused (${e.message}); cleaning up at the next sign-in", e.traceId)
                return@withLock UnregisterOutcome.UNREGISTERED
            }
            withContext(io) { store.remove(storageKey) }
            logger.log(LogLevel.INFO, "push: unregistered on ${server.host}", null)
            UnregisterOutcome.UNREGISTERED
        }

    /** Retries an unregister a sign-out left pending (app start, connectivity back). */
    @Throws(CancellationException::class)
    suspend fun retryPendingUnregister(): UnregisterOutcome {
        val registration = registration()
        if (registration == null || !registration.pendingUnregister) return UnregisterOutcome.NOTHING_REGISTERED
        // Signed back in meanwhile: the next register rotates the credential instead.
        if (api.auth.isSignedIn) return UnregisterOutcome.NOTHING_REGISTERED
        return unregisterAfterSignOut()
    }

    private val wirePlatform: DeletePushTokenRequestPlatform
        get() = when (platform) {
            ClientPlatform.IOS -> DeletePushTokenRequestPlatform.IOS
            ClientPlatform.ANDROID -> DeletePushTokenRequestPlatform.ANDROID
        }

    private val wireSurface: PostNotificationReceiptRequestSurface
        get() = when (platform) {
            ClientPlatform.IOS -> PostNotificationReceiptRequestSurface.IOS
            ClientPlatform.ANDROID -> PostNotificationReceiptRequestSurface.ANDROID
        }

    private suspend fun read(): PushRegistration? =
        withContext(io) { store.get(storageKey) }?.let {
            runCatching { json.decodeFromString(PushRegistration.serializer(), it) }.getOrNull()
        }

    private suspend fun write(registration: PushRegistration) {
        withContext(io) { store.set(storageKey, json.encodeToString(PushRegistration.serializer(), registration)) }
    }

    companion object {
        fun storageKeyFor(server: ServerOrigin): String = "liaison.native.push@${server.origin}"
    }
}
