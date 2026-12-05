// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shared

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.files.PickedFile
import sh.liaison.core.files.StagedUploader
import sh.liaison.core.files.StagedUploads
import sh.liaison.core.markdown.SuggestTrigger
import sh.liaison.core.sharing.OrgAccess
import sh.liaison.core.sharing.ShareDraft
import sh.liaison.core.sharing.ShareOptions
import sh.liaison.core.sharing.ShareResource
import sh.liaison.core.sharing.ShareRole
import sh.liaison.mobile.designsystem.LiaisonTheme

/** The shared components' behaviour: staged files and the send, the share sheet's rules, the editor's edits. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class SharedUiTest {
    @get:Rule
    val compose = createComposeRule()

    private val links = MarkdownLinks(pageTitle = { if (it == SharedFixtures.PAGE) "Carrier claims" else null })

    private class GateUploader : StagedUploader {
        val gates = HashMap<String, CompletableDeferred<String>>()
        val discarded = ArrayList<String>()

        override suspend fun upload(file: PickedFile, ordinal: Long, onProgress: (Double) -> Unit): String = gates.getOrPut(file.name) { CompletableDeferred() }.await()

        override suspend fun discard(fileId: String): Boolean {
            discarded += fileId
            return true
        }

        override fun restart() = Unit
    }

    @Test
    fun aRemovedStagedFileIsAbsentFromTheSentPayload() {
        val uploader = GateUploader()
        var sent: List<String>? = null
        lateinit var staged: StagedUploads
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                val scope = rememberCoroutineScope()
                staged = remember { StagedUploads(scope, uploader) }
                val state by staged.state.collectAsState()
                Column {
                    StagedFiles(state, onRetry = staged::retry, onRemove = staged::remove)
                    Button(onClick = { staged.send(onFailed = {}) { sent = it } }, modifier = Modifier.testTag("send")) { Text("Send") }
                }
            }
        }
        compose.runOnIdle {
            staged.add(PickedFile("keep.pdf", "application/pdf", byteArrayOf(1)))
            staged.add(PickedFile("drop.pdf", "application/pdf", byteArrayOf(2)))
        }
        compose.waitForIdle()
        compose.runOnIdle {
            uploader.gates.getValue("keep.pdf").complete("f-keep")
            uploader.gates.getValue("drop.pdf").complete("f-drop")
        }
        compose.waitForIdle()
        compose.onNodeWithTag(SharedTags.stagedRemove("staged-2")).performClick()
        compose.onNodeWithTag("send").performClick()
        compose.waitForIdle()
        assertEquals(listOf("f-keep"), sent)
        assertEquals(listOf("f-drop"), uploader.discarded)
    }

    @Test
    fun aSendWhileUploadingIsQueuedThenGoes() {
        val uploader = GateUploader()
        var sent: List<String>? = null
        lateinit var staged: StagedUploads
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                val scope = rememberCoroutineScope()
                staged = remember { StagedUploads(scope, uploader) }
                val state by staged.state.collectAsState()
                StagedFiles(state, onRetry = staged::retry, onRemove = staged::remove)
            }
        }
        compose.runOnIdle {
            staged.add(PickedFile("a.pdf", "application/pdf", byteArrayOf(1)))
            staged.send(onFailed = {}) { sent = it }
        }
        compose.onNodeWithTag(SharedTags.QUEUED).assertIsDisplayed()
        assertEquals(null, sent)
        compose.runOnIdle { uploader.gates.getValue("a.pdf").complete("f-a") }
        compose.waitForIdle()
        assertEquals(listOf("f-a"), sent)
        compose.onNodeWithTag(SharedTags.QUEUED).assertDoesNotExist()
    }

    @Test
    fun aFailedListSaysSoAndNeverNoFilesYet() {
        compose.setContent { LiaisonTheme(dynamicColor = false) { FileList(FileListState.Failed, offline = false, actions = FileActions({}, {}, {}, {}), onRetry = {}) } }
        compose.onNodeWithTag(SharedTags.LIST_FAILED).assertIsDisplayed()
        compose.onNodeWithTag(SharedTags.LIST_EMPTY).assertDoesNotExist()
    }

    @Test
    fun deleteIsOfferedOnlyWhenTheHostAllowsItAndConfirmsTheFile() {
        var deleted: String? = null
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                FileList(FileListState.Loaded(SharedFixtures.FILES.take(1)), offline = false, actions = FileActions({}, {}, {}, {}, delete = { deleted = it.id }), onRetry = {})
            }
        }
        compose.onNodeWithTag(SharedTags.fileAction("f1", "menu")).performClick()
        compose.onNodeWithTag(SharedTags.fileAction("f1", "delete")).performClick()
        compose.onNodeWithText("Delete Returns-policy-2026.pdf?").assertIsDisplayed()
        compose.onNodeWithTag(SharedTags.fileAction("f1", "confirmDelete")).performClick()
        assertEquals("f1", deleted)
    }

    @Test
    fun aNonOwnerSeesTheReadViewWithoutControls() {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                ShareSheetContent("Share", ShareOptions.of(ShareResource.DASHBOARD), SharedFixtures.sheet(canManage = false), offline = false, selfId = "me", actions = ShareSheetActions({}, {}, {}, {}, null))
            }
        }
        compose.onNodeWithTag(SharedTags.SHARE_OWNER_ONLY).assertIsDisplayed()
        compose.onNodeWithTag(SharedTags.SHARE_ADD_PEOPLE).assertDoesNotExist()
        compose.onNodeWithTag(SharedTags.sharePersonRole("u1")).assertDoesNotExist()
        // Names, never ids.
        compose.onNodeWithText("Amina Cherif").assertIsDisplayed()
        compose.onNodeWithText("u1").assertDoesNotExist()
    }

    @Test
    fun anOwnerAddsSomeoneChangesARoleAndDoneSendsTheWholeSharing() {
        var state by mutableStateOf(SharedFixtures.sheet())
        var saved: ShareDraft? = null
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                ShareSheetContent(
                    "Share",
                    ShareOptions.of(ShareResource.KNOWLEDGE_DOCUMENT),
                    state,
                    offline = false,
                    selfId = "me",
                    actions = ShareSheetActions(onEdit = { f -> state = state.copy(draft = state.draft?.let(f)) }, onDone = { saved = state.draft }, onCancel = {}, onRetry = {}, onCopyLink = {}),
                )
            }
        }
        compose.onNodeWithTag(SharedTags.SHARE_ADD_PEOPLE).performClick()
        // The person sharing and people already added are not offered.
        compose.onNodeWithTag(SharedTags.sharePick("me")).assertDoesNotExist()
        compose.onNodeWithTag(SharedTags.sharePick("u1")).assertDoesNotExist()
        compose.onNodeWithTag(SharedTags.sharePick("u3")).performClick()
        compose.onNodeWithTag(SharedTags.sharePersonRole("u2")).performClick()
        compose.onNodeWithTag("${SharedTags.sharePersonRole("u2")}.editor").performClick()
        compose.onNodeWithTag(SharedTags.shareGeneral("clevel")).performScrollTo().performClick()
        compose.onNodeWithTag(SharedTags.SHARE_DONE).performClick()
        val d = saved!!
        assertEquals(listOf("u1" to ShareRole.EDITOR, "u2" to ShareRole.EDITOR, "u3" to ShareRole.VIEWER), d.current.users.map { it.userId to it.role })
        assertEquals(listOf("r1"), d.current.roles.map { it.roleId })
        assertEquals(OrgAccess.VIEWER, d.current.orgAccess)
        assertEquals("clevel", d.current.variant)
    }

    @Test
    fun aFailedSaveKeepsTheSheetAndTheChoices() {
        val draft = SharedFixtures.sheet().draft!!.removePerson("u2")
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                ShareSheetContent("Share", ShareOptions.of(ShareResource.DASHBOARD), SharedFixtures.sheet().copy(draft = draft, saveProblem = ShareProblem.FAILED), offline = false, selfId = "me", actions = ShareSheetActions({}, {}, {}, {}, null))
            }
        }
        compose.onNodeWithTag(SharedTags.SHARE_SAVE_ERROR).assertIsDisplayed()
        compose.onNodeWithTag(SharedTags.sharePerson("u2")).assertDoesNotExist()
        compose.onNodeWithTag(SharedTags.sharePerson("u1")).assertIsDisplayed()
    }

    @Test
    fun anUntouchedPageSavesItsTextByteForByte() {
        lateinit var state: MarkdownEditorState
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                state = remember { MarkdownEditorState(SharedFixtures.BODY) }
                MarkdownEditor(state, links)
            }
        }
        compose.waitForIdle()
        assertEquals(SharedFixtures.BODY, state.markdown())
        assertFalse(state.sourceMode)
    }

    @Test
    fun typingRewritesOnlyItsBlockAndTasksTick() {
        lateinit var state: MarkdownEditorState
        val body = "# Title ~x~  \n\nFirst paragraph.\n\n- [ ] Check\n\n| a |  b |\n|---|---|\n| 1 |  2 |"
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                state = remember { MarkdownEditorState(body) }
                MarkdownEditor(state, links)
            }
        }
        val para = state.doc.visibleBlocks[1].id
        compose.onNodeWithTag(SharedTags.segment(para, 0)).performTextReplacement("First paragraph, edited.")
        val list = state.doc.visibleBlocks[2].id
        compose.onNodeWithTag(SharedTags.task(list, 0)).performClick()
        compose.waitForIdle()
        assertEquals("# Title ~x~  \n\nFirst paragraph, edited.\n\n- [x] Check\n\n| a |  b |\n|---|---|\n| 1 |  2 |", state.markdown())
        // The table is kept as it is, with Edit as text.
        compose.onNodeWithTag(SharedTags.locked(state.doc.visibleBlocks[3].id)).assertIsDisplayed()
    }

    @Test
    fun theSlashBarConvertsTheBlock() {
        lateinit var state: MarkdownEditorState
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                state = remember { MarkdownEditorState("Intro\n\nCall the carrier") }
                Column {
                    MarkdownEditor(state, links)
                    SuggestBar(state, EditorSources(search = { _, _ -> emptyList() }))
                }
            }
        }
        val b = state.doc.visibleBlocks[1].id
        compose.onNodeWithTag(SharedTags.segment(b, 0)).performTextReplacement("Call the carrier /head")
        compose.waitForIdle()
        assertTrue(state.suggest != null)
        compose.onNodeWithTag(SharedTags.suggestion("heading2")).performClick()
        compose.waitForIdle()
        assertEquals("Intro\n\n## Call the carrier", state.markdown())
    }

    @Test
    fun theAtBarLinksAPageAsItsBareToken() {
        lateinit var state: MarkdownEditorState
        var asked: Pair<SuggestTrigger, String>? = null
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                state = remember { MarkdownEditorState("See") }
                Column {
                    MarkdownEditor(state, links)
                    SuggestBar(state, EditorSources(search = { t, q -> asked = t to q; listOf(Suggestion(Suggestion.Kind.PAGE, SharedFixtures.PAGE, "Carrier claims")) }))
                }
            }
        }
        val b = state.doc.visibleBlocks[0].id
        compose.onNodeWithTag(SharedTags.segment(b, 0)).performTextReplacement("See [[Carr")
        compose.waitForIdle()
        compose.onNodeWithTag(SharedTags.suggestion(SharedFixtures.PAGE)).performClick()
        compose.waitForIdle()
        assertEquals(SuggestTrigger.BRACKETS to "Carr", asked)
        assertEquals("See [](knowledge:document:${SharedFixtures.PAGE}) ", state.markdown())
    }

    @Test
    fun sourceModeShowsTheWholeTextAndComesBack() {
        lateinit var state: MarkdownEditorState
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                state = remember { MarkdownEditorState("# A\n\nB") }
                MarkdownEditor(state, links)
            }
        }
        compose.onNodeWithTag(SharedTags.SOURCE_TOGGLE).performClick()
        compose.onNodeWithTag(SharedTags.SOURCE).assertIsDisplayed()
        compose.onNodeWithTag(SharedTags.SOURCE).performTextInput("!")
        compose.onNodeWithTag(SharedTags.SOURCE_TOGGLE).performClick()
        compose.onNodeWithTag(SharedTags.EDITOR).assertIsDisplayed()
        assertTrue(state.markdown().contains("!"))
    }

    @Test
    fun aBodyTheEditorCannotTieOpensAsText() {
        lateinit var state: MarkdownEditorState
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                state = remember { MarkdownEditorState("```\nnever closed") }
                MarkdownEditor(state, links)
            }
        }
        compose.onNodeWithTag(SharedTags.SOURCE).assertIsDisplayed()
        assertTrue(state.sourceMode)
        assertEquals("```\nnever closed", state.markdown())
    }
}
