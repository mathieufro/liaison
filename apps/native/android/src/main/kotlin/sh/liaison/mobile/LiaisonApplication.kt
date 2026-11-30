// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile

import android.app.Application
import android.os.Build
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import sh.liaison.core.cache.AndroidCacheDriverFactory
import sh.liaison.core.cache.LiaisonCache
import sh.liaison.core.log.NoopLogger
import sh.liaison.mobile.bugreport.RecentLogs
import sh.liaison.core.platform.AndroidSecureStore
import sh.liaison.core.platform.ClientInfo
import sh.liaison.core.platform.ClientPlatform
import sh.liaison.core.cloud.ControlCloudSignIn
import sh.liaison.core.server.ServerConnection
import sh.liaison.core.server.ServerRegistry
import androidx.core.app.NotificationManagerCompat
import sh.liaison.mobile.app.AppEnvironment
import sh.liaison.mobile.app.AppPush
import sh.liaison.mobile.threads.AttachmentStore
import sh.liaison.mobile.push.FirebasePush
import sh.liaison.mobile.push.PrefsPushPromptMemory
import sh.liaison.mobile.push.PushNotifier
import sh.liaison.mobile.push.PushReceipts
import sh.liaison.core.push.PushRegistrar
import sh.liaison.mobile.push.PushTokenSource
import sh.liaison.mobile.app.AppModel
import sh.liaison.mobile.platform.AndroidConnectivity
import sh.liaison.mobile.platform.PrefsAppLockSettings
import sh.liaison.mobile.signin.AndroidDeviceAttestation
import sh.liaison.core.platform.platformHttpEngine
import sh.liaison.core.server.ServerOrigin
import sh.liaison.mobile.push.AndroidPushNotices
import sh.liaison.mobile.signin.ControlCloudSignup
import sh.liaison.mobile.signin.CustomTabHumanCheck
import sh.liaison.mobile.signin.PlayIntegrityTokens
import sh.liaison.mobile.signin.integrityFor
import sh.liaison.mobile.signin.SignupMemory
import sh.liaison.mobile.signin.installId

/**
 * The process: one secure store, one cache, one [AppModel] for the life of the app
 * (app scoped, so the process lifecycle reaches it), and the foreground and
 * background signals that open and close the realtime socket (S16). Open only for the
 * `benchmark` build's seeded stand-in (src/benchmark, the performance budget harness).
 */
open class LiaisonApplication : Application() {
    @Volatile private var model: AppModel? = null
    private var pushTokens: PushTokenSource? = null

    /** The model when the app already built it (a push may wake the process without it). */
    val existingModel: AppModel? get() = model

    /** The one secure store of the process (sessions, the server list, the signup). */
    val secureStore: AndroidSecureStore by lazy { AndroidSecureStore(this) }

    /**
     * Whether this device holds a session for a push's [server] (P2A-9): the model's
     * registry when it runs, else the saved list. A signed-out server's push is dropped.
     */
    fun holdsSession(server: String): Boolean {
        model?.let { return it.holdsSession(server) }
        val origin = ServerOrigin.parse(server, BuildConfig.DEBUG) ?: return false
        return ServerRegistry(secureStore).contains(origin)
    }

    /**
     * The push service's receipts (P2A-1): each server's registrar built on its own, from
     * the saved credential, so a push that wakes the process posts without the app's model.
     */
    val pushReceipts: PushReceipts by lazy {
        val client = ClientInfo(ClientPlatform.ANDROID, BuildConfig.VERSION_NAME)
        PushReceipts(
            store = secureStore,
            registrarFor = { origin -> PushRegistrar(ServerConnection(origin, client, secureStore, NoopLogger).api, secureStore, ClientPlatform.ANDROID, null) },
            allowEmulatorHost = BuildConfig.DEBUG,
        )
    }

    /** Built by the first activity; the lifecycle signals reach it once it exists. */
    val appModel: AppModel
        get() = model ?: AppModel(buildEnvironment()).also { model = it }

    override fun onCreate() {
        super.onCreate()
        pushTokens = FirebasePush.start(this)
        PushNotifier(this).ensureChannels()
        ProcessLifecycleOwner.get().lifecycle.addObserver(
            object : DefaultLifecycleObserver {
                override fun onStart(owner: LifecycleOwner) {
                    model?.onForeground()
                }

                override fun onStop(owner: LifecycleOwner) {
                    model?.onBackground()
                }
            },
        )
    }

    protected open fun buildEnvironment(): AppEnvironment {
        val store = secureStore
        val cache = LiaisonCache(AndroidCacheDriverFactory(this).create())
        val client = ClientInfo(ClientPlatform.ANDROID, BuildConfig.VERSION_NAME)
        // One proof source for the Cloud code and signup sends (S12, S13).
        val integrity = integrityFor(BuildConfig.CLOUD_PROJECT_NUMBER) { PlayIntegrityTokens(this, it) }
        val humanCheck = CustomTabHumanCheck(BuildConfig.CLOUD_SITE)
        return AppEnvironment(
            registry = ServerRegistry(store),
            // The app's recent lines per server, redacted, for a bug report the user reads before sending.
            connectionFor = { origin -> ServerConnection(origin, client, store, RecentLogs.forServer(origin.origin), cache) },
            connectivity = AndroidConnectivity(this),
            cloudSignIn = ControlCloudSignIn(
                engine = platformHttpEngine(),
                site = BuildConfig.CLOUD_SITE,
                platform = ClientPlatform.ANDROID,
                attestation = AndroidDeviceAttestation(integrity, humanCheck),
                deviceId = { installId(store) },
            ),
            cloudSignup = ControlCloudSignup(
                engine = platformHttpEngine(),
                site = BuildConfig.CLOUD_SITE,
                integrity = integrity,
                humanCheck = humanCheck,
                installId = { installId(store) },
            ),
            signupMemory = SignupMemory.Stored(store),
            appLock = PrefsAppLockSettings(this),
            secureStore = store,
            cache = cache,
            cacheDispatcher = Dispatchers.IO,
            attachments = AttachmentStore.of(this),
            // Debug builds only: a release build never trusts a spoofable device string (P2A-14).
            allowEmulatorHost = BuildConfig.DEBUG,
            locale = { Locale.getDefault().language },
            push = AppPush(
                tokens = pushTokens,
                promptMemory = PrefsPushPromptMemory(this),
                notificationsAllowed = { NotificationManagerCompat.from(this).areNotificationsEnabled() },
                sdk = Build.VERSION.SDK_INT,
            ),
            notices = AndroidPushNotices(this),
            monotonic = sh.liaison.mobile.agent.AndroidMonotonicClock(this),
            decisionWindowMs = { sh.liaison.mobile.agent.accessibleDecisionWindowMs(this) },
        )
    }
}
