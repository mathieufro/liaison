// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shell

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.mobile.LiaisonApp
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.signInWithPassword
import sh.liaison.mobile.ui.AppTags

/**
 * D34: on a phone a conversation replaces the tab bar (thread, agent session, ticket, mail);
 * back brings the bar back. Opened from a link or a push, the screen lands the same way.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "w411dp-h891dp")
class ConversationHidesTabBarUiTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private val world = TestWorld()
    private val platform = FakePlatform()

    @After
    fun tearDown() = world.close()

    private fun tabs() = compose.onAllNodesWithTag(AppTags.tab("home"))

    private fun open(link: String, screenTag: String) {
        world.onModel { world.app.handleLink(link) }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag(screenTag).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
    }

    private fun back() {
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitForIdle()
    }

    private fun roundTrip(link: String, screenTag: String) {
        open(link, screenTag)
        tabs().assertCountEquals(0)
        compose.onNodeWithTag(AppTags.BACK).assertExists()
        back()
        compose.waitUntil(10_000) { tabs().fetchSemanticsNodes().isNotEmpty() }
        tabs().assertCountEquals(1)
    }

    @Test
    fun aThreadASessionAndATicketHideTheTabBarAndBackBringsItBack() {
        world.signInWithPassword()
        compose.setContent { LiaisonApp(world.app, platform) }
        tabs().assertCountEquals(1)
        roundTrip("liaison://thread/t1", sh.liaison.mobile.threads.ThreadTags.THREAD)
        roundTrip("liaison://session/s1", sh.liaison.mobile.sessions.SessionTags.SCREEN)
        roundTrip("liaison://attention/tickets/ticket/k1", sh.liaison.mobile.tickets.TicketTags.TICKET)
    }

    @Test
    fun theListsKeepTheTabBar() {
        world.signInWithPassword()
        compose.setContent { LiaisonApp(world.app, platform) }
        world.onModel { world.app.handleLink("liaison://attention/tickets/ticket/k1") }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag(sh.liaison.mobile.tickets.TicketTags.TICKET).fetchSemanticsNodes().isNotEmpty() }
        back()
        // Back from the ticket lands on the tickets list, a tab screen: the bar is there.
        compose.waitUntil(10_000) { tabs().fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithTag(sh.liaison.mobile.tickets.TicketTags.TICKET).assertCountEquals(0)
    }
}
