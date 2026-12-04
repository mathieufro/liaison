// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import android.webkit.WebView
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import android.os.Looper
import sh.liaison.core.apphost.AppHostKernel
import sh.liaison.core.apphost.ApprovalConfirmGate
import sh.liaison.core.apphost.ApprovalPrompt
import sh.liaison.core.apphost.FrameApp
import sh.liaison.core.apphost.FrameHttpClient
import sh.liaison.core.apphost.FrameInit
import sh.liaison.core.apphost.FrameTokenSource
import sh.liaison.core.apphost.HostApproval
import sh.liaison.core.server.ServerOrigin
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class AppHostControllerTest {
    private val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    private val navigated = mutableListOf<String>()

    private val kernel = object : AppHostKernel {
        override suspend fun listMyApprovals(app: String): List<JsonElement> = emptyList()
        override suspend fun getApproval(id: String) = HostApproval(id, "x:y", "pending", "h", null, emptyList())
        override suspend fun decide(id: String, approve: Boolean, payloadHash: String?, title: String): JsonElement = JsonNull
        override suspend fun editApproval(id: String, fields: JsonObject): JsonElement = JsonNull
        override suspend fun fileApp(fileId: String): String? = null
        override suspend fun listDocumentTemplates(app: String, entity: String): JsonElement = JsonArray(emptyList())
        override suspend fun printDocuments(app: String, entity: String, id: String, templateIds: List<String>, merge: Boolean): JsonElement = JsonNull
    }

    private var now = 100_000L
    private val posted = mutableListOf<String>()

    private fun controller(supported: Boolean) = AppHostController(
        context,
        FrameApp("parity-fixture", listOf("fixture.example"), "https://liaison.example.com"),
        FrameInit("FixtureHome", emptyMap(), "en", "light", 1.0, AppHostWebView.ORIGIN, "/parity-fixture", null),
        { "" },
        FrameHttpClient(
            ServerOrigin.parse("https://liaison.example.com")!!,
            object : FrameTokenSource {
                override suspend fun accessToken() = null
                override suspend fun freshAccessToken(rejected: String) = null
            },
            "Liaison/test",
        ),
        kernel,
        null,
        listOf("item"),
        object : AppHostNavigation {
            override fun navigate(path: String) { navigated += path }
            override fun openTab(type: String, entityId: String, label: String) = false
            override fun openRecord(app: String, entity: String, id: String) {}
            override fun openApprovals() {}
            override fun close() {}
        },
        clock = { now },
        webViewSupported = { supported },
        attach = { _, _ -> attached++; { text -> posted += text } },
    )
    private var attached = 0

    @Test
    fun anOldWebViewGetsTheUpdateNoticeAndNoBridge() {
        val c = controller(supported = false)
        val view = WebView(context)
        c.start(view)
        assertEquals(AppHostPhase.WEBVIEW_OUTDATED, c.phase.value)
        assertNull("nothing loaded", shadowOf(view).lastLoadedUrl)
        assertEquals("no bridge", 0, attached)
    }

    @Test
    fun noReadyWithinTenSecondsShowsTheErrorView() {
        val c = controller(supported = true)
        c.start(WebView(context))
        assertEquals(1, attached)
        assertEquals(AppHostPhase.LOADING, c.phase.value)
        shadowOf(Looper.getMainLooper()).idleFor(AppHostController.READY_TIMEOUT_MS + 1, TimeUnit.MILLISECONDS)
        assertEquals(AppHostPhase.FAILED, c.phase.value)
        c.prepareRetry()
        assertEquals(AppHostPhase.LOADING, c.phase.value)
        c.close()
    }

    @Test
    fun theFrameFollowsTheSystemThemeAndFontScaleLive() {
        val c = controller(supported = true)
        c.setAppearance("dark", 1.3)
        c.start(WebView(context))
        c.onHostMessage("""{"t":"frame","m":{"kind":"ready"}}""")
        shadowOf(Looper.getMainLooper()).idle()
        val kinds = posted.map { Json.parseToJsonElement(it).jsonObject["m"]!!.jsonObject }
        val init = kinds.first { it["kind"]!!.jsonPrimitive.content == "init" }
        assertEquals("the look of the moment, not the one the controller was made with", "dark", init["theme"]!!.jsonPrimitive.content)
        assertEquals("", init["css"]!!.jsonPrimitive.content)
        assertEquals(
            """{"kind":"appearance","theme":"dark","fontScale":1.3}""",
            kinds.last().toString(),
        )
        posted.clear()
        c.setAppearance("light", 1.3)
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(listOf("""{"t":"frame","m":{"kind":"appearance","theme":"light","fontScale":1.3}}"""), posted)
        c.close()
    }

    private val denyA = ApprovalPrompt.of("parity-fixture", "a1", "deny", "Delete item", listOf("item-1"), null)
    private val approveA = ApprovalPrompt.of("parity-fixture", "a1", "approve", "Delete item", listOf("item-1"), "h")
    private val approveB = ApprovalPrompt.of("parity-fixture", "b2", "approve", "Delete everything", listOf("all"), "h2")

    @Test
    fun aDecisionWaitsOnTheHostsDialog() = runBlocking(Dispatchers.Unconfined) {
        val c = controller(supported = true)
        val asked = async { c.confirmApproval(approveA) }
        yield()
        assertEquals(approveA, c.decision.value)
        c.decide(approveA.fingerprint, false)
        assertNull(asked.await())
        assertNull(c.decision.value)
    }

    @Test
    fun swappingOrFlippingWhileTheDialogIsOpenIsRefused() = runBlocking(Dispatchers.Unconfined) {
        // ACS-1: the frame asks for a deny, then flips to approve and swaps to another approval.
        val c = controller(supported = true)
        val shown = async { c.confirmApproval(denyA) }
        yield()
        assertNull("a flip is refused at once", c.confirmApproval(approveA))
        assertNull("a swap is refused at once", c.confirmApproval(approveB))
        assertEquals("the dialog still shows what the person reads", denyA, c.decision.value)
        assertTrue(shown.isActive)
        now += 1_000
        c.decide(denyA.fingerprint, true)
        assertEquals(denyA.fingerprint, shown.await())
    }

    @Test
    fun aTapConfirmsOnlyWhatWasShownAndNotInTheFirstHalfSecond() = runBlocking(Dispatchers.Unconfined) {
        val c = controller(supported = true)
        val shown = async { c.confirmApproval(approveA) }
        yield()
        c.decide(approveA.fingerprint, true)
        assertTrue("too early: the button is still inert", shown.isActive)
        assertEquals(ApprovalConfirmGate.ARM_DELAY_MS, c.msUntilArmed())
        now += ApprovalConfirmGate.ARM_DELAY_MS
        c.decide(denyA.fingerprint, true)
        assertTrue("a tap drawn for other content decides nothing", shown.isActive)
        c.decide(approveA.fingerprint, true)
        assertEquals(approveA.fingerprint, shown.await())
    }

    @Test
    fun openExternalNeedsThePersonsTapOnTheView() {
        val c = controller(supported = true)
        c.start(WebView(context))
        fun ask(id: Int) = c.onHostMessage("""{"t":"frame","m":{"kind":"call","id":$id,"method":"openExternal","args":["https://fixture.example/docs"]}}""")
        ask(1)
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue("no tap: refused, nothing opens", posted.last().contains("only right after a tap"))
        c.onUserGesture()
        ask(2)
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue("a tap: the page opens (${posted.last()})", posted.last().contains("\"ok\":true"))
        ask(3)
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue("one tap, one page", posted.last().contains("only right after a tap"))
        c.close()
    }

    @Test
    fun connectFlowsOpenTheAppsOwnSettingsPage() = runBlocking {
        val c = controller(supported = true)
        c.openConnect("parity-fixture", "fixture-service", emptyMap())
        c.openConnectDialog("parity-fixture", "fixture-service", null, listOf("apiKey"))
        assertEquals(listOf("/settings/apps/parity-fixture", "/settings/apps/parity-fixture"), navigated)
    }

    @Test
    fun theFramesConfirmWaitsOnTheHostsDialogOneAtATime() = runBlocking(Dispatchers.Unconfined) {
        val c = controller(supported = true)
        val asked = async { c.confirm("parity-fixture", "Delete it?", true, "Delete") }
        yield()
        assertEquals(HostConfirmPrompt("parity-fixture", "Delete it?", true, "Delete"), c.confirmation.value)
        // A second confirm while one is open is answered no, the open one stays.
        assertEquals(false, c.confirm("parity-fixture", "Other?", false, null))
        assertEquals("Delete it?", c.confirmation.value?.message)
        c.answerConfirm(true)
        assertEquals(true, asked.await())
        assertNull(c.confirmation.value)
        val closed = async { c.confirm("parity-fixture", "Again?", false, null) }
        yield()
        c.close()
        assertEquals("closing the view answers no", false, closed.await())
    }

    @Test
    fun tabLabelTitlesTheViewAndCopyTextFillsTheClipboard() {
        val c = controller(supported = true)
        assertNull(c.title.value)
        c.setTitle("Invoice 42")
        assertEquals("Invoice 42", c.title.value)
        assertEquals(true, c.copyText("copied"))
        val clipboard = context.getSystemService(android.content.ClipboardManager::class.java)
        assertEquals("copied", clipboard.primaryClip?.getItemAt(0)?.text?.toString())
    }

    @Test
    fun signOutDeletesTheServersAddOnStores() {
        val origin = "https://liaison.example.com"
        val store = AppHostFiles.storage(context, origin, "org-1", "user-1")
        store.set("parity-fixture", "k", "v")
        AppHostFiles.storage(context, "https://other.example.com", "org-1", "user-1").set("parity-fixture", "k", "w")
        AppHostFiles.keepOnly(context, origin)
        assertEquals(null, AppHostFiles.storage(context, "https://other.example.com", "org-1", "user-1").get("parity-fixture", "k"))
        assertEquals("v", store.get("parity-fixture", "k"))
        AppHostFiles.clearServer(context, origin)
        assertEquals(null, store.get("parity-fixture", "k"))
    }
}
