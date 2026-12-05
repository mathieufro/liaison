// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.p3

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.mobile.app.AttentionRow
import sh.liaison.mobile.bugreport.BugReportScreen
import sh.liaison.mobile.bugreport.BugReportState
import sh.liaison.mobile.bugreport.BugReportTags
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.home.HomeActions
import sh.liaison.mobile.home.HomeFeedScreen
import sh.liaison.mobile.home.HomeNotice
import sh.liaison.mobile.home.HomeSections
import sh.liaison.mobile.home.HomeSlice
import sh.liaison.mobile.home.HomeTags
import sh.liaison.mobile.home.LocalGreetingHour
import sh.liaison.mobile.search.SearchScreen
import sh.liaison.mobile.search.SearchState
import sh.liaison.mobile.search.SearchTags
import sh.liaison.mobile.sessions.SessionActions
import sh.liaison.mobile.sessions.SessionScreen
import sh.liaison.mobile.sessions.SessionState
import sh.liaison.mobile.sessions.SessionTags
import sh.liaison.mobile.shell.LocalZone
import sh.liaison.mobile.ui.AppTags

/** What a tap does on the P3 screens (the models are tested in P3ModelsTest). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class P3UiTest {
    @get:Rule
    val compose = createComposeRule()

    private fun set(content: @Composable () -> Unit) =
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                CompositionLocalProvider(LocalZone provides java.time.ZoneOffset.UTC, LocalGreetingHour provides 15) { content() }
            }
        }

    @Test
    fun homeRowsOpenMarkReadFromTheirMenuAndMarkAllReadsTheSlice() {
        val opened = mutableListOf<String>()
        val read = mutableListOf<String>()
        var all = 0
        var selected: HomeSlice? = null
        set {
            HomeFeedScreen(
                P3Samples.FEED,
                HomeSections.of(P3Samples.ROWS),
                P3Samples.UI,
                emptyList(),
                "Ada",
                offline = false,
                actions = HomeActions(
                    onOpen = { opened += it.id },
                    onRefresh = {},
                    onSelect = { selected = it },
                    onMarkAll = { all++ },
                    onMarkRead = { r: AttentionRow -> read += r.id },
                    onUndo = {},
                    onDismissNotice = {},
                    onDecide = { _, _ -> },
                    onEditDecision = {},
                    onOpenBrief = {},
                    onSetUpBrief = {},
                ),
            )
        }
        compose.onNodeWithTag(HomeTags.LIST).performScrollToNode(hasTestTag(HomeTags.row("a1")))
        compose.onNodeWithTag(HomeTags.row("a1")).performClick()
        compose.onNodeWithTag(HomeTags.LIST).performScrollToNode(hasTestTag(HomeTags.rowMenu("a3")))
        compose.onNodeWithTag(HomeTags.rowMenu("a3")).performClick()
        compose.onNodeWithTag(HomeTags.rowMarkRead("a3")).performClick()
        compose.onNodeWithTag(HomeTags.LIST).performScrollToNode(hasTestTag(HomeTags.MARK_ALL))
        compose.onNodeWithTag(HomeTags.MARK_ALL).performClick()
        compose.onNodeWithTag(HomeTags.LIST).performScrollToNode(hasTestTag(HomeTags.chip(HomeSlice.QUEUES)))
        compose.onNodeWithTag(HomeTags.chip(HomeSlice.QUEUES)).performClick()
        assertEquals(listOf("a1"), opened)
        assertEquals(listOf("a3"), read)
        assertEquals(1, all)
        assertEquals(HomeSlice.QUEUES, selected)
    }

    @Test
    fun theMarkedNoticeOffersUndo() {
        var undone = 0
        set {
            HomeFeedScreen(
                P3Samples.FEED,
                HomeSections.of(P3Samples.ROWS.take(1)),
                P3Samples.UI.copy(notice = HomeNotice(HomeNotice.Kind.MARKED, count = 3, undoEventIds = listOf("e1"))),
                emptyList(),
                "Ada",
                offline = false,
                actions = HomeActions({}, {}, {}, {}, {}, { undone++ }, {}, { _, _ -> }, {}, {}, {}),
            )
        }
        compose.onNodeWithTag(sh.liaison.mobile.designsystem.KitTags.TOAST_ACTION).performClick()
        assertEquals(1, undone)
    }

    @Test
    fun stopAsksOnceThenStops() {
        var stops = 0
        set {
            SessionScreen(
                SessionState(session = P3Samples.SESSION, loading = false, items = P3Samples.TRANSCRIPT),
                offline = false,
                actions = SessionActions({}, {}, { stops++ }, {}, { _, _, _, _ -> }, { _, _, _ -> }, { _, _ -> }, {}, {}),
            )
        }
        compose.onNodeWithTag(SessionTags.STOP).performClick()
        assertEquals("nothing is stopped before the confirm", 0, stops)
        compose.onNodeWithTag(SessionTags.STOP_CANCEL).performClick()
        compose.onNodeWithTag(SessionTags.STOP).performClick()
        compose.onNodeWithTag(SessionTags.STOP_CONFIRM).performClick()
        assertEquals(1, stops)
    }

    @Test
    fun aRequestIsAnsweredOnlyByTheUsersTapOnItsCard() {
        val answers = mutableListOf<String>()
        set {
            SessionScreen(
                SessionState(session = P3Samples.SESSION, loading = false, items = P3Samples.TRANSCRIPT),
                offline = false,
                actions = SessionActions({}, {}, {}, {}, { id, allow, forSession, _ -> answers += "$id:$allow:$forSession" }, { _, _, _ -> }, { _, _ -> }, {}, {}),
            )
        }
        compose.onNodeWithTag(SessionTags.requestAction("r1", "allowSession")).performScrollTo().performClick()
        assertEquals(listOf("r1:true:true"), answers)
    }

    @Test
    fun anEndedSessionOffersNoStop() {
        set {
            SessionScreen(SessionState(session = P3Samples.SESSION.copy(status = "done", endedAt = "2026-11-29T09:30:00Z"), loading = false), offline = false, actions = P3Samples.NO_SESSION)
        }
        compose.onNodeWithTag(SessionTags.STOP).assertDoesNotExist()
    }

    @Test
    fun backWithATypedReportAsksBeforeDiscarding() {
        var closed = 0
        set {
            BugReportScreen(BugReportState(description = "It crashed"), null, emptyList(), P3Samples.DEVICE, offline = false, onClose = { closed++ })
        }
        compose.onNodeWithTag(AppTags.BACK).performClick()
        assertEquals(0, closed)
        compose.onNodeWithTag(BugReportTags.DISCARD_KEEP).performClick()
        assertEquals(0, closed)
        compose.onNodeWithTag(AppTags.BACK).performClick()
        compose.onNodeWithTag(BugReportTags.DISCARD_CONFIRM).performClick()
        assertEquals(1, closed)
    }

    @Test
    fun offlineTheReportIsNotSent() {
        set { BugReportScreen(BugReportState(description = "It crashed"), null, emptyList(), P3Samples.DEVICE, offline = true, onClose = {}) }
        compose.onNodeWithTag(BugReportTags.SEND).assertIsNotEnabled()
    }

    @Test
    fun theSearchFieldTypesAndClears() {
        val typed = mutableListOf<String>()
        var cleared = 0
        set {
            SearchScreen(
                SearchState(query = "ret"),
                offline = false,
                actions = sh.liaison.mobile.search.SearchActions({ typed += it }, {}, { cleared++ }, {}, {}, {}, {}, {}),
                autoFocus = false,
            )
        }
        compose.onNodeWithTag(SearchTags.FIELD).performTextInput("u")
        compose.onNodeWithTag(SearchTags.CLEAR).performClick()
        assertTrue(typed.isNotEmpty())
        assertEquals(1, cleared)
    }
}
