// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile

import android.content.Intent
import android.os.Bundle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import sh.liaison.mobile.appsettings.SecretClipboard
import sh.liaison.mobile.platform.AndroidAppPlatform
import sh.liaison.mobile.platform.applyLockPrivacy
import sh.liaison.mobile.push.PushTaps
import sh.liaison.mobile.platform.BrowserPages
import sh.liaison.mobile.signin.ChallengeReturns
import sh.liaison.mobile.threads.SharedInbox

/**
 * The single activity: edge to edge, predictive back (manifest), the app's one model.
 * A FragmentActivity because BiometricPrompt (the app lock) needs one. Links (`liaison://`,
 * Cloud https links) go to the core router; a spam check's return (`liaison://challenge`)
 * to [ChallengeReturns]; a share from another app to [SharedInbox]. Notification taps arrive only through the non-exported
 * PushTapActivity, in memory ([PushTaps]): this exported activity never takes a push from
 * the intent that started it (P2A-8).
 */
class MainActivity : FragmentActivity() {
    private val app get() = (application as LiaisonApplication).appModel

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        ChallengeReturns.attach(this)
        val platform = AndroidAppPlatform(this, BuildConfig.VERSION_NAME)
        val model = app
        applyLockPrivacy(this, model.state.value.appLockEnabled)
        lifecycleScope.launch {
            model.state.map { it.appLockEnabled }.distinctUntilChanged().collect { applyLockPrivacy(this@MainActivity, it) }
        }
        setContent { LiaisonApp(model, platform) }
        if (savedInstanceState == null) route(intent) else takePushTap()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        route(intent)
    }

    override fun onPause() {
        super.onPause()
        ChallengeReturns.hostPaused()
    }

    override fun onResume() {
        super.onResume()
        ChallengeReturns.hostResumed()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        // A copied secret that expired while the app was in the background (its clipboard unreadable then).
        if (hasFocus) SecretClipboard.clearIfExpired(this)
    }

    override fun onDestroy() {
        // A lock prompt does not answer a destroyed activity: it no longer holds the lock off.
        app.authenticationEnded()
        ChallengeReturns.detach(this)
        super.onDestroy()
    }

    private fun route(intent: Intent?) {
        if (intent != null && SharedInbox.isShare(intent)) {
            // Read now: the sender's grant ends with this intent. Then Chats, to pick where it goes.
            lifecycleScope.launch {
                SharedInbox.offer(SharedInbox.read(this@MainActivity, intent))
                if (SharedInbox.pending.value != null) app.showChats()
            }
            return
        }
        val link = intent?.dataString
        if (intent?.action == Intent.ACTION_VIEW && link != null) {
            if (ChallengeReturns.isChallenge(link)) {
                ChallengeReturns.deliver(link)
            } else if (!app.handleLink(link) && link.startsWith("https://", ignoreCase = true)) {
                // A workspace page the app does not open (sign-in, payment, an API link): before
                // Android 15 the app link filter cannot leave it out, so it goes to the browser.
                BrowserPages.open(this, link)
            }
        }
        takePushTap()
    }

    private fun takePushTap() {
        PushTaps.take()?.let(app::handlePush)
    }
}
