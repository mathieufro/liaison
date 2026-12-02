// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.app

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.flow.StateFlow
import sh.liaison.core.cache.LiaisonCache
import sh.liaison.core.platform.SecureStore
import sh.liaison.core.realtime.Connectivity
import sh.liaison.core.realtime.WsTransport
import sh.liaison.core.server.ServerConnection
import sh.liaison.core.server.ServerOrigin
import sh.liaison.core.server.ServerRegistry
import sh.liaison.mobile.signin.CloudSignIn
import sh.liaison.mobile.signin.CloudSignup
import sh.liaison.mobile.signin.SignupMemory
import sh.liaison.mobile.threads.AttachmentStore
import sh.liaison.mobile.push.PushPromptMemory
import sh.liaison.mobile.push.PushTokenSource

/** The device side of push (T2.10): the FCM token, the prompt memory, the OS switches. */
class AppPush(
    /** Null: the build has no Firebase (push off). */
    val tokens: PushTokenSource? = null,
    val promptMemory: PushPromptMemory = object : PushPromptMemory {
        override var asked: Boolean = false
    },
    /** The app may post notifications (permission granted, app switch on). */
    val notificationsAllowed: () -> Boolean = { true },
    /** The device's API level (the runtime permission exists from 33). */
    val sdk: Int = 33,
)

/**
 * The notifications a server left on this device: cleared when its session ends here
 * (P2A-9), and withdrawn once the server says their item is read or resolved (the
 * foreground badge sync, S18 rule 5).
 */
fun interface PushNotices {
    fun clear(server: ServerOrigin)

    /** The settle keys (`message/<id>`, …) of [server]'s notifications in the shade. */
    fun settleKeys(server: ServerOrigin): List<String> = emptyList()

    /** Removes [server]'s notifications whose settle key is in [settled]. */
    fun withdraw(server: ServerOrigin, settled: Set<String>) = Unit
}

/** Whether the app lock is on (a plain preference: it holds no secret). */
interface AppLockSettings {
    val enabled: StateFlow<Boolean>

    fun setEnabled(value: Boolean)
}

/**
 * Everything the [AppModel] reaches outside itself: the core objects for each server,
 * the device's network state, the Liaison Cloud interfaces and the app lock setting.
 * The app builds the real one ([sh.liaison.mobile.AppGraph]); tests pass fakes and a
 * MockEngine-backed [connectionFor].
 */
class AppEnvironment(
    val registry: ServerRegistry,
    /** A new connection for [ServerOrigin]; the model keeps one per server. */
    val connectionFor: (ServerOrigin) -> ServerConnection,
    val connectivity: Connectivity,
    val cloudSignIn: CloudSignIn,
    val cloudSignup: CloudSignup,
    val appLock: AppLockSettings,
    /** Where the signed-in user of each server is remembered between launches (ids only). */
    val secureStore: SecureStore,
    val cache: LiaisonCache?,
    /** Where blocking cache reads run. */
    val cacheDispatcher: CoroutineDispatcher,
    /** Debug or emulator builds: plain http to the emulator's host is allowed. */
    val allowEmulatorHost: Boolean = false,
    /** The device's language, for the Cloud mails (`en`, `fr`). */
    val locale: () -> String = { "en" },
    val push: AppPush = AppPush(),
    /** Clears a signed-out server's notifications and waiting tap. */
    val notices: PushNotices = PushNotices {},
    /** The signup this device started and has not finished (survives a restart). */
    val signupMemory: SignupMemory = SignupMemory.InMemory(),
    /** Opened attachments on disk, deleted with their server's session (null: none kept). */
    val attachments: AttachmentStore? = null,
    /** Add-on bundles and shown files on disk, per server (null: none kept). */
    val addons: AddonDiskState? = null,
    /** Tests only: the realtime socket; null is the server's own WebSocket. */
    val realtimeTransport: ((ServerConnection) -> WsTransport)? = null,
    /** Ages stored decisions across wall-clock changes (null: the wall clock alone). */
    val monotonic: sh.liaison.core.approvals.MonotonicClock? = null,
    /** The Undo window an accessibility setting asks for (null: the 8 s window). */
    val decisionWindowMs: (() -> Long)? = null,
    /** The phone's call (null: a build or test without the call engine). */
    val calls: sh.liaison.mobile.calls.CallsController? = null,
)

/** What add-on views keep on disk ([sh.liaison.mobile.apphost.AppHostFiles]). */
interface AddonDiskState {
    /** Sign-out of [origin]: its bundles and shown files go. */
    fun clearServer(origin: String)

    /** Server switch to [origin]: the other servers' bundles go. */
    fun keepOnly(origin: String)
}
