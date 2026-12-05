// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.mobile.designsystem.LiaisonTheme

/** The list beside the open item on a tablet, one at a time on a phone (P8 Android tablet walk). */
@RunWith(RobolectricTestRunner::class)
class ListDetailTest {
    @get:Rule
    val compose = createComposeRule()

    private fun show(selected: String?) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                ListDetail(
                    selected = selected,
                    list = { Box(Modifier.fillMaxSize().testTag("list")) { Text("the list") } },
                    detail = { beside -> Box(Modifier.fillMaxSize().testTag("detail")) { Text(if (beside) "beside" else "alone") } },
                )
            }
        }
    }

    @Test
    @Config(sdk = [36], qualifiers = "w1000dp-h700dp-xhdpi")
    fun aTabletShowsTheListBesideTheOpenItem() {
        show("t1")
        compose.onNodeWithTag("list").assertIsDisplayed()
        compose.onNodeWithTag("detail").assertIsDisplayed()
        compose.onNodeWithText("beside").assertIsDisplayed()
    }

    @Test
    @Config(sdk = [36], qualifiers = "w1000dp-h700dp-xhdpi")
    fun aTabletWithNothingOpenSaysChooseAnItem() {
        show(null)
        compose.onNodeWithTag("list").assertIsDisplayed()
        compose.onNodeWithTag(LIST_DETAIL_PICK).assertIsDisplayed()
    }

    @Test
    @Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
    fun aPhoneShowsOneAtATime() {
        show("t1")
        compose.onNodeWithText("alone").assertIsDisplayed()
        compose.onNodeWithTag("list").assertDoesNotExist()
    }
}
