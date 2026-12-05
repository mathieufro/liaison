// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.p3

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.contract.ListBugReportDraftsDataItem
import sh.liaison.core.routing.Destination
import sh.liaison.mobile.app.AttentionDecision
import sh.liaison.mobile.app.AttentionRow
import sh.liaison.mobile.app.ListState
import sh.liaison.mobile.app.RunGroup
import sh.liaison.mobile.bugreport.BugReportScreen
import sh.liaison.mobile.bugreport.BugReportState
import sh.liaison.mobile.bugreport.BugReportTags
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.home.DecisionDetail
import sh.liaison.mobile.home.HomeActions
import sh.liaison.mobile.home.HomeFeedScreen
import sh.liaison.mobile.home.HomeSections
import sh.liaison.mobile.home.HomeTags
import sh.liaison.mobile.home.HomeUi
import sh.liaison.mobile.home.LocalGreetingHour
import sh.liaison.mobile.sessions.QuestionPrompt
import sh.liaison.mobile.sessions.RequestKind
import sh.liaison.mobile.sessions.SessionActions
import sh.liaison.mobile.sessions.SessionScreen
import sh.liaison.mobile.sessions.SessionState
import sh.liaison.mobile.sessions.SessionTags
import sh.liaison.mobile.sessions.TranscriptItem
import sh.liaison.mobile.shell.LocalZone

/** The P3 review's UI fixes (P3H-3, -5, -11, -12, -13, -16). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class P3FixUiTest {
    @get:Rule
    val compose = createComposeRule()

    private fun set(content: @Composable () -> Unit) =
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                CompositionLocalProvider(LocalZone provides java.time.ZoneOffset.UTC, sh.liaison.mobile.shell.LocalToday provides java.time.LocalDate.of(2026, 11, 29), LocalGreetingHour provides 15) { content() }
            }
        }

    @Composable
    private fun session(items: List<TranscriptItem>, onAnswer: (String, Map<String, String>) -> Unit = { _, _ -> }) =
        SessionScreen(
            SessionState(session = P3Samples.SESSION, loading = false, items = items),
            offline = false,
            actions = SessionActions({}, {}, {}, {}, { _, _, _, _ -> }, { _, _, _ -> }, onAnswer, {}, {}),
        )

    @Test
    fun aRequestWithTwoQuestionsMultiSelectAndFreeTextIsAnswered() {
        val answers = mutableListOf<Map<String, String>>()
        val request = TranscriptItem.Request(
            5, "q1", RequestKind.QUESTION, "", "", "",
            listOf(
                QuestionPrompt("Which suites?", "Tests", listOf("unit", "e2e"), multiSelect = true),
                QuestionPrompt("Anything else?", "Notes", emptyList()),
            ),
            "", pending = true,
        )
        set { session(listOf(request)) { _, a -> answers += a } }
        val send = compose.onNodeWithTag(SessionTags.requestAction("q1", "send"))
        send.performScrollTo().assertIsNotEnabled()
        compose.onNodeWithTag(SessionTags.requestAction("q1", "q0.o0")).performScrollTo().performClick()
        compose.onNodeWithTag(SessionTags.requestAction("q1", "q0.o1")).performScrollTo().performClick()
        compose.onNodeWithTag(SessionTags.requestAction("q1", "q1.other")).performScrollTo().performTextInput("Run them twice")
        send.performScrollTo().assertIsEnabled().performClick()
        assertEquals(listOf(mapOf("Which suites?" to "unit, e2e", "Anything else?" to "Run them twice")), answers)
    }

    @Test
    fun aDecisionMadeElsewhereReadsInWords() {
        val decided = TranscriptItem.Request(4, "r1", RequestKind.PERMISSION, "Bash", "bun test src/cart", "", emptyList(), "", pending = false, outcome = "allow_session")
        set { session(listOf(decided)) }
        compose.onNodeWithText("Allowed for this session: Bash · bun test src/cart").assertExists()
    }

    private val draft: ListBugReportDraftsDataItem = Json { ignoreUnknownKeys = true }.decodeFromString(
        ListBugReportDraftsDataItem.serializer(),
        """{"attachmentsNotSent":[],"createdAt":"2026-11-28T09:00:00Z","digest":"dd1","draftId":"d1","data":{"edition":"self_hosted","version":"1","reporter":{"email":"ada@example.com"},"report":{"attachments":[{"filename":"screen.png","index":0,"mimeType":"image/png","sha256":"abc","sizeBytes":2048}],"description":"Invoice PDF is blank","logs":["09:00 ERROR pdf render failed"],"logsTruncated":false,"page":"/invoicing","userAgent":"Liaison web"}}}""",
    )

    @Test
    fun aPreparedReportShowsEverythingItSendsAndItsSendIsOffWhileSending() {
        set { BugReportScreen(BugReportState(teamOnly = true, drafts = listOf(draft), sendingDrafts = setOf("d1")), null, emptyList(), P3Samples.DEVICE, offline = false, onClose = {}) }
        val card = BugReportTags.draft("d1")
        compose.onNodeWithTag(card).performScrollTo()
        for (shown in listOf("Invoice PDF is blank", "ada@example.com", "screen.png", "09:00 ERROR pdf render failed", "/invoicing", "Liaison web")) {
            compose.onNode(hasText(shown, substring = true).and(androidx.compose.ui.test.hasAnyAncestor(androidx.compose.ui.test.hasTestTag(card)))).assertExists()
        }
        compose.onNodeWithTag(BugReportTags.draftSend("d1")).performScrollTo().assertIsNotEnabled()
    }

    @Composable
    private fun home(rows: List<AttentionRow>, ui: HomeUi, actions: HomeActions = P3Samples.NO_HOME) =
        HomeFeedScreen(ListState(rows, loading = false), HomeSections.of(rows), ui, emptyList(), "Ada", offline = false, actions = actions)

    @Test
    @Config(qualifiers = "fr")
    fun anAgentRequesterReadsInTheUsersLanguage() {
        val row = P3Samples.ROWS.first()
        set { home(listOf(row), HomeUi(details = mapOf("ap1" to DecisionDetail("ap1", "Rembourser 49,00 EUR", "Personal agent", null, "h1")))) }
        compose.onNodeWithText("Agent personnel", substring = true).assertExists()
    }

    @Test
    @Config(qualifiers = "fr")
    fun theStatusLineIsOneTranslatedSentence() {
        val rows = P3Samples.ROWS.take(1) + AttentionRow("hot", "SLA", "tickets", "2026-11-29T09:00:00Z", Destination.Home, "sla", "ticket", "9", 90.0)
        set { home(rows, HomeUi(updatedAt = "2026-11-29T09:45:00Z")) }
        compose.onNodeWithTag(HomeTags.STATUS).assertExists()
        compose.onNodeWithText("2 éléments requièrent votre attention · mis à jour à 09:45").assertExists()
    }

    @Test
    fun anApprovalRunIsOneRowThatOpensToItsCards() {
        val group = RunGroup("run-9", 3, "run", "Monthly billing", null)
        val rows = (1..3).map { i ->
            AttentionRow("i$i", "Issue invoice $i", "kernel", "2026-11-28T09:00:00Z", Destination.Approval("ap$i"), "approval_pending", "approval_request", "ap$i", 90.0, AttentionDecision("ap$i", "h$i"), runGroup = group)
        }
        set { home(rows, HomeUi()) }
        compose.onNodeWithText("3 approvals from Monthly billing").assertExists()
        compose.onNodeWithTag(HomeTags.decision("i2")).assertDoesNotExist()
        compose.onNodeWithTag(HomeTags.runToggle("run-9")).performClick()
        compose.onNodeWithTag(HomeTags.decision("i2")).assertExists()
        compose.onNodeWithTag(HomeTags.runToggle("run-9")).performClick()
        compose.onNodeWithTag(HomeTags.decision("i2")).assertDoesNotExist()
    }
}
