// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shell

import android.content.Context
import android.view.inputmethod.InputMethodManager
import androidx.activity.ComponentActivity
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.isFocused
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.mobile.LiaisonApp
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.signInWithPassword
import sh.liaison.mobile.ui.AppTags
import sh.liaison.mobile.ui.ListDetail

/**
 * Opening a list screen does not focus its search field nor raise the keyboard (S20 F123:
 * Chats, Mail, Contacts, Companies and Tickets did, hiding half the list and the bottom
 * navigation). The list-detail scaffold they share requested focus on its current pane,
 * which went to the pane's first field.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36])
class NoFocusOnOpenUiTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private val world = TestWorld()
    private val platform = FakePlatform()

    @After
    fun tearDown() = world.close()

    private fun assertNothingFocused(where: String) {
        compose.waitForIdle()
        assertEquals("$where: a field is focused", 0, compose.onAllNodes(isFocused()).fetchSemanticsNodes().size)
        val imm = compose.activity.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
        assertFalse("$where: the keyboard is up", shadowOf(imm).isSoftInputVisible)
    }

    @Test
    fun openingChatsByItsTabFocusesNothing() {
        world.signInWithPassword()
        compose.setContent { LiaisonApp(world.app, platform) }
        compose.onNodeWithTag(AppTags.tab("home")).assertExists()
        assertNothingFocused("home")
        compose.onNodeWithTag(AppTags.tab("threads")).performClick()
        assertNothingFocused("chats")
        compose.onNodeWithTag(AppTags.tab("work")).performClick()
        compose.onNodeWithTag(AppTags.tab("threads")).performClick()
        assertNothingFocused("chats again")
    }

    @Test
    fun aListOrAnItemWithAFieldOpensWithNothingFocusedAndTheFieldStillTakesATap() {
        var selected by mutableStateOf<String?>(null)
        compose.setContent {
            // A route per value, as the app's list and item routes are.
            LiaisonTheme { androidx.compose.runtime.key(selected) {
                ListDetail(
                    selected = selected,
                    list = { TextField("", {}, placeholder = { Text("Search") }, modifier = Modifier.testTag("list.search")) },
                    detail = { TextField("", {}, placeholder = { Text("Reply") }, modifier = Modifier.testTag("detail.reply")) },
                )
            } }
        }
        assertNothingFocused("list")
        compose.runOnIdle { selected = "1" }
        compose.onNodeWithTag("detail.reply").assertExists()
        assertNothingFocused("item")
        compose.runOnIdle { selected = null }
        compose.onNodeWithTag("list.search").performClick().assertIsFocused()
    }
}
