// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.knowledge

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import sh.liaison.core.api.ApiError

/** The page autosave (web `autosave.ts`): debounce, revision, 409 handling, retries, drafts. */
@OptIn(ExperimentalCoroutinesApi::class)
class PageSaverTest {
    private class FakeApi : PageSaveApi {
        var stored = SavedPage("d1", "Policy", "Line one\nLine two", 3)
        val saves = ArrayList<Triple<PageText, Long, Boolean>>()
        val asides = ArrayList<Pair<PageText, Long>>()
        var failNext: MutableList<Exception> = ArrayList()
        var asideFails = false

        override suspend fun save(docId: String, text: PageText, revision: Long, session: String, fresh: Boolean): SavedPage {
            saves += Triple(text, revision, fresh)
            failNext.removeFirstOrNull()?.let { throw it }
            if (revision != stored.revision && !fresh) throw ApiError.Http(409, "CONFLICT", "conflict", null)
            stored = SavedPage(docId, text.title, text.body, stored.revision + 1)
            return stored
        }

        override suspend fun read(docId: String): SavedPage = stored

        override suspend fun keepAside(docId: String, text: PageText, baseRevision: Long, session: String) {
            if (asideFails) throw ApiError.Offline(null, null)
            asides += text to baseRevision
        }
    }

    private class MapDrafts : PageDrafts {
        val map = HashMap<String, PageDraft>()

        override fun get(docId: String) = map[docId]

        override fun put(draft: PageDraft) {
            map[draft.docId] = draft
        }

        override fun remove(docId: String) {
            map.remove(docId)
        }

        override fun all() = map.values.toList()
    }

    private class Editor(var text: PageText)

    private fun TestScope.saver(
        api: FakeApi,
        editor: Editor,
        drafts: PageDrafts? = MapDrafts(),
        onMerged: (PageText, SavedPage) -> Boolean = { m, _ -> editor.text = m; true },
    ) = PageSaver(
        docId = "d1",
        base = api.stored,
        read = { editor.text },
        api = api,
        scope = backgroundScope,
        drafts = drafts,
        untitled = { "Untitled" },
        now = { 1_000 },
        session = "s1",
        onMerged = onMerged,
    )

    @Test
    fun anEditSavesAfterAQuietSecondWithItsRevision() = runTest {
        val api = FakeApi()
        val editor = Editor(api.stored.text)
        val saver = saver(api, editor)
        editor.text = PageText("Policy", "Line one\nLine two!")
        saver.edit()
        advanceTimeBy(900)
        runCurrent()
        assertTrue(api.saves.isEmpty())
        advanceTimeBy(200)
        runCurrent()
        assertEquals(1, api.saves.size)
        assertEquals(3L, api.saves.single().second)
        assertEquals(SaveState.SAVED, saver.status.value.state)
        assertEquals(4L, saver.revision)
    }

    @Test
    fun steadyTypingStillSavesWithinTheMaxWait() = runTest {
        val api = FakeApi()
        val editor = Editor(api.stored.text)
        val saver = saver(api, editor)
        repeat(20) { i ->
            editor.text = PageText("Policy", "Line one\nLine two $i")
            saver.edit()
            advanceTimeBy(500)
            runCurrent()
        }
        assertTrue(api.saves.isNotEmpty(), "a save went out before the typing stopped")
    }

    @Test
    fun anUntouchedPageIsNeverSent() = runTest {
        val api = FakeApi()
        val editor = Editor(api.stored.text)
        val saver = saver(api, editor)
        saver.edit()
        settle()
        assertTrue(api.saves.isEmpty())
        assertEquals(SaveState.SAVED, saver.status.value.state)
    }

    @Test
    fun aLostAnswerThatSavedIsAcceptedNotAConflict() = runTest {
        val api = FakeApi()
        val editor = Editor(api.stored.text)
        val saver = saver(api, editor)
        editor.text = PageText("Policy", "New body")
        // The server stored it, the answer was lost: the resend meets a 409 on the same text.
        api.stored = SavedPage("d1", "Policy", "New body", 4)
        saver.edit()
        settle()
        assertEquals(SaveState.SAVED, saver.status.value.state)
        assertEquals(4L, saver.revision)
    }

    @Test
    fun editsToDifferentBlocksAreMergedAndResent() = runTest {
        val api = FakeApi()
        val editor = Editor(api.stored.text)
        var merged: PageText? = null
        val saver = saver(api, editor, onMerged = { m, _ -> merged = m; editor.text = m; true })
        api.stored = SavedPage("d1", "Policy", "Line one CHANGED\nLine two", 4)
        editor.text = PageText("Policy", "Line one\nLine two MINE")
        saver.edit()
        settle()
        assertEquals(PageText("Policy", "Line one CHANGED\nLine two MINE"), merged)
        assertEquals(SaveState.SAVED, saver.status.value.state)
        assertEquals("Line one CHANGED\nLine two MINE", api.stored.body)
    }

    @Test
    fun editsToTheSameBlockAreAConflictAndNothingMoreIsSent() = runTest {
        val api = FakeApi()
        val editor = Editor(api.stored.text)
        val drafts = MapDrafts()
        val saver = saver(api, editor, drafts)
        api.stored = SavedPage("d1", "Policy", "Line one THEIRS\nLine two", 4, updatedBy = "u2")
        editor.text = PageText("Policy", "Line one MINE\nLine two")
        saver.edit()
        settle()
        val status = saver.status.value
        assertEquals(SaveState.CONFLICT, status.state)
        assertEquals("Line one THEIRS\nLine two", status.theirs?.body)
        val sent = api.saves.size
        editor.text = PageText("Policy", "Line one MINE more")
        saver.edit()
        settle()
        assertEquals(sent, api.saves.size, "a conflict sends nothing until the person chooses")
        // The text is kept on the device meanwhile.
        assertEquals("Line one MINE more", drafts.get("d1")?.body)
    }

    @Test
    fun keepMineWritesOverTheirRevision() = runTest {
        val api = FakeApi()
        val editor = Editor(api.stored.text)
        val saver = saver(api, editor)
        api.stored = SavedPage("d1", "Policy", "Line one THEIRS\nLine two", 4)
        editor.text = PageText("Policy", "Line one MINE\nLine two")
        saver.edit()
        settle()
        val theirs = assertNotNull(saver.status.value.theirs)
        saver.keepMine(theirs.revision)
        settle()
        assertEquals(SaveState.SAVED, saver.status.value.state)
        assertEquals("Line one MINE\nLine two", api.stored.body)
        assertTrue(api.saves.last().third, "keep mine sends fresh=1")
    }

    @Test
    fun takeTheirsKeepsMyTextAsideFirst() = runTest {
        val api = FakeApi()
        val editor = Editor(api.stored.text)
        val saver = saver(api, editor)
        api.stored = SavedPage("d1", "Policy", "Line one THEIRS\nLine two", 4)
        editor.text = PageText("Policy", "Line one MINE\nLine two")
        saver.edit()
        settle()
        val theirs = assertNotNull(saver.status.value.theirs)
        // Could not be kept aside: nothing changes.
        api.asideFails = true
        assertFalse(saver.takeTheirs(theirs))
        assertEquals(SaveState.CONFLICT, saver.status.value.state)
        api.asideFails = false
        assertTrue(saver.takeTheirs(theirs))
        assertEquals("Line one MINE\nLine two", api.asides.single().first.body)
        assertEquals(SaveState.SAVED, saver.status.value.state)
        assertEquals(4L, saver.revision)
    }

    @Test
    fun noAnswerRetriesWithBackoffAndKeepsTheDraft() = runTest {
        val api = FakeApi()
        val editor = Editor(api.stored.text)
        val drafts = MapDrafts()
        val saver = saver(api, editor, drafts)
        api.failNext = mutableListOf(ApiError.Offline(null, null), ApiError.Http(503, null, "down", null))
        editor.text = PageText("Policy", "Offline text")
        saver.edit()
        advanceTimeBy(1_100)
        runCurrent()
        assertEquals(SaveState.OFFLINE, saver.status.value.state)
        assertEquals("Offline text", drafts.get("d1")?.body)
        advanceTimeBy(1_100)
        runCurrent()
        assertEquals(SaveState.ERROR, saver.status.value.state)
        advanceTimeBy(2_100)
        runCurrent()
        assertEquals(SaveState.SAVED, saver.status.value.state)
        assertNull(drafts.get("d1"), "a landed save drops the draft")
    }

    @Test
    fun aGoneOrForbiddenPageStopsSaving() = runTest {
        val api = FakeApi()
        val editor = Editor(api.stored.text)
        val saver = saver(api, editor)
        api.failNext = mutableListOf(ApiError.Http(403, "FORBIDDEN", "no", null))
        editor.text = PageText("Policy", "x")
        saver.edit()
        settle()
        assertEquals(SaveState.NO_ACCESS, saver.status.value.state)
        saver.edit()
        settle()
        assertEquals(1, api.saves.size)
    }

    @Test
    fun tooLongTextIsNotSent() = runTest {
        val api = FakeApi()
        val editor = Editor(api.stored.text)
        val saver = saver(api, editor)
        editor.text = PageText("T".repeat(241), "b")
        saver.edit()
        settle()
        assertEquals(SaveState.TITLE_TOO_LONG, saver.status.value.state)
        assertEquals(241, saver.status.value.size)
        assertTrue(api.saves.isEmpty())
    }

    @Test
    fun anEmptyTitleIsStoredAsUntitled() = runTest {
        val api = FakeApi()
        val editor = Editor(api.stored.text)
        val saver = saver(api, editor)
        editor.text = PageText("  ", "Line one\nLine two")
        saver.edit()
        settle()
        assertEquals("Untitled", api.saves.single().first.title)
    }

    @Test
    fun closingKeepsUnsavedTextAsADraftAndSendsNothingAfter() = runTest {
        val api = FakeApi()
        val editor = Editor(api.stored.text)
        val drafts = MapDrafts()
        val saver = saver(api, editor, drafts)
        editor.text = PageText("Policy", "Unsaved")
        saver.edit()
        saver.close()
        settle()
        assertTrue(api.saves.isEmpty(), "a closed page sends nothing in the background")
        assertEquals(PageDraft("d1", "Policy", "Unsaved", 3, 1_000), drafts.get("d1"))
    }

    @Test
    fun aDraftOnTheSameRevisionIsRestoredAnOlderOneIsAConflict() {
        val stored = SavedPage("d1", "Policy", "Body", 5)
        assertEquals(DraftOutcome.None, DraftOutcome.of(null, stored))
        assertEquals(DraftOutcome.None, DraftOutcome.of(PageDraft("d1", "Policy", "Body", 2, 0), stored))
        val same = PageDraft("d1", "Policy", "Body more", 5, 0)
        assertEquals(DraftOutcome.Restore(same), DraftOutcome.of(same, stored))
        val older = PageDraft("d1", "Policy", "Body more", 4, 0)
        assertEquals(DraftOutcome.Conflict(older), DraftOutcome.of(older, stored))
    }

    @Test
    fun aRemoteRevisionIsShownOnlyWithNothingUnsaved() = runTest {
        val api = FakeApi()
        val editor = Editor(api.stored.text)
        val saver = saver(api, editor)
        assertTrue(saver.adoptRemote(SavedPage("d1", "Policy", "Remote", 4)))
        assertEquals(4L, saver.revision)
        assertFalse(saver.adoptRemote(SavedPage("d1", "Policy", "Older", 3)))
        editor.text = PageText("Policy", "Mine")
        saver.edit()
        assertFalse(saver.adoptRemote(SavedPage("d1", "Policy", "Remote 2", 6)))
    }

    /** Background work (the saver's and the search's timers) does not count as busy for advanceUntilIdle. */
    private fun TestScope.settle() {
        advanceTimeBy(60_000)
        runCurrent()
    }
}
