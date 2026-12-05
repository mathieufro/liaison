// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.help

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.help.HelpDocsIndex
import sh.liaison.core.help.HelpTarget
import sh.liaison.mobile.designsystem.LiaisonTheme

/** tab:kernel:help and gate:route-not-found on Android, driven like a user would. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class HelpUiTest {
    @get:Rule
    val compose = createComposeRule()

    private fun content(block: @Composable () -> Unit) = compose.setContent {
        LiaisonTheme(dynamicColor = false) { Surface(color = MaterialTheme.colorScheme.background) { block() } }
    }

    private val index = Json { ignoreUnknownKeys = true }.decodeFromString(
        HelpDocsIndex.serializer(),
        """{"landing":{"url":"","title":"Liaison docs"},"sections":[{"title":"Start","pages":[{"url":"start/first-steps","title":"First steps"}]}],
            "entries":[{"url":"start/first-steps","title":"First steps","section":"Start","description":"Sign in.","headings":[{"depth":2,"text":"Your Home","id":"home"}],"text":"Open Home."}]}""",
    )

    @Test
    fun theContentsOpenAPage() {
        var opened: HelpTarget? = null
        content { HelpScreen(HelpState(index = index), false, {}, { opened = it }, {}, {}) }
        compose.onNodeWithTag(HelpTags.LANDING).assertExists()
        compose.onNodeWithText("Start").assertExists()
        compose.onNodeWithTag(HelpTags.page("start/first-steps")).performClick()
        assertEquals(HelpTarget("start/first-steps", ""), opened)
    }

    @Test
    fun aSearchListsHitsAndSaysWhenNothingMatches() {
        var opened: HelpTarget? = null
        content { HelpScreen(HelpState(index = index, query = "home"), false, {}, { opened = it }, {}, {}) }
        compose.onNodeWithTag(HelpTags.hit(0)).performClick()
        assertEquals("start/first-steps", opened?.url)
        compose.onNodeWithTag(HelpTags.LANDING).assertDoesNotExist()
    }

    @Test
    fun noResultsIsSaidNotShownEmpty() {
        content { HelpScreen(HelpState(index = index, query = "zebra"), false, {}, {}, {}, {}) }
        compose.onNodeWithTag(HelpTags.NO_RESULTS).assertExists()
    }

    @Test
    fun aFailedReadOffersRetryNotAnEmptyList() {
        var retried = 0
        content { HelpScreen(HelpState(failed = true), false, {}, {}, { retried++ }, {}) }
        compose.onNodeWithTag(HelpTags.FAILED).assertExists()
        compose.onNodeWithTag(sh.liaison.mobile.designsystem.KitTags.ERROR_STATE_RETRY).performClick()
        assertEquals(1, retried)
    }

    @Test
    fun onlyThisServersDocsLinksOpenInTheApp() {
        assertEquals(HelpTarget("apps/mail", "x"), docsTarget("https://acme.example.com/help/apps/mail#x", "https://acme.example.com"))
        assertNull(docsTarget("https://other.example.com/help/apps/mail", "https://acme.example.com"))
        assertNull(docsTarget("https://acme.example.com/settings", "https://acme.example.com"))
    }

    @Test
    fun notFoundGoesHome() {
        var home = 0
        content { RouteNotFoundScreen(false, onHome = { home++ }, onBack = {}) }
        compose.onNodeWithText("Nothing here").assertExists()
        compose.onNodeWithText("Go to Home").performClick()
        assertEquals(1, home)
    }
}
