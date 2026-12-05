// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.knowledge

import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.width
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.knowledge.KnowledgeProblem
import sh.liaison.core.knowledge.SaveState
import sh.liaison.core.knowledge.SavedPage
import sh.liaison.core.knowledge.SaverStatus
import sh.liaison.core.knowledge.SearchState
import sh.liaison.core.knowledge.SyncedSourceForm
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.RouteResult
import sh.liaison.core.routing.Router
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.shared.MarkdownEditorState
import sh.liaison.mobile.shared.MarkdownLinks
import sh.liaison.mobile.shell.AppSettingsRoute
import sh.liaison.mobile.shell.AppTab
import sh.liaison.mobile.shell.Routes
import sh.liaison.mobile.shell.WorkRoute
import sh.liaison.mobile.shell.YouRoute

/** The knowledge screens' rules: what each permission shows, confirms naming the target, failures never empty. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class KnowledgeUiTest {
    @get:Rule
    val compose = createComposeRule()

    private fun homeActions(calls: MutableList<String>) = KnowledgeHomeActions(
        onBack = {}, onRetry = { calls += "retry" }, onOpenPage = { calls += "page:$it" }, onOpenFolder = { calls += "folder:$it" },
        onOpenSourceLink = {}, onOpenRemote = {}, onToggle = { calls += "toggle:$it" }, onReviewOnly = { calls += "review:$it" },
        onNewPage = { calls += "newPage" }, onNewFolder = { n, s -> calls += "folder:$n:$s" }, onCreateFrom = { calls += "createFrom" },
        onImport = { calls += "import" }, onTrash = {}, onSyncedSources = {}, onSearch = { calls += "search:$it" }, onLoadMore = {}, onRetrySearch = {}, onRetrySource = {},
    )

    @Test
    fun aHomeLoadFailureIsAnErrorWithRetryNeverAnEmptyHome() {
        val calls = ArrayList<String>()
        compose.setContent { LiaisonTheme(dynamicColor = false) { KnowledgeHomeScreen(KnowledgeHomeState(home = Load(null, loading = false, problem = KnowledgeProblem.Failed)), SearchState(), null, false, homeActions(calls)) } }
        compose.onNodeWithTag(KnowledgeTags.HOME_FAILED).assertIsDisplayed()
        compose.onNodeWithTag(KnowledgeTags.HOME_EMPTY).assertDoesNotExist()
        compose.onNodeWithTag(sh.liaison.mobile.designsystem.KitTags.ERROR_STATE_RETRY).performClick()
        assertEquals(listOf("retry"), calls)
    }

    @Test
    fun importAndNewAreAbsentWithoutTheirScopes() {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                KnowledgeHomeScreen(KnowledgeHomeState(home = Load(KnowledgeFixtures.snapshot, loading = false), permissions = KnowledgeFixtures.READER), SearchState(), KnowledgeFixtures.ME, false, homeActions(ArrayList()))
            }
        }
        compose.onNodeWithTag(KnowledgeTags.IMPORT).assertDoesNotExist()
        compose.onNodeWithTag(KnowledgeTags.NEW_MENU).assertDoesNotExist()
        compose.onNodeWithTag(KnowledgeTags.CREATE_FROM).assertIsDisplayed()
    }

    @Test
    fun theTreeOpensFoldersAndTheReviewChipFilters() {
        val calls = ArrayList<String>()
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                KnowledgeHomeScreen(KnowledgeHomeState(home = Load(KnowledgeFixtures.snapshot, loading = false), permissions = KnowledgeFixtures.ALL), SearchState(), KnowledgeFixtures.ME, false, homeActions(calls))
            }
        }
        compose.onNodeWithTag(KnowledgeTags.folder(KnowledgeFixtures.FOLDER)).performClick()
        compose.onNodeWithTag(KnowledgeTags.folderToggle(KnowledgeFixtures.FOLDER)).performClick()
        compose.onNode(hasScrollAction()).performScrollToNode(hasTestTag(KnowledgeTags.REVIEW_CHIP))
        compose.onNodeWithTag(KnowledgeTags.REVIEW_CHIP).performClick()
        compose.onNode(hasScrollAction()).performScrollToNode(hasTestTag(KnowledgeTags.IMPORT))
        compose.onNodeWithTag(KnowledgeTags.IMPORT).performClick()
        assertEquals(listOf("folder:${KnowledgeFixtures.FOLDER}", "toggle:${KnowledgeFixtures.FOLDER}", "review:true", "import"), calls)
    }

    @Test
    fun aSearchFailureIsNotNoResults() {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                KnowledgeHomeScreen(KnowledgeHomeState(home = Load(KnowledgeFixtures.snapshot, loading = false)), SearchState(query = "x", failed = true), KnowledgeFixtures.ME, false, homeActions(ArrayList()))
            }
        }
        compose.onNodeWithTag(KnowledgeTags.SEARCH_FAILED).assertIsDisplayed()
        compose.onNodeWithTag(KnowledgeTags.SEARCH_EMPTY).assertDoesNotExist()
    }

    private fun docActions(calls: MutableList<String>) = DocumentActions(
        onBack = {}, onRetry = {}, onTitle = { calls += "title:$it" }, onVerify = { calls += "verify" }, onShare = {}, onCopyLink = {}, onMoveOpen = {}, onMove = {},
        onHistory = {}, onTrash = { calls += "trash" }, onKeepMine = { calls += "keepMine" }, onTakeTheirs = { calls += "takeTheirs" }, onDismissRestored = {},
        onOpenBacklink = { _, _ -> }, onOpenOriginal = {},
    )

    @Test
    fun aReaderGetsNoEditorMoveOrTrash() {
        val doc = KnowledgeFixtures.document(canEdit = false)
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                KnowledgeDocumentScreen(DocumentState(doc = Load(doc, loading = false), permissions = KnowledgeFixtures.READER, title = doc.title), remember { MarkdownEditorState(doc.body) }, MarkdownLinks(), null, { null }, null, false, docActions(ArrayList()))
            }
        }
        compose.onNodeWithTag(KnowledgeTags.DOC_ACTIONS).performClick()
        compose.onNodeWithTag(KnowledgeTags.DOC_SHARE).assertIsDisplayed()
        compose.onNodeWithTag(KnowledgeTags.DOC_MOVE).assertDoesNotExist()
        compose.onNodeWithTag(KnowledgeTags.DOC_TRASH).assertDoesNotExist()
        compose.onNodeWithTag(KnowledgeTags.DOC_VERIFY).assertDoesNotExist()
        compose.onNodeWithTag(sh.liaison.mobile.shared.SharedTags.EDITOR).assertDoesNotExist()
    }

    @Test
    fun aGoneOrForbiddenPageSaysSoAndOffersClose() {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                KnowledgeDocumentScreen(DocumentState(doc = Load(null, loading = false, problem = KnowledgeProblem.NoAccess)), remember { MarkdownEditorState("") }, MarkdownLinks(), null, { null }, null, false, docActions(ArrayList()))
            }
        }
        compose.onNodeWithTag(KnowledgeTags.DOC_NO_ACCESS).assertIsDisplayed()
        compose.onNodeWithTag(KnowledgeTags.DOC_FAILED).assertDoesNotExist()
    }

    @Test
    fun aConflictIsResolvedOnlyByTheChoiceMade() {
        val calls = ArrayList<String>()
        val doc = KnowledgeFixtures.document()
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                KnowledgeDocumentScreen(
                    DocumentState(doc = Load(doc, loading = false), permissions = KnowledgeFixtures.ALL, title = doc.title, status = SaverStatus(SaveState.CONFLICT, theirs = SavedPage(doc.id, doc.title, "Theirs", 5)), banner = DocBanner.CONFLICT),
                    remember { MarkdownEditorState(doc.body) }, MarkdownLinks(), null, { "Grace" }, null, false, docActions(calls),
                )
            }
        }
        assertTrue(calls.isEmpty())
        compose.onNodeWithTag(KnowledgeTags.DOC_CHOOSE).performClick()
        compose.onNodeWithTag(KnowledgeTags.KEEP_MINE).performClick()
        assertEquals(listOf("keepMine"), calls)
    }

    @Test
    fun deleteForGoodIsForAdministratorsAndConfirmsByName() {
        val deleted = ArrayList<String>()
        val admin = mutableStateOf(false)
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                TrashScreen(TrashState(rows = Load(KnowledgeFixtures.trash, loading = false), admin = admin.value), false, TrashActions({}, {}, {}, {}, { deleted += it.id }))
            }
        }
        compose.onNodeWithTag(KnowledgeTags.trashDelete("t1")).assertDoesNotExist()
        admin.value = true
        compose.onNodeWithTag(KnowledgeTags.trashDelete("t1")).performClick()
        compose.onNodeWithText("Delete \"Old pricing\" for good?").assertExists()
        compose.onNodeWithTag(KnowledgeTags.TRASH_DELETE_CONFIRM).performClick()
        assertEquals(listOf("t1"), deleted)
    }

    @Test
    fun removingASyncedSourceConfirmsAndAFailureIsNotEmpty() {
        val removed = ArrayList<String>()
        val state = mutableStateOf(SyncedSourcesState(rows = Load(null, loading = false, problem = KnowledgeProblem.Failed)))
        compose.setContent { LiaisonTheme(dynamicColor = false) { SyncedSourcesScreen(state.value, KnowledgeFixtures.ME, false, SyncedSourcesActions({}, {}, {}, {}, { removed += it.id })) } }
        compose.onNodeWithTag(KnowledgeTags.SOURCES_FAILED).assertIsDisplayed()
        compose.onNodeWithTag(KnowledgeTags.SOURCES_EMPTY).assertDoesNotExist()
        state.value = SyncedSourcesState(rows = Load(KnowledgeFixtures.sources, loading = false), permissions = KnowledgeFixtures.READER)
        // An organization source without the scope: no Sync now, no Remove.
        compose.onNodeWithTag(KnowledgeTags.sourceRemove("s2")).assertDoesNotExist()
        compose.onNodeWithTag(KnowledgeTags.sourceRemove("s1")).performClick()
        compose.onNodeWithTag(KnowledgeTags.SOURCE_REMOVE_SYNC_CONFIRM).performClick()
        assertEquals(listOf("s1"), removed)
    }

    @Test
    fun sharedWithOrgIsAbsentWithoutTheScopeAndSaysWhy() {
        val edits = ArrayList<SyncedSourceForm>()
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                AddSourceScreen(AddSourceState(permissions = KnowledgeFixtures.READER), false, AddSourceActions({}, { f -> edits += f(SyncedSourceForm()) }, {}))
            }
        }
        compose.onNodeWithTag(KnowledgeTags.ADD_SHARED).assertDoesNotExist()
        compose.onNodeWithTag(KnowledgeTags.ADD_NO_ORG).assertExists()
        compose.onNodeWithTag(KnowledgeTags.ADD_FOLDER).performTextInput("0AB-xyz_12345")
        assertEquals("0AB-xyz_12345", edits.last().folderId)
    }

    @Test
    fun knowledgeLinksLandUnderWorkAndAddSourceUnderYou() {
        fun plan(d: Destination) = Routes.plan(RouteResult.Open(null, d, Router.backStackFor(d)))
        val doc = plan(Destination.KnowledgeDocument("d1"))
        assertEquals(AppTab.WORK, doc.tab)
        assertEquals(listOf(WorkRoute, KnowledgeHomeRoute, KnowledgeDocumentRoute("d1")), doc.routes)
        val add = plan(Destination.KnowledgeSyncedSourceAdd)
        assertEquals(AppTab.YOU, add.tab)
        assertEquals(listOf(YouRoute, AppSettingsRoute("knowledge", "synced-sources"), KnowledgeAddSourceRoute), add.routes)
        assertEquals(AppTab.WORK, Routes.tabOfRoute(KnowledgeFolderRoute("f")))
    }

    @Test
    @Config(qualifiers = "w1280dp-h800dp-xhdpi")
    fun aTabletPageReadsAtTheWebsWidthWithoutABackBesideTheList() {
        // P8-F31: a page pushed full width over Knowledge, its lines running across the window.
        val doc = KnowledgeFixtures.document(canEdit = false)
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                KnowledgeDocumentScreen(DocumentState(doc = Load(doc, loading = false), permissions = KnowledgeFixtures.READER, title = doc.title), remember { MarkdownEditorState(doc.body) }, MarkdownLinks(), null, { null }, null, false, docActions(ArrayList()), showBack = false)
            }
        }
        val body = compose.onNodeWithTag(KnowledgeTags.DOC_BODY).getUnclippedBoundsInRoot()
        assertTrue("the text column is capped: ${body.width}", body.width <= READING_WIDTH)
        assertTrue("and centred: ${body.left}", body.left > 200.dp)
        compose.onNodeWithTag(sh.liaison.mobile.ui.AppTags.BACK).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w400dp-h860dp-xhdpi")
    fun aPhonePageUsesTheWholeWidthAndKeepsItsBack() {
        val doc = KnowledgeFixtures.document(canEdit = false)
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                KnowledgeDocumentScreen(DocumentState(doc = Load(doc, loading = false), permissions = KnowledgeFixtures.READER, title = doc.title), remember { MarkdownEditorState(doc.body) }, MarkdownLinks(), null, { null }, null, false, docActions(ArrayList()))
            }
        }
        val body = compose.onNodeWithTag(KnowledgeTags.DOC_BODY).getUnclippedBoundsInRoot()
        assertEquals("the window less the 16 dp margins", 368.dp, body.width)
        compose.onNodeWithTag(sh.liaison.mobile.ui.AppTags.BACK).assertIsDisplayed()
    }
}
