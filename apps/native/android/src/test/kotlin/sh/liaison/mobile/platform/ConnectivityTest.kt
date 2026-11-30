// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.platform

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import org.robolectric.RuntimeEnvironment
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNetwork
import org.robolectric.shadows.ShadowNetworkCapabilities

/**
 * The offline line follows the network while the app is open (P2W-4), not only at a cold
 * start: a lost network turns it on even while `activeNetwork` still names that network,
 * which is what Android reports in the lost callback.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class ConnectivityTest {
    private val context: Context = RuntimeEnvironment.getApplication()
    private val manager = context.getSystemService(ConnectivityManager::class.java)

    private fun internet(): NetworkCapabilities =
        ShadowNetworkCapabilities.newInstance().also { shadowOf(it).addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) }

    @Test
    fun losingTheOnlyNetworkGoesOfflineAtOnceAndItsReturnComesBackOnline() {
        // The device still reports its active network as usable, as it does during onLost.
        shadowOf(manager).setNetworkCapabilities(manager.activeNetwork, internet())
        val connectivity = AndroidConnectivity(context)
        val wifi = ShadowNetwork.newInstance(7)
        val callbacks = shadowOf(manager).networkCallbacks
        assertTrue("one callback is registered", callbacks.isNotEmpty())

        callbacks.forEach { it.onAvailable(wifi) }
        assertTrue(connectivity.online.value)

        callbacks.forEach { it.onLost(wifi) }
        assertFalse("no network left: offline, whatever activeNetwork still says", connectivity.online.value)

        callbacks.forEach { it.onAvailable(wifi) }
        assertTrue(connectivity.online.value)
    }

    @Test
    fun losingOneOfTwoNetworksStaysOnline() {
        val connectivity = AndroidConnectivity(context)
        val wifi = ShadowNetwork.newInstance(7)
        val cell = ShadowNetwork.newInstance(8)
        val callbacks = shadowOf(manager).networkCallbacks
        callbacks.forEach { it.onAvailable(wifi) }
        callbacks.forEach { it.onAvailable(cell) }
        callbacks.forEach { it.onLost(wifi) }
        assertTrue("the mobile network still carries the app", connectivity.online.value)
        callbacks.forEach { it.onLost(cell) }
        assertFalse(connectivity.online.value)
    }
}
