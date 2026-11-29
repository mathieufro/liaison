// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.push

import android.content.Context
import android.util.Log
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import sh.liaison.mobile.BuildConfig

/**
 * Firebase, initialised by hand from the values the build read out of a
 * google-services.json kept outside the repo (android/build.gradle.kts). A build without
 * them has push off: [start] logs it once and answers null, and nothing else changes.
 */
object FirebasePush {
    private const val TAG = "LiaisonPush"

    /** The build's Firebase values, or null when it was built without them. */
    fun options(
        appId: String = BuildConfig.FIREBASE_APP_ID,
        apiKey: String = BuildConfig.FIREBASE_API_KEY,
        projectId: String = BuildConfig.FIREBASE_PROJECT_ID,
        senderId: String = BuildConfig.FIREBASE_SENDER_ID,
    ): FirebaseOptions? {
        if (appId.isEmpty() || apiKey.isEmpty() || projectId.isEmpty() || senderId.isEmpty()) return null
        return FirebaseOptions.Builder()
            .setApplicationId(appId)
            .setApiKey(apiKey)
            .setProjectId(projectId)
            .setGcmSenderId(senderId)
            .build()
    }

    /** Initialises Firebase (once per process); the token source, or null with push off. */
    fun start(context: Context): PushTokenSource? {
        val options = options()
        if (options == null) {
            Log.i(TAG, "push disabled: this build has no google-services.json (set LIAISON_GOOGLE_SERVICES_JSON)")
            return null
        }
        return try {
            if (FirebaseApp.getApps(context).isEmpty()) FirebaseApp.initializeApp(context, options)
            FirebaseTokenSource
        } catch (e: IllegalStateException) {
            Log.w(TAG, "push disabled: Firebase did not start (${e.message})")
            null
        }
    }

    private object FirebaseTokenSource : PushTokenSource {
        // getToken() is marked deprecated in firebase-messaging 26 (a register() call sits
        // beside it); it still answers the token on demand, which the launch and sign-in
        // registration need. Revisit with the next Firebase bump.
        @Suppress("DEPRECATION")
        override suspend fun token(): String? = suspendCancellableCoroutine { cont ->
            FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
                if (task.isSuccessful) {
                    cont.resume(task.result)
                } else {
                    Log.w(TAG, "no FCM token (${task.exception?.javaClass?.simpleName})")
                    cont.resume(null)
                }
            }
        }
    }
}
