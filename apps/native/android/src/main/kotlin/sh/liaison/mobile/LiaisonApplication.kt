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
import sh.liaison.core.platform.AndroidSecureStore
import sh.liaison.core.platform.ClientInfo
import sh.liaison.core.platform.ClientPlatform
import sh.liaison.core.server.ServerConnection
import sh.liaison.core.server.ServerRegistry
import androidx.core.app.NotificationManagerCompat
import sh.liaison.mobile.app.AppEnvironment
import sh.liaison.mobile.app.AppPush
import sh.liaison.mobile.push.FirebasePush
import sh.liaison.mobile.push.PrefsPushPromptMemory
import sh.liaison.mobile.push.PushNotifier
import sh.liaison.mobile.push.PushTokenSource
import sh.liaison.mobile.app.AppModel
import sh.liaison.mobile.platform.AndroidConnectivity
import sh.liaison.mobile.platform.PrefsAppLockSettings
import sh.liaison.mobile.signin.UnavailableCloudSignIn
import sh.liaison.mobile.signin.UnavailableCloudSignup

/**
 * The process: one secure store, one cache, one [AppModel] for the life of the app
 * (app scoped, so the process lifecycle reaches it), and the foreground and
 * background signals that open and close the realtime socket (S16).
 */
class LiaisonApplication : Application() {
    @Volatile private var model: AppModel? = null
    private var pushTokens: PushTokenSource? = null

    /** The model when the app already built it (a push may wake the process without it). */
    val existingModel: AppModel? get() = model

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

    private fun buildEnvironment(): AppEnvironment {
        val store = AndroidSecureStore(this)
        val cache = LiaisonCache(AndroidCacheDriverFactory(this).create())
        val client = ClientInfo(ClientPlatform.ANDROID, BuildConfig.VERSION_NAME)
        return AppEnvironment(
            registry = ServerRegistry(store),
            connectionFor = { origin -> ServerConnection(origin, client, store, NoopLogger, cache) },
            connectivity = AndroidConnectivity(this),
            cloudSignIn = UnavailableCloudSignIn,
            cloudSignup = UnavailableCloudSignup,
            appLock = PrefsAppLockSettings(this),
            secureStore = store,
            cache = cache,
            cacheDispatcher = Dispatchers.IO,
            allowEmulatorHost = BuildConfig.DEBUG || Build.FINGERPRINT.contains("generic"),
            locale = { Locale.getDefault().language },
            push = AppPush(
                tokens = pushTokens,
                promptMemory = PrefsPushPromptMemory(this),
                notificationsAllowed = { NotificationManagerCompat.from(this).areNotificationsEnabled() },
                sdk = Build.VERSION.SDK_INT,
            ),
        )
    }
}
