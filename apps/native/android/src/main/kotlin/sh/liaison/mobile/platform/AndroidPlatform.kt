// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.platform

import android.Manifest
import android.app.Activity
import android.view.WindowManager
import androidx.activity.result.contract.ActivityResultContracts
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import sh.liaison.core.realtime.Connectivity
import sh.liaison.mobile.AppPlatform
import sh.liaison.mobile.R
import sh.liaison.mobile.UnlockResult
import sh.liaison.mobile.app.AppLockSettings
import sh.liaison.mobile.app.GatedAction
import sh.liaison.mobile.shell.YouSectionRoute

/**
 * The authenticators the app lock accepts: a class 3 biometric or the screen lock.
 * BIOMETRIC_STRONG | DEVICE_CREDENTIAL is not supported before Android 11 (API 30), so
 * Android 9-10 accept a weak biometric or the screen lock.
 */
fun appLockAuthenticators(sdk: Int = Build.VERSION.SDK_INT): Int =
    if (sdk >= Build.VERSION_CODES.R) BIOMETRIC_STRONG or DEVICE_CREDENTIAL else BIOMETRIC_WEAK or DEVICE_CREDENTIAL

/**
 * What the lock does when [canAuthenticate] (BiometricManager) is not a success: null
 * means ask. Only a device that can never be asked (no screen lock enrolled, no hardware,
 * an unsupported combination) lets the user in, and the lock then goes off; a passing
 * state (the sensor busy, a security update pending) keeps the lock (P2A-11).
 */
fun unlockDecision(canAuthenticate: Int): UnlockResult? =
    when (canAuthenticate) {
        BiometricManager.BIOMETRIC_SUCCESS -> null
        BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED,
        BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE,
        BiometricManager.BIOMETRIC_ERROR_UNSUPPORTED,
        -> UnlockResult.NO_SCREEN_LOCK
        else -> UnlockResult.FAILED
    }

/**
 * Keeps the app's content out of the recents card while the lock is on (P2A-11): Android
 * 13+ turns the recents screenshot off; below 13 the window is FLAG_SECURE (which also
 * blocks screenshots, the only way to hide the card there).
 */
fun applyLockPrivacy(activity: Activity, lockOn: Boolean) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        activity.setRecentsScreenshotEnabled(!lockOn)
        activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    } else if (lockOn) {
        activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    } else {
        activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
}

/** The device side of the app: BiometricPrompt, settings pages, the Play Store page. */
class AndroidAppPlatform(private val activity: FragmentActivity, override val appVersion: String) : AppPlatform {
    private var permissionAnswer: ((Boolean) -> Unit)? = null

    // Registered at construction (MainActivity.onCreate), as the result API requires.
    private val notificationPermission = activity.registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        permissionAnswer?.invoke(granted)
        permissionAnswer = null
    }

    override fun appLockAvailable(): Boolean =
        BiometricManager.from(activity).canAuthenticate(appLockAuthenticators()) == BiometricManager.BIOMETRIC_SUCCESS

    override fun authenticate(onResult: (UnlockResult) -> Unit) {
        unlockDecision(BiometricManager.from(activity).canAuthenticate(appLockAuthenticators()))?.let {
            onResult(it)
            return
        }
        val prompt = BiometricPrompt(
            activity,
            ContextCompat.getMainExecutor(activity),
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = onResult(UnlockResult.PASSED)

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) = onResult(UnlockResult.FAILED)
            },
        )
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(activity.getString(R.string.native_lock_promptTitle))
            .setAllowedAuthenticators(appLockAuthenticators())
            .build()
        prompt.authenticate(info)
    }

    /**
     * The session actions' check (SES-4): the same authenticators as the app lock, asked
     * every time and named by what it allows; a cancel, an error or no screen lock sends nothing.
     */
    override fun authenticateAction(action: GatedAction, onResult: (UnlockResult) -> Unit) {
        unlockDecision(BiometricManager.from(activity).canAuthenticate(appLockAuthenticators()))?.let {
            onResult(it)
            return
        }
        val prompt = BiometricPrompt(
            activity,
            ContextCompat.getMainExecutor(activity),
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = onResult(UnlockResult.PASSED)

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) = onResult(UnlockResult.FAILED)
            },
        )
        val title = when (action) {
            GatedAction.START_SESSION -> R.string.native_sessions_auth_start
            GatedAction.ALLOW -> R.string.native_sessions_auth_allow
            GatedAction.APPROVE_PLAN -> R.string.native_sessions_auth_plan
        }
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(activity.getString(title))
            .setAllowedAuthenticators(appLockAuthenticators())
            .setConfirmationRequired(true)
            .build()
        prompt.authenticate(info)
    }

    override fun notificationsEnabled(): Boolean = NotificationManagerCompat.from(activity).areNotificationsEnabled()

    override fun requestNotificationPermission(onResult: (Boolean) -> Unit) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            onResult(notificationsEnabled())
            return
        }
        permissionAnswer = onResult
        notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
    }

    override fun openSystemSettings(section: String) {
        val intent = when {
            section == YouSectionRoute.LANGUAGE && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU ->
                Intent(Settings.ACTION_APP_LOCALE_SETTINGS, Uri.fromParts("package", activity.packageName, null))
            section == YouSectionRoute.NOTIFICATIONS ->
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
            else -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null))
        }
        launch(intent)
    }

    override fun openWebPage(url: String) {
        BrowserPages.open(activity, url)
    }

    override fun openStore() {
        val pkg = activity.packageName
        if (!launch(Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$pkg")))) {
            launch(Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=$pkg")))
        }
    }

    private fun launch(intent: Intent): Boolean =
        try {
            activity.startActivity(intent)
            true
        } catch (_: ActivityNotFoundException) {
            false
        }
}

/**
 * Whether the device has a network that carries the internet, as a flow (the offline line,
 * the socket). It follows the networks the callback reports (P2W-4): a lost network is
 * dropped at once, since `activeNetwork` can still name it while it is being lost, so
 * re-reading it there missed every drop while the app was open.
 */
class AndroidConnectivity(context: Context) : Connectivity {
    private val manager = context.getSystemService(ConnectivityManager::class.java)
    private val networks = java.util.concurrent.ConcurrentHashMap.newKeySet<Network>()
    private val state = MutableStateFlow(isOnlineNow())
    override val online: StateFlow<Boolean> = state.asStateFlow()

    init {
        val request = NetworkRequest.Builder().addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build()
        manager.registerNetworkCallback(
            request,
            object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    networks += network
                    state.value = true
                }

                override fun onLost(network: Network) {
                    networks -= network
                    state.value = networks.isNotEmpty()
                }
            },
        )
    }

    /** The state before the callback reports anything (the cold start). */
    private fun isOnlineNow(): Boolean =
        manager.getNetworkCapabilities(manager.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
}

/** The app lock switch, in plain preferences (it is a setting, not a secret). */
class PrefsAppLockSettings(context: Context) : AppLockSettings {
    private val prefs = context.getSharedPreferences("liaison_settings", Context.MODE_PRIVATE)
    private val state = MutableStateFlow(prefs.getBoolean(KEY, false))
    override val enabled: StateFlow<Boolean> = state.asStateFlow()

    override fun setEnabled(value: Boolean) {
        prefs.edit().putBoolean(KEY, value).apply()
        state.value = value
    }

    private companion object {
        const val KEY = "appLock"
    }
}
