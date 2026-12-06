// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsPropertiesAndroid
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * A dialog, sheet or menu is a window of its own, out of reach of the app root's
 * `testTagsAsResourceId`: each wrapper sets it again, so a tag inside one is a resource id UI
 * Automator finds (a walk typed into the portal invite sheet's fields and found none).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class WindowTagsTest {
    @get:Rule
    val compose = createComposeRule()

    private fun exposed(tag: String): Boolean {
        var node: SemanticsNode? = compose.onNodeWithTag(tag, useUnmergedTree = true).fetchSemanticsNode()
        while (node != null) {
            if (node.config.getOrNull(SemanticsPropertiesAndroid.TestTagsAsResourceId) == true) return true
            node = node.parent
        }
        return false
    }

    @Test
    fun aBottomSheetsTagsAreResourceIds() {
        compose.setContent { LiaisonBottomSheet(onDismissRequest = {}) { Text("Name", Modifier.testTag("sheet.field")) } }
        assertTrue(exposed("sheet.field"))
    }

    @Test
    fun aDialogsTagsAreResourceIds() {
        compose.setContent {
            LiaisonAlertDialog(
                onDismissRequest = {},
                confirmButton = { TextButton(onClick = {}, modifier = Modifier.testTag("dialog.confirm")) { Text("OK") } },
            )
        }
        assertTrue(exposed("dialog.confirm"))
    }

    @Test
    fun aMenusTagsAreResourceIds() {
        compose.setContent { LiaisonDropdownMenu(expanded = true, onDismissRequest = {}) { Text("Add to group", Modifier.testTag("menu.item")) } }
        assertTrue(exposed("menu.item"))
    }

    @Test
    fun aFullScreenWindowsTagsAreResourceIds() {
        compose.setContent { LiaisonFullScreenDialog(onDismissRequest = {}) { Text("Image", Modifier.testTag("lightbox.image")) } }
        assertTrue(exposed("lightbox.image"))
    }
}
