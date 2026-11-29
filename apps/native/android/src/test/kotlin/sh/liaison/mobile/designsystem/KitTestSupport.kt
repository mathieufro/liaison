// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.ComposeContentTestRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.robolectric.RuntimeEnvironment

/** The four looks every component is checked in: light/dark x font scale 1.0/2.0. */
enum class KitVariant(val dark: Boolean, val fontScale: Float, val id: String) {
    Light1(false, 1f, "light_1.0"),
    Dark1(true, 1f, "dark_1.0"),
    Light2(false, 2f, "light_2.0"),
    Dark2(true, 2f, "dark_2.0"),
    ;

    /** Puts the Robolectric device in this variant's night mode and font scale. */
    fun apply() {
        RuntimeEnvironment.setQualifiers(if (dark) "+night" else "+notnight")
        RuntimeEnvironment.setFontScale(fontScale)
    }
}

const val SHOT_TAG = "test.shot"

/** A component on the app background, in the theme, the way a screen shows it. */
@Composable
fun KitScene(content: @Composable () -> Unit) {
    // dynamicColor off: the brand scheme is what the goldens pin.
    LiaisonTheme(dynamicColor = false) {
        Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxWidth().testTag(SHOT_TAG)) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) { content() }
        }
    }
}

private fun SemanticsNode.describe(): String =
    "${config.getOrNull(SemanticsProperties.TestTag)} ${config.getOrNull(SemanticsProperties.Text)} " +
        "${config.getOrNull(SemanticsProperties.ContentDescription)}"

/**
 * The accessibility contract of the kit, asserted on whatever is on screen:
 * - every control (anything with a click action) carries a test tag on the
 *   control's own node, and TalkBack has something to read for it
 *   (content description or text);
 * - no text is clipped or ellipsized, and none lies outside the scene's bounds
 *   (font scale 2.0 must wrap, never cut).
 */
fun ComposeContentTestRule.assertKitSemantics() {
    waitForIdle()
    for (node in onAllNodesFetch(hasClickAction(), unmerged = true)) {
        assertTrue("control without a test tag: ${node.describe()}", node.config.contains(SemanticsProperties.TestTag))
    }
    for (node in onAllNodesFetch(hasClickAction(), unmerged = false)) {
        val spoken = node.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() +
            node.config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text } +
            listOfNotNull(node.config.getOrNull(SemanticsProperties.EditableText)?.text)
        assertTrue("control TalkBack cannot name: ${node.describe()}", spoken.any { it.isNotBlank() })
    }
    val hasLayout = SemanticsMatcher.keyIsDefined(SemanticsActions.GetTextLayoutResult)
    for (node in onAllNodesFetch(hasLayout, unmerged = true)) {
        val results = mutableListOf<TextLayoutResult>()
        node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(results)
        for (r in results) {
            val text = r.layoutInput.text.text
            // didOverflowWidth is unreliable on wrap-content text (the semantics
            // result reports the paragraph at max width); height overflow covers
            // a maxLines cut, ellipsis is checked per line, and unwrapped text
            // must fit on its one line.
            assertFalse("text clipped (lines cut): '$text'", r.didOverflowHeight)
            if (!r.layoutInput.softWrap) {
                val needed = r.multiParagraph.intrinsics.maxIntrinsicWidth
                assertTrue("text clipped (no wrap): '$text' needs $needed px, has ${r.size.width}", needed <= r.size.width + 1f)
            }
            for (line in 0 until r.lineCount) assertFalse("text ellipsized: '$text'", r.isLineEllipsized(line))
        }
    }
    // Text inside the scene (dialogs are their own window) stays within its width.
    val scene = onNodeWithTag(SHOT_TAG).fetchSemanticsNode().boundsInRoot
    for (node in onAllNodesFetch(hasLayout and hasAnyAncestor(hasTestTag(SHOT_TAG)), unmerged = true)) {
        val b = node.boundsInRoot
        assertTrue(
            "text outside the screen: ${node.describe()} $b vs $scene",
            b.width == 0f || (b.left >= scene.left - 1f && b.right <= scene.right + 1f),
        )
    }
}

private fun ComposeContentTestRule.onAllNodesFetch(matcher: SemanticsMatcher, unmerged: Boolean): List<SemanticsNode> =
    onAllNodes(matcher, useUnmergedTree = unmerged).fetchSemanticsNodes()
