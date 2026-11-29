// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile

import android.content.Intent
import android.os.Bundle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.fragment.app.FragmentActivity
import sh.liaison.mobile.platform.AndroidAppPlatform

/**
 * The single activity: edge to edge, predictive back (manifest), the app's one model.
 * A FragmentActivity because BiometricPrompt (the app lock) needs one. Links (`liaison://`)
 * and notification taps (the FCM data map as extras) go to the core router.
 */
class MainActivity : FragmentActivity() {
    private val app get() = (application as LiaisonApplication).appModel

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val platform = AndroidAppPlatform(this, BuildConfig.VERSION_NAME)
        setContent { LiaisonApp(app, platform) }
        if (savedInstanceState == null) route(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        route(intent)
    }

    private fun route(intent: Intent?) {
        intent ?: return
        val link = intent.dataString
        if (intent.action == Intent.ACTION_VIEW && link != null) {
            app.handleLink(link)
            return
        }
        pushPayload(intent)?.let(app::handlePush)
    }

    companion object {
        /** The data key every Liaison push carries (core Router.routePush). */
        private const val PUSH_DEEP_LINK = "deepLink"

        /** The FCM data a notification tap carries as extras (PushNotifier.tapIntent), or null. */
        fun pushPayload(intent: Intent): Map<String, String>? {
            val extras = intent.extras ?: return null
            if (!extras.containsKey(PUSH_DEEP_LINK)) return null
            return extras.keySet().mapNotNull { key -> extras.getString(key)?.let { key to it } }.toMap()
        }
    }
}
