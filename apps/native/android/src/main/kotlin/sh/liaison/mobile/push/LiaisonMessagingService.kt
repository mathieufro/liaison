// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.push

import android.os.Handler
import android.os.Looper
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import sh.liaison.mobile.LiaisonApplication

/** What became of one push (the receipt outcome, `apps/mobile/src/receipts.ts` semantics). */
enum class PushOutcome {
    /** Posted in the notification shade. */
    SHOWN,

    /** The thread or session it is about is on screen right now: no notification. */
    SUPPRESSED_ON_SCREEN,

    /** The user turned notifications off for this app. */
    NOTIFICATIONS_OFF,

    /** Not a Liaison push (unknown kind, missing keys). */
    IGNORED,

    /** For a server this device holds no session for (an offline sign-out's push row lives on). */
    NOT_SIGNED_IN,
}

/** Which thread or session the user is looking at, on which server, while the app is in front. */
fun interface OnScreen {
    fun showing(server: String, ids: List<String>): Boolean
}

/** A data-only push to its notification (the service's logic, testable without FCM). */
class PushHandler(
    private val notifier: PushNotifier,
    /** Whether this device holds a session for the push's server (P2A-9). */
    private val signedIn: (server: String) -> Boolean,
    private val onScreen: OnScreen,
) {
    fun handle(data: Map<String, String>): PushOutcome {
        val payload = PushPayload.parse(data) ?: return PushOutcome.IGNORED
        // The previous user's messages never show after a sign-out the server has not heard of yet.
        if (!signedIn(payload.server)) return PushOutcome.NOT_SIGNED_IN
        // Foreground rule (receipts.ts presentationOutcome): the conversation on screen gets no notice.
        if (onScreen.showing(payload.server, listOfNotNull(payload.threadId, payload.sessionId))) return PushOutcome.SUPPRESSED_ON_SCREEN
        return if (notifier.show(payload)) PushOutcome.SHOWN else PushOutcome.NOTIFICATIONS_OFF
    }
}

/**
 * Receives the data-only FCM messages of native Android tokens (contract
 * `NativePushFcmData`) and new FCM tokens. A push wakes the process without the app's
 * model: only an already-running model can have a thread on screen. A new token goes to
 * every signed-in server's registrar (the model is built for that, rare as it is).
 *
 * Each push's outcome is reported as a receipt (S18, P2A-1) with the server's receipt
 * credential, right here (FCM runs this on a worker thread); one that cannot be posted
 * now waits in [PushReceipts] for the app's next foreground.
 */
class LiaisonMessagingService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        val app = application as LiaisonApplication
        // A ring goes to the call engine first (its own system UI, poll and deadline); no notice.
        if (app.calls?.onPush(message.data, app::holdsSession) == true) return
        val handler = PushHandler(PushNotifier(this), app::holdsSession) { server, ids -> app.existingModel?.isOnScreen(server, ids) == true }
        val outcome = handler.handle(message.data)
        val payload = PushPayload.parse(message.data) ?: return
        val notificationId = payload.notificationId ?: return
        val (receipt, reason) = receiptFor(outcome) ?: return
        val appState = if (app.existingModel?.inForeground == true) "foreground" else "background"
        runBlocking {
            withTimeoutOrNull(RECEIPT_TIMEOUT_MS) { app.pushReceipts.post(payload.server, notificationId, receipt, reason, appState) }
        }
    }

    override fun onNewToken(token: String) {
        val app = application as LiaisonApplication
        // The model is built and used on the main thread only.
        Handler(Looper.getMainLooper()).post { app.appModel.onPushToken(token) }
    }
}

/** How long the push service waits for a receipt's post (FCM gives the handler about 20 s). */
private const val RECEIPT_TIMEOUT_MS = 10_000L
