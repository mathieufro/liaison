// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile

import android.content.Context
import android.graphics.drawable.AdaptiveIconDrawable
import androidx.core.content.ContextCompat
import org.robolectric.RuntimeEnvironment
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import javax.imageio.ImageIO

/**
 * The launcher icon is Liaison's 1.0 mark (P2W-1), from the same drawing as the iOS
 * AppIcon: an adaptive icon with its monochrome layer (themed icons), a round variant,
 * and PNGs for launchers that do not draw adaptive icons, plus Play's 512 px listing icon.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class AppIconTest {
    private val context: Context = RuntimeEnvironment.getApplication()

    @Test
    fun theAppHasAnAdaptiveIconWithAMonochromeLayerAndARoundOne() {
        val info = context.packageManager.getApplicationInfo(context.packageName, 0)
        assertNotEquals("android:icon is set", 0, info.icon)
        for (res in listOf(info.icon, R.mipmap.ic_launcher_round)) {
            val icon = ContextCompat.getDrawable(context, res)
            assertTrue("adaptive: $icon", icon is AdaptiveIconDrawable)
            icon as AdaptiveIconDrawable
            assertNotNull("themed icon layer", icon.monochrome)
            assertNotNull(icon.foreground)
            assertNotNull(icon.background)
        }
    }

    @Test
    fun everyLegacyDensityAndThePlayIconAreSquarePngsOfTheirSize() {
        val sizes = mapOf("mdpi" to 48, "hdpi" to 72, "xhdpi" to 96, "xxhdpi" to 144, "xxxhdpi" to 192)
        for ((density, px) in sizes) {
            for (name in listOf("ic_launcher", "ic_launcher_round")) {
                val image = ImageIO.read(File("src/main/res/mipmap-$density/$name.png"))
                assertNotNull("$density/$name", image)
                assertEquals("$density/$name", px, image.width)
                assertEquals("$density/$name", px, image.height)
            }
        }
        val play = ImageIO.read(File("play/icon-512.png"))
        assertEquals(512, play.width)
        assertEquals(512, play.height)
    }
}
