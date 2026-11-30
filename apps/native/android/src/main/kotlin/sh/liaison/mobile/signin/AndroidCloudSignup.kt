// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.signin

import android.app.Activity
import android.content.Context
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import com.google.android.gms.tasks.Task
import com.google.android.play.core.integrity.IntegrityManagerFactory
import com.google.android.play.core.integrity.StandardIntegrityManager.PrepareIntegrityTokenRequest
import com.google.android.play.core.integrity.StandardIntegrityManager.StandardIntegrityTokenProvider
import com.google.android.play.core.integrity.StandardIntegrityManager.StandardIntegrityTokenRequest
import java.lang.ref.WeakReference
import java.security.MessageDigest
import java.security.SecureRandom
import kotlin.coroutines.resume
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import sh.liaison.core.platform.SecureStore

/** A Play services task as a suspend call; null when it failed or was cancelled. */
private suspend fun <T> Task<T>.awaitOrNull(): T? = suspendCancellableCoroutine { cont ->
    addOnSuccessListener { cont.resume(it) }
    addOnFailureListener { cont.resume(null) }
    addOnCanceledListener { cont.resume(null) }
}

/**
 * Play Integrity's standard API (S13): the provider is prepared once (it warms up in the
 * background) and asked per request with the payload's hash. Any failure (no Play
 * services, an uncertified device, a quota) answers null: the caller uses the spam check.
 */
class PlayIntegrityTokens(context: Context, private val cloudProjectNumber: Long) : IntegrityTokens {
    private val manager = IntegrityManagerFactory.createStandard(context.applicationContext)
    @Volatile private var provider: StandardIntegrityTokenProvider? = null

    private suspend fun provider(fresh: Boolean): StandardIntegrityTokenProvider? {
        if (!fresh) provider?.let { return it }
        val request = PrepareIntegrityTokenRequest.builder().setCloudProjectNumber(cloudProjectNumber).build()
        return manager.prepareIntegrityToken(request).awaitOrNull().also { provider = it }
    }

    override suspend fun token(requestHashHex: String): String? {
        for (fresh in listOf(false, true)) {
            val p = runCatching { provider(fresh) }.getOrNull() ?: continue
            val request = StandardIntegrityTokenRequest.builder().setRequestHash(requestHashHex).build()
            val token = runCatching { p.request(request).awaitOrNull()?.token() }.getOrNull()
            if (token != null) return token
        }
        return null
    }
}

/** No Play Integrity configured: every proof comes from the spam check. */
val NoIntegrity = IntegrityTokens { null }

/**
 * The proof source for a build: Play Integrity when the build names its Cloud project
 * (BuildConfig.CLOUD_PROJECT_NUMBER, from `liaison.cloudProjectNumber`), else [NoIntegrity].
 */
fun integrityFor(cloudProjectNumber: Long, playIntegrity: (Long) -> IntegrityTokens): IntegrityTokens =
    if (cloudProjectNumber > 0) playIntegrity(cloudProjectNumber) else NoIntegrity

/**
 * The Turnstile fallback (S13): the site's check page in a Custom Tab, which comes back
 * as `liaison://challenge?token=…&state=…` ([deliver], from MainActivity). Coming back to
 * the app without a token (the tab closed) ends the wait with null ([hostResumed]).
 *
 * The return is a custom-scheme link any app or page can send, so it is bound to the
 * check that is open (P2F-11): [begin] makes a random state that goes into the check URL,
 * the page echoes it, and [deliver] accepts only that state, once. Anything else is ignored.
 */
object ChallengeReturns {
    const val PREFIX = "liaison://challenge"

    private val random = SecureRandom()

    @Volatile private var host: WeakReference<Activity>? = null
    @Volatile private var pending: CompletableDeferred<String?>? = null
    @Volatile private var expectedState: String? = null
    @Volatile private var left = false

    fun attach(activity: Activity) {
        host = WeakReference(activity)
    }

    fun detach(activity: Activity) {
        if (host?.get() === activity) host = null
    }

    /** True when [link] is a check's return (consumed here, never routed). */
    fun isChallenge(link: String): Boolean = link == PREFIX || link.startsWith("$PREFIX?") || link.startsWith("$PREFIX/")

    @Synchronized
    fun deliver(link: String) {
        val expected = expectedState ?: return
        val uri = Uri.parse(link)
        val state = uri.getQueryParameter("state") ?: return
        if (!MessageDigest.isEqual(state.toByteArray(Charsets.UTF_8), expected.toByteArray(Charsets.UTF_8))) return
        expectedState = null
        val token = uri.getQueryParameter("token")?.takeIf { it.isNotBlank() && it.length <= 4096 }
        pending?.complete(token)
    }

    fun hostPaused() {
        if (pending != null) left = true
    }

    fun hostResumed() {
        if (left) pending?.complete(null)
        left = false
    }

    /** Opens a check: its single-use state and the wait its return completes. */
    @Synchronized
    internal fun begin(): Pair<String, CompletableDeferred<String?>> {
        pending?.complete(null)
        val wait = CompletableDeferred<String?>()
        val bytes = ByteArray(32).also(random::nextBytes)
        val state = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
        pending = wait
        expectedState = state
        left = false
        return state to wait
    }

    @Synchronized
    private fun end(wait: CompletableDeferred<String?>) {
        if (pending === wait) {
            pending = null
            expectedState = null
        }
    }

    internal fun withState(url: String, state: String): String = url + (if ('?' in url) "&" else "?") + "state=" + state

    /** Forgets any open check (tests). */
    @Synchronized
    internal fun reset() {
        pending = null
        expectedState = null
        left = false
    }

    /** Opens [url] and waits for its token (null: not passed, closed, or no activity). */
    suspend fun await(url: String, timeoutMs: Long = 10 * 60_000L): String? {
        val activity = host?.get() ?: return null
        val (state, wait) = begin()
        return try {
            activity.runOnUiThread {
                runCatching { CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(activity, Uri.parse(withState(url, state))) }
                    .onFailure { wait.complete(null) }
            }
            withTimeoutOrNull(timeoutMs) { wait.await() }
        } finally {
            end(wait)
        }
    }
}

/** The site's check page, in the device's language. */
class CustomTabHumanCheck(private val site: String) : HumanCheck {
    override suspend fun token(locale: String): String? =
        ChallengeReturns.await("$site/native-check/?lang=${if (locale == "fr") "fr" else "en"}")
}

/** This install's random id (Control's per-device send budget), made once. */
fun installId(store: SecureStore, random: SecureRandom = SecureRandom()): String {
    store.get(INSTALL_ID_KEY)?.let { return it }
    val bytes = ByteArray(18).also(random::nextBytes)
    val id = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    store.set(INSTALL_ID_KEY, id)
    return id
}

private const val INSTALL_ID_KEY = "install.id"
