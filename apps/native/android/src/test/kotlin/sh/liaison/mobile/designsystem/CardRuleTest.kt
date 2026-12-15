// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The one-container rule (designsystem/LiaisonCard.kt): a card is never drawn inside another
 * card; the kit is the only caller of the material3 card composables.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "w411dp-h891dp")
class CardRuleTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun aNestedCardDrawsNoChrome() {
        assertTrue(CardSurface.drawsChrome(insideCard = false))
        assertFalse(CardSurface.drawsChrome(insideCard = true))
    }

    @Test
    fun aCardInsideACardLaysOutFlat() {
        compose.setContent {
            LiaisonTheme {
                LiaisonCard(Modifier.testTag("outer")) {
                    LiaisonOutlinedCard(Modifier.testTag("inner")) { Text("inner") }
                }
            }
        }
        compose.onNodeWithTag("outer").assert(SemanticsMatcher.expectValue(CardChromeKey, true))
        compose.onNodeWithTag("inner").assert(SemanticsMatcher.expectValue(CardChromeKey, false))
    }

    @Test
    fun onlyTheKitCallsTheMaterialCards() {
        val call = Regex("""(?<![A-Za-z0-9_.])(Card|OutlinedCard|ElevatedCard)\s*[({]""")
        val import = Regex("""^import androidx\.compose\.material3\.(Card|OutlinedCard|ElevatedCard)$""", RegexOption.MULTILINE)
        val sources = File("src/main/kotlin").walkTopDown().filter { it.isFile && it.extension == "kt" }.toList()
        assertTrue("the scan reads the app's sources", sources.size > 100)
        val offenders = sources.filter { it.name != "LiaisonCard.kt" }.flatMap { file ->
            val text = file.readText()
            text.lines().mapIndexedNotNull { i, line -> if (call.containsMatchIn(line)) "${file.path}:${i + 1}" else null } +
                import.findAll(text).map { "${file.path}: ${it.value}" }
        }
        assertEquals("draw cards through LiaisonCard / LiaisonOutlinedCard", emptyList<String>(), offenders)
    }
}
