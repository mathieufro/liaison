// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.p3

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.serialization.json.Json
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.core.contract.ListNodeSessionsDataSessionsItem
import sh.liaison.core.routing.Destination
import sh.liaison.mobile.app.AttentionDecision
import sh.liaison.mobile.app.AttentionRow
import sh.liaison.mobile.app.ListState
import sh.liaison.mobile.assist.RecorderLine
import sh.liaison.mobile.bugreport.Attachment
import sh.liaison.mobile.bugreport.BugReportScreen
import sh.liaison.mobile.bugreport.BugReportState
import sh.liaison.mobile.bugreport.BugReportTags
import sh.liaison.mobile.bugreport.DeviceDetails
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics
import sh.liaison.mobile.home.DecisionDetail
import sh.liaison.mobile.home.HomeActions
import sh.liaison.mobile.home.HomeBrief
import sh.liaison.mobile.home.HomeFeedScreen
import sh.liaison.mobile.home.HomeNotice
import sh.liaison.mobile.home.HomeSections
import sh.liaison.mobile.home.HomeTags
import sh.liaison.mobile.home.HomeUi
import sh.liaison.mobile.home.LocalGreetingHour
import sh.liaison.mobile.search.SearchActions
import sh.liaison.mobile.search.SearchChips
import sh.liaison.mobile.search.SearchHit
import sh.liaison.mobile.search.SearchResults
import sh.liaison.mobile.search.SearchScreen
import sh.liaison.mobile.search.SearchState
import sh.liaison.mobile.search.SearchTags
import sh.liaison.mobile.sessions.GroupState
import sh.liaison.mobile.sessions.QuestionPrompt
import sh.liaison.mobile.sessions.RequestKind
import sh.liaison.mobile.sessions.SessionActions
import sh.liaison.mobile.sessions.SessionGroup
import sh.liaison.mobile.sessions.SessionRow
import sh.liaison.mobile.sessions.SessionScreen
import sh.liaison.mobile.sessions.SessionState
import sh.liaison.mobile.sessions.SessionTags
import sh.liaison.mobile.sessions.SessionsScreen
import sh.liaison.mobile.sessions.TranscriptItem
import sh.liaison.mobile.sessions.WaitingReason
import sh.liaison.mobile.shell.AppTab
import sh.liaison.mobile.shell.LocalToday
import sh.liaison.mobile.shell.LocalZone
import sh.liaison.mobile.shell.ShellFrame

/** Sample data for the P3 screens (test data, not app copy). */
object P3Samples {
    val ROWS = listOf(
        AttentionRow("a2", "Approve the refund for order 1042", "kernel", "2026-11-28T08:00:00Z", Destination.Approval("ap1"), "approval_pending", "approval_request", "ap1", 90.0, AttentionDecision("ap1", "h1")),
        AttentionRow("a1", "Claire mentioned you in Returns", "kernel", "2026-11-29T09:41:00Z", Destination.Thread("t1"), "mention", "thread", "t1", 30.0),
        AttentionRow("a3", "Ticket 381 is waiting for your answer since Monday", "tickets", "2026-11-24T16:20:00Z", Destination.Home, "ticket_waiting", "ticket", "381", 40.0),
        AttentionRow("a4", "Invoice F-2026-118 is overdue", "invoicing", "2026-11-27T07:00:00Z", Destination.Home, "invoice_overdue", "invoice", "118", 20.0),
    )
    val FEED = ListState(ROWS, loading = false)
    val UI = HomeUi(
        brief = HomeBrief.Ready("Three things today: the Returns thread waits on you, the refund for order 1042 needs your OK, and the invoice run is ready.", "2026-11-29T07:30:00Z", "tb"),
        details = mapOf("ap1" to DecisionDetail("ap1", "Refund 49.00 EUR to Marie Dupont", "Ada's agent", "Order 1042, damaged in transit", "h1")),
        updatedAt = "2026-11-29T09:45:00Z",
    )
    val NO_HOME = HomeActions({}, {}, {}, {}, {}, {}, {}, { _, _ -> }, {}, {}, {})
    val NO_SEARCH = SearchActions({}, {}, {}, {}, {}, {}, {}, {})
    val NO_SESSION = SessionActions({}, {}, {}, {}, { _, _, _, _ -> }, { _, _, _ -> }, { _, _ -> }, {}, {})
    val HITS = listOf(
        SearchHit("h1", "kernel", "message", "m1", null, "The box arrived damaged, can we send a replacement before Friday?", Destination.Thread("t1")),
        SearchHit("h2", "tickets", "ticket", "381", "Damaged box, order 1042", "Customer asks for a replacement", Destination.Home),
    )
    val SESSION_ROWS = mapOf(
        SessionGroup.NEEDS_YOU to GroupState(listOf(SessionRow("s1", "Fix the failing checkout test", "waiting", "shop", "opus", "2026-11-29T08:10:00Z", null, WaitingReason.Permission("Bash"), null))),
        SessionGroup.RUNNING to GroupState(listOf(SessionRow("s2", "Refactor the invoice export", "running", "billing", "sonnet", "2026-11-29T09:00:00Z", null, null, null))),
        SessionGroup.DONE to GroupState(listOf(SessionRow("s3", "Update the README", "done", "docs", "haiku", "2026-11-28T15:00:00Z", "2026-11-28T15:20:00Z", null, null))),
        SessionGroup.FAILED to GroupState(emptyList()),
        SessionGroup.OLDER to GroupState(),
    )
    val SESSION: ListNodeSessionsDataSessionsItem = Json { ignoreUnknownKeys = true }.decodeFromString(
        ListNodeSessionsDataSessionsItem.serializer(),
        """{"agentId":"a","autonomy":"guided","configKind":"x","createdAt":"2026-11-29T08:10:00Z","following":false,"folderName":"shop","id":"s1","lastSeq":4,"level":"standard","model":"opus","muted":false,"ownerUserId":"u1","pendingCount":1,"prompt":"p","pushed":false,"source":"chat","state":"waiting","status":"waiting","title":"Fix the failing checkout test","tokensCacheRead":0,"tokensCacheWrite1h":0,"tokensCacheWrite5m":0,"tokensIn":1200,"tokensOut":800,"updatedAt":"2026-11-29T09:00:00Z","waitingReason":"permission: Bash"}""",
    )
    val TRANSCRIPT = listOf(
        TranscriptItem.User(1, "Fix the failing checkout test"),
        TranscriptItem.Text(2, "The test fails because the tax rate is read before the cart loads.", thinking = false),
        TranscriptItem.Tool(3, "c1", "Read", "src/cart/tax.ts", "42 lines"),
        TranscriptItem.Request(4, "r1", RequestKind.PERMISSION, "Bash", "bun test src/cart", "", emptyList(), "", pending = true, input = "bun test src/cart && \\\n  bun run lint", sessionScope = sh.liaison.mobile.sessions.AllowScope.Command),
    )
    val NODES = listOf(
        sh.liaison.mobile.sessions.ComputerNode("n1", "Laptop", online = false, enabled = true, models = listOf("sonnet" to "Sonnet"), folders = listOf("notes")),
        sh.liaison.mobile.sessions.ComputerNode("n2", "Studio Mac", online = true, enabled = true, models = listOf("opus" to "Opus", "sonnet" to "Sonnet"), folders = listOf("shop", "billing")),
    )
    val QUESTIONS = listOf(
        TranscriptItem.Request(
            5, "q1", RequestKind.QUESTION, "", "", "",
            listOf(QuestionPrompt("Which suites should run?", "Suites", listOf("unit", "e2e"), multiSelect = true), QuestionPrompt("Anything to skip?", null, emptyList())),
            "", pending = true,
        ),
    )
    val DEVICE = DeviceDetails("2.0.0", "0.1.0", "16", "Google Pixel 9", "liaison.example.com")

    @Suppress("unused")
    val QUESTION = QuestionPrompt("Which branch?", null, listOf("main", "release"))
}

/**
 * The P3 screens (Home, Search, Sessions, a session, Report a bug, the recorder line) in
 * light/dark at font scale 1.0 and 2.0, with the kit's semantics contract. Times pinned
 * to UTC (CI runs in UTC) and a fixed day. Goldens: src/test/screenshots/p3_*.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class P3ScreenshotTest(private val variant: KitVariant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = KitVariant.entries.map { arrayOf(it) }

        val TODAY: java.time.LocalDate = java.time.LocalDate.of(2026, 11, 29)
    }

    @get:Rule
    val compose = createComposeRule()

    @Before
    fun setUp() = variant.apply()

    private fun shot(name: String, mainTag: String, content: @Composable () -> Unit) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                    Box(Modifier.fillMaxSize()) {
                        CompositionLocalProvider(LocalToday provides TODAY, LocalZone provides java.time.ZoneOffset.UTC, LocalGreetingHour provides 9) { content() }
                    }
                }
            }
        }
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/p3_${name}_${variant.id}.png")
    }

    @Test
    fun home() = shot("home", HomeTags.SCREEN) {
        ShellFrame(AppTab.HOME, {}) {
            HomeFeedScreen(P3Samples.FEED, HomeSections.of(P3Samples.ROWS), P3Samples.UI, emptyList(), "Ada", offline = false, actions = P3Samples.NO_HOME)
        }
    }

    @Test
    fun homeMarked() = shot("homeMarked", HomeTags.NOTICE) {
        val ui = P3Samples.UI.copy(hidden = setOf("a1", "a3", "a4"), notice = HomeNotice(HomeNotice.Kind.MARKED, count = 3, decisionsLeft = 1, undoEventIds = listOf("e")), brief = HomeBrief.None)
        HomeFeedScreen(P3Samples.FEED, HomeSections.of(P3Samples.ROWS.take(1)), ui, listOf("tickets"), "Ada", offline = false, actions = P3Samples.NO_HOME)
    }

    @Test
    fun homeFailed() = shot("homeFailed", HomeTags.FEED_FAILED) {
        HomeFeedScreen(ListState(null, loading = false, failed = true), HomeSections.of(emptyList()), HomeUi(), emptyList(), null, offline = true, actions = P3Samples.NO_HOME)
    }

    @Test
    fun searchRecent() = shot("searchRecent", SearchTags.HINT) {
        SearchScreen(SearchState(recent = listOf("refund 1042", "damaged box")), offline = false, actions = P3Samples.NO_SEARCH, autoFocus = false)
    }

    @Test
    fun searchResults() = shot("searchResults", SearchTags.RANGE) {
        SearchScreen(
            SearchState(query = "damaged", results = SearchResults.Page(P3Samples.HITS, 0, 2), chips = SearchChips(listOf("kernel", "tickets"), listOf("message", "ticket")), type = "ticket"),
            offline = false,
            actions = P3Samples.NO_SEARCH,
            autoFocus = false,
        )
    }

    @Test
    fun sessions() = shot("sessions", SessionTags.LIST) {
        SessionsScreen(P3Samples.SESSION_ROWS, offline = false, onOpen = {}, onRefresh = {}, onLoadMore = {}, onOpenOlder = {}, onBack = {}, nodes = P3Samples.NODES, onNew = {})
    }

    @Test
    fun sessionSteer() = shot("sessionSteer", SessionTags.COMPOSER) {
        SessionScreen(
            SessionState(
                session = P3Samples.SESSION,
                loading = false,
                items = P3Samples.TRANSCRIPT.take(3) + P3Samples.QUESTIONS,
                draft = "Run the export tests too",
                sendError = sh.liaison.mobile.sessions.SendError.Lost,
            ),
            offline = false,
            actions = P3Samples.NO_SESSION,
        )
    }

    @Test
    fun newSession() = shot("newSession", sh.liaison.mobile.sessions.NewSessionTags.SCREEN) {
        sh.liaison.mobile.sessions.NewSessionScreen(
            sh.liaison.mobile.sessions.NewSessionState(nodes = P3Samples.NODES, nodeId = "n2", model = "opus", folder = "shop", prompt = "Add a CSV export to the invoice list"),
            offline = false,
            actions = sh.liaison.mobile.sessions.NewSessionActions({}, {}, {}, {}, {}, {}, {}),
        )
    }

    @Test
    fun session() = shot("session", SessionTags.TRANSCRIPT) {
        SessionScreen(SessionState(session = P3Samples.SESSION, loading = false, items = P3Samples.TRANSCRIPT), offline = false, actions = P3Samples.NO_SESSION)
    }

    @Test
    fun bugReport() = shot("bugReport", BugReportTags.SCREEN) {
        BugReportScreen(
            state = BugReportState(description = "The send button does nothing on the Returns thread.", attachments = listOf(Attachment("screenshot.png", "image/png", ByteArray(220_000)))),
            model = null,
            clientLogs = listOf("2026-11-29T09:40:00Z INFO GET /api/threads 200", "2026-11-29T09:41:00Z WARN POST /api/threads/t1/messages timed out"),
            device = P3Samples.DEVICE,
            offline = false,
            onClose = {},
            showAttached = true,
        )
    }

    @Test
    fun recorder() = shot("recorder", sh.liaison.mobile.assist.DictationTags.RECORDER) {
        Box(Modifier.fillMaxSize()) {
            RecorderLine(elapsedMs = 83_000, levels = List(40) { i -> (i % 7) / 7f }, onDiscard = {}, onStop = {})
        }
    }
}
