// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.contract.ListSlotPanelsDataPanelsItem
import sh.liaison.mobile.appsettings.catalogString

/**
 * A slot card's label is the app's string behind the panel's `labelKey` in the reader's
 * language (as the web's SlotPanels), else the manifest's label: never a bare key.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class AddOnSlotLabelTest {
    private val dir = AddOnFixtures.directory()

    private fun panel(id: String, labelKey: String?) =
        ListSlotPanelsDataPanelsItem(app = "parity-fixture", component = "FixtureTicketPanel", id = id, label = "Fixture $id", labelKey = labelKey)

    private val panels = listOf(panel("a", "kernel.nav.calendar"), panel("b", "fixture.panel.unknown"), panel("c", null))

    private fun labels(): List<String> {
        val context = ApplicationProvider.getApplicationContext<Context>()
        return dir.slotCards(panels) { catalogString(context, it) }.map { it.label }
    }

    @Test
    fun english() = assertEquals(listOf("Calendar", "Fixture b", "Fixture c"), labels())

    @Test
    @Config(qualifiers = "fr")
    fun french() = assertEquals(listOf("Agenda", "Fixture b", "Fixture c"), labels())
}
