// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.platform

import android.Manifest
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
import sh.liaison.mobile.app.AppLockSettings
import sh.liaison.mobile.shell.YouSectionRoute

/**
 * The authenticators the app lock accepts: a class 3 biometric or the screen lock.
 * BIOMETRIC_STRONG | DEVICE_CREDENTIAL is not supported before Android 11 (API 30), so
 * Android 9-10 accept a weak biometric or the screen lock.
 */
fun appLockAuthenticators(sdk: Int = Build.VERSION.SDK_INT): Int =
    if (sdk >= Build.VERSION_CODES.R) BIOMETRIC_STRONG or DEVICE_CREDENTIAL else BIOMETRIC_WEAK or DEVICE_CREDENTIAL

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

    override fun authenticate(onResult: (Boolean) -> Unit) {
        if (!appLockAvailable()) {
            // The screen lock was removed since the lock was turned on: nothing can be asked.
            onResult(true)
            return
        }
        val prompt = BiometricPrompt(
            activity,
            ContextCompat.getMainExecutor(activity),
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = onResult(true)

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) = onResult(false)
            },
        )
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(activity.getString(R.string.native_lock_promptTitle))
            .setAllowedAuthenticators(appLockAuthenticators())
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

/** Whether the device has a validated network, as a flow (the offline line, the socket). */
class AndroidConnectivity(context: Context) : Connectivity {
    private val manager = context.getSystemService(ConnectivityManager::class.java)
    private val state = MutableStateFlow(isOnlineNow())
    override val online: StateFlow<Boolean> = state.asStateFlow()

    init {
        val request = NetworkRequest.Builder().addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build()
        manager.registerNetworkCallback(
            request,
            object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    state.value = true
                }

                override fun onLost(network: Network) {
                    state.value = isOnlineNow()
                }
            },
        )
    }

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
