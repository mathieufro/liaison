// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.push

import android.os.Handler
import android.os.Looper
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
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
}

/** Which thread or session the user is looking at, on which server, while the app is in front. */
fun interface OnScreen {
    fun showing(server: String, ids: List<String>): Boolean
}

/** A data-only push to its notification (the service's logic, testable without FCM). */
class PushHandler(private val notifier: PushNotifier, private val onScreen: OnScreen) {
    fun handle(data: Map<String, String>): PushOutcome {
        val payload = PushPayload.parse(data) ?: return PushOutcome.IGNORED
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
 * Receipts (`POST /api/notifications/receipts`) and the foreground settle
 * (`/api/notifications/badge`) are not in the native contract yet, so the outcome is
 * logged only; they join once the core carries those routes.
 */
class LiaisonMessagingService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        val app = application as LiaisonApplication
        val handler = PushHandler(PushNotifier(this)) { server, ids -> app.existingModel?.isOnScreen(server, ids) == true }
        handler.handle(message.data)
    }

    override fun onNewToken(token: String) {
        val app = application as LiaisonApplication
        // The model is built and used on the main thread only.
        Handler(Looper.getMainLooper()).post { app.appModel.onPushToken(token) }
    }
}
