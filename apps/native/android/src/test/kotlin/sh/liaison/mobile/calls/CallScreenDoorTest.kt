// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import android.app.Application
import android.content.ComponentName
import android.content.Intent
import org.robolectric.RuntimeEnvironment
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import sh.liaison.mobile.MainActivity

/** CAL-7: only the app itself opens the call screen, once per request. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class CallScreenDoorTest {
    private val app: Application = RuntimeEnvironment.getApplication()

    @Test
    fun theDoorIsNotExportedAndAsksOnceInMemory() {
        CallScreenRequests.consume()
        val info = app.packageManager.getActivityInfo(ComponentName(app, CallScreenTapActivity::class.java), 0)
        assertFalse(info.exported)
        val door = Intent(app, CallScreenTapActivity::class.java)
        val controller = Robolectric.buildActivity(CallScreenTapActivity::class.java, door).create()
        assertTrue(CallScreenRequests.pending.value)
        val next = shadowOf(controller.get()).nextStartedActivity
        assertEquals(MainActivity::class.java.name, next.component!!.className)
        assertNull("nothing rides on the exported activity's intent", next.extras)
        assertTrue(controller.get().isFinishing)
        CallScreenRequests.consume()
        assertFalse("consumed: a later composition does not reopen it", CallScreenRequests.pending.value)
    }
}
