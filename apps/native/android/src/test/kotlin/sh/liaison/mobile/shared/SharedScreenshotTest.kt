// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shared

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import java.util.TimeZone
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.core.sharing.ShareOptions
import sh.liaison.core.sharing.ShareResource
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics

/**
 * The shared components (attachments, share sheet, page editor) in light/dark at font scale
 * 1.0 and 2.0, with the kit's semantics contract. UTC pinned. Goldens: src/test/screenshots/p5shared_*.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class SharedScreenshotTest(private val variant: KitVariant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = KitVariant.entries.map { arrayOf(it) }
    }

    @get:Rule
    val compose = createComposeRule()

    @Before
    fun setUp() {
        variant.apply()
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
    }

    private val links = MarkdownLinks(pageTitle = { if (it == SharedFixtures.PAGE) "Carrier claims" else null })
    private val noopActions = FileActions({}, {}, {}, {}, delete = {})
    private val noImages = sh.liaison.mobile.threads.AttachmentImages { null }

    private fun shot(name: String, mainTag: String, content: @Composable () -> Unit) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                    Box(Modifier.fillMaxSize()) { content() }
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/p5shared_${name}_${variant.id}.png")
    }

    @Test
    fun attachmentsStripAndStaged() = shot("attachments", SharedTags.STRIP) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 16.dp)) {
            AttachmentStrip(SharedFixtures.FILES, noImages, onOpen = {}, onOpenImage = { _, _ -> }, modifier = Modifier.padding(horizontal = 16.dp))
            StagedFiles(SharedFixtures.STAGED, onRetry = {}, onRemove = {})
        }
    }

    @Test
    fun fileListLoaded() = shot("filelist", SharedTags.LIST) { FileList(FileListState.Loaded(SharedFixtures.FILES), offline = false, actions = noopActions, onRetry = {}) }

    @Test
    fun fileListFailedOffline() = shot("filelist_failed", SharedTags.LIST_FAILED) { FileList(FileListState.Failed, offline = true, actions = noopActions, onRetry = {}) }

    @Test
    fun shareSheetOwner() = shot("share_owner", SharedTags.SHARE_DONE) {
        ShareSheetContent("Share \"Return policy\"", ShareOptions.of(ShareResource.KNOWLEDGE_DOCUMENT), SharedFixtures.sheet(), offline = false, selfId = "me", actions = ShareSheetActions({}, {}, {}, {}, onCopyLink = {}))
    }

    @Test
    fun shareSheetReadOnly() = shot("share_readonly", SharedTags.SHARE_OWNER_ONLY) {
        ShareSheetContent("Share Sales board", ShareOptions.of(ShareResource.DASHBOARD), SharedFixtures.sheet(canManage = false), offline = false, selfId = "me", actions = ShareSheetActions({}, {}, {}, {}, onCopyLink = null))
    }

    @Test
    fun markdownRead() = shot("markdown", SharedTags.MARKDOWN) {
        Box(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) { MarkdownView(SharedFixtures.BODY, links, onToggleTask = { _, _, _ -> }) }
    }

    @Test
    fun markdownEditor() = shot("editor", SharedTags.EDITOR) {
        val state = remember { MarkdownEditorState(SharedFixtures.BODY) }
        Box(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) { MarkdownEditor(state, links) }
    }

    @Test
    fun markdownSource() = shot("editor_source", SharedTags.SOURCE) {
        val state = remember { MarkdownEditorState("```\nnever closed\nfence") }
        Box(Modifier.padding(16.dp)) { MarkdownEditor(state, links) }
    }
}
