// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calendar

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.calendar.CalendarAccount
import sh.liaison.core.calendar.CalendarInfo
import sh.liaison.core.calendar.CalendarPermissions
import sh.liaison.core.calendar.CivilDate
import sh.liaison.mobile.designsystem.LiaisonTheme

/** app-settings:calendar:accounts on Android: the section's header, the account actions and each switch's state. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class CalendarAccountsUiTest {
    @get:Rule
    val compose = createComposeRule()

    private fun content(block: @Composable () -> Unit) = compose.setContent {
        LiaisonTheme(dynamicColor = false) { Surface(color = MaterialTheme.colorScheme.background) { block() } }
    }

    private fun state(manageOrg: Boolean, states: Map<String, SelectState> = emptyMap()) = CalendarState(
        focus = CivilDate(2026, 12, 5),
        accounts = listOf(CalendarAccount("a1", "k1", "ada@example.com", status = "error", lastSyncError = "Token revoked")),
        calendars = listOf(CalendarInfo("c1", "Work", "#3366ff", "owner", true), CalendarInfo("c2", "Holidays", "#33aa66", "reader", false)),
        permissions = CalendarPermissions(read = true, write = true, manageOrgAccounts = manageOrg),
        selectStates = states,
    )

    @Test
    fun theSectionSaysWhoseItIsAndOffersTheAccountActions() {
        var connect = 0
        var retried: String? = null
        content { CalendarsScreen(state(manageOrg = false), false, {}, { _, _ -> }, { retried = it }, { connect++ }) }
        compose.onNodeWithText("Just you").assertExists()
        compose.onNodeWithTag(CalendarTags.accountFailed("a1") + ".retry").performClick()
        assertEquals("a1", retried)
        compose.onNodeWithTag(CalendarTags.accountFailed("a1") + ".disconnect").performClick()
        compose.onNodeWithTag(CalendarTags.CONNECT).performClick()
        assertEquals(2, connect)
        compose.onNodeWithTag(CalendarTags.CONNECT + ".org").assertDoesNotExist()
    }

    @Test
    fun orgWideConnectNeedsTheCalendarAdminScope() {
        content { CalendarsScreen(state(manageOrg = true), false, {}, { _, _ -> }, {}, {}) }
        compose.onNodeWithTag(CalendarTags.CONNECT + ".org").assertExists()
    }

    @Test
    fun eachSwitchSaysWhatBecameOfItsChange() {
        var toggled: Pair<String, Boolean>? = null
        content {
            CalendarsScreen(
                state(manageOrg = false, mapOf("c1" to SelectState.Saved, "c2" to SelectState.Failed("Google refused"))),
                false, {}, { id, on -> toggled = id to on }, {}, {},
            )
        }
        compose.onNodeWithText("Saved").assertExists()
        compose.onNodeWithTag(CalendarTags.calendarSwitch("c2") + ".error").assertExists()
        compose.onNodeWithText("Google refused").assertExists()
        compose.onNodeWithText("Not saved").assertExists()
        compose.onNodeWithTag(CalendarTags.calendarSwitch("c2")).performClick()
        assertEquals("c2" to true, toggled)
    }
}
