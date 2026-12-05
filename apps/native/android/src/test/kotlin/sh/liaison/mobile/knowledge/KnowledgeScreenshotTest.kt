// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.knowledge

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import com.github.takahirom.roborazzi.captureRoboImage
import java.time.Instant
import java.time.ZoneOffset
import java.util.TimeZone
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.core.knowledge.ImportAccess
import sh.liaison.core.knowledge.SaveState
import sh.liaison.core.knowledge.SavedPage
import sh.liaison.core.knowledge.SaverStatus
import sh.liaison.core.knowledge.SearchState
import sh.liaison.core.knowledge.SyncedSourceForm
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics
import sh.liaison.mobile.shared.MarkdownEditorState
import sh.liaison.mobile.shared.MarkdownLinks
import sh.liaison.mobile.shell.LocalNow
import sh.liaison.mobile.shell.LocalZone

/**
 * The knowledge screens in light/dark at font scale 1.0 and 2.0, with the kit's semantics
 * contract (every control tagged and named, no text clipped). Clock and zone pinned (UTC).
 * Goldens: src/test/screenshots/p5knowledge_*.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class KnowledgeScreenshotTest(private val variant: KitVariant) {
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

    private val links = MarkdownLinks(pageTitle = { "Carrier claims" })
    private val homeActions = KnowledgeHomeActions({}, {}, {}, {}, {}, {}, {}, {}, {}, { _, _ -> }, {}, {}, {}, {}, {}, {}, {}, {})
    private val docActions = DocumentActions({}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, { _, _ -> }, {})

    private fun shot(name: String, mainTag: String, content: @Composable () -> Unit) {
        compose.setContent {
            CompositionLocalProvider(LocalNow provides Instant.parse("2026-12-01T12:00:00Z"), LocalZone provides ZoneOffset.UTC) {
                LiaisonTheme(dynamicColor = false) {
                    Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                        Box(Modifier.fillMaxSize()) { content() }
                    }
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/p5knowledge_${name}_${variant.id}.png")
    }

    @Test
    fun home() = shot("home", KnowledgeTags.HOME) {
        KnowledgeHomeScreen(
            KnowledgeHomeState(home = Load(KnowledgeFixtures.snapshot, loading = false), permissions = KnowledgeFixtures.ALL, open = setOf(KnowledgeFixtures.FOLDER)),
            SearchState(),
            KnowledgeFixtures.ME,
            offline = false,
            actions = homeActions,
        )
    }

    @Test
    fun homeFailed() = shot("home_failed", KnowledgeTags.HOME_FAILED) {
        KnowledgeHomeScreen(KnowledgeHomeState(home = Load(null, loading = false, problem = sh.liaison.core.knowledge.KnowledgeProblem.Failed)), SearchState(), null, offline = false, actions = homeActions)
    }

    @Test
    fun document() = shot("document", KnowledgeTags.DOC) {
        val doc = KnowledgeFixtures.document()
        KnowledgeDocumentScreen(
            DocumentState(doc = Load(doc, loading = false), permissions = KnowledgeFixtures.ALL, title = doc.title, status = SaverStatus(SaveState.SAVED), backlinks = Load(emptyList(), loading = false)),
            remember { MarkdownEditorState(doc.body) },
            links,
            sources = null,
            editorName = { "Grace Hopper" },
            selfId = KnowledgeFixtures.ME,
            offline = false,
            actions = docActions,
        )
    }

    @Test
    fun documentConflict() = shot("document_conflict", KnowledgeTags.DOC_BANNER) {
        val doc = KnowledgeFixtures.document()
        KnowledgeDocumentScreen(
            DocumentState(
                doc = Load(doc, loading = false),
                permissions = KnowledgeFixtures.ALL,
                title = doc.title,
                status = SaverStatus(SaveState.CONFLICT, theirs = SavedPage(doc.id, doc.title, "Their text", 5, updatedBy = "u2")),
                banner = DocBanner.CONFLICT,
            ),
            remember { MarkdownEditorState(doc.body) },
            links,
            sources = null,
            editorName = { "Grace Hopper" },
            selfId = KnowledgeFixtures.ME,
            offline = true,
            actions = docActions,
        )
    }

    @Test
    fun conflictChoices() = shot("conflict_choices", KnowledgeTags.KEEP_MINE) { ConflictChoices("Grace Hopper", {}, {}, {}) }

    @Test
    fun syncedReader() = shot("document_synced", KnowledgeTags.DOC_SYNCED) {
        val doc = KnowledgeFixtures.document(canEdit = false, synced = true)
        KnowledgeDocumentScreen(
            DocumentState(doc = Load(doc, loading = false), permissions = KnowledgeFixtures.READER, title = doc.title),
            remember { MarkdownEditorState(doc.body) },
            links,
            sources = null,
            editorName = { null },
            selfId = KnowledgeFixtures.ME,
            offline = false,
            actions = docActions,
        )
    }

    @Test
    fun folder() = shot("folder", KnowledgeTags.FOLDER) {
        KnowledgeFolderScreen(FolderState(folder = Load(KnowledgeFixtures.folder, loading = false), permissions = KnowledgeFixtures.ALL), offline = false, links = links, actions = FolderActions({}, {}, {}, {}, {}, {}, {}, {}, {}, { _, _ -> }, {}, {}))
    }

    @Test
    fun trash() = shot("trash", KnowledgeTags.TRASH) {
        TrashScreen(TrashState(rows = Load(KnowledgeFixtures.trash, loading = false), admin = true), offline = false, actions = TrashActions({}, {}, {}, {}, {}))
    }

    @Test
    fun importPreview() = shot("import_preview", KnowledgeTags.IMPORT_PREVIEW) {
        KnowledgeImportScreen(
            ImportState(permissions = KnowledgeFixtures.ALL, ready = true, step = ImportStep.PREVIEW, fileName = "Export-2026.zip", fileSize = 48_000_000, preview = KnowledgeFixtures.preview, access = ImportAccess.VIEW),
            offline = false,
            actions = ImportActions({}, {}, {}, {}, {}, {}, {}, {}, {}),
        )
    }

    @Test
    fun syncedSources() = shot("synced_sources", KnowledgeTags.SOURCES) {
        SyncedSourcesScreen(SyncedSourcesState(rows = Load(KnowledgeFixtures.sources, loading = false), permissions = KnowledgeFixtures.ALL), KnowledgeFixtures.ME, offline = false, actions = SyncedSourcesActions({}, {}, {}, {}, {}))
    }

    @Test
    fun addSource() = shot("add_source", KnowledgeTags.ADD) {
        AddSourceScreen(AddSourceState(form = SyncedSourceForm(folderId = "0AB", displayName = "Manuals"), permissions = KnowledgeFixtures.READER, showProblem = true), offline = false, actions = AddSourceActions({}, {}, {}))
    }
}
