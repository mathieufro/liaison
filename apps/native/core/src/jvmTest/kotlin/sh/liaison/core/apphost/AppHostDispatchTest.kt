// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import sh.liaison.core.server.ServerOrigin
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

/**
 * Every host call answered natively at parity with the web host, the fixture's expectations
 * (apps/native/parity/fixture-app/expectations.json) and the 4.7.2 rules the core decides:
 * unknown calls unsupported (3), refusals before any request (4), navigation (5),
 * host-drawn approval confirms with the fingerprint re-read and person-only tools (7).
 */
@OptIn(ExperimentalCoroutinesApi::class)
class AppHostDispatchTest {
    private val app = "parity-fixture"
    private val requests = mutableListOf<String>()
    private val engine = MockEngine { request ->
        requests += request.url.encodedPath
        val body = when {
            request.url.encodedPath.endsWith("/tools/items_list") ->
                """{"data":[{"id":"item-1","name":"First fixture item","kind":"a"},{"id":"item-2","name":"Second fixture item","kind":"b"}]}"""
            request.url.encodedPath.endsWith("/tools/files_list") -> """{"data":{"fileId":"file-seen-0001"}}"""
            request.url.encodedPath.endsWith("items.csv") -> "id,name\n"
            request.url.encodedPath.endsWith("/pages/open") -> """{"data":{"url":"https://pages.example/notes?s=1"}}"""
            request.url.encodedPath.startsWith("/api/files/") -> "file bytes"
            else -> """{"data":{"items":[]}}"""
        }
        val type = if (request.url.encodedPath.endsWith(".csv")) "text/csv" else if (request.url.encodedPath.startsWith("/api/files/")) "text/plain" else "application/json"
        respond(body, HttpStatusCode.OK, headersOf(HttpHeaders.ContentType, type))
    }
    private val http = FrameHttpClient(
        ServerOrigin.parse("https://liaison.example.com")!!,
        object : FrameTokenSource {
            override suspend fun accessToken() = "a"
            override suspend fun freshAccessToken(rejected: String) = null
        },
        "Liaison/test",
        engine,
    )

    class FakeChrome : AppHostChrome {
        val log = mutableListOf<String>()
        var confirm = true
        var onConfirm: () -> Unit = {}
        val prompts = mutableListOf<ApprovalPrompt>()

        /** When set, the dialog waits for it (the person has not tapped yet). */
        var held: kotlinx.coroutines.CompletableDeferred<String?>? = null
        override fun navigate(path: String) { log += "navigate $path" }
        override fun openTab(type: String, entityId: String, label: String): Boolean {
            log += "openTab $type $entityId $label"
            return type.startsWith("parity-fixture:")
        }
        override fun toast(message: String, variant: String) { log += "toast $message $variant" }
        override fun setOpenRecord(tabType: String, entityId: String?) { log += "record $tabType $entityId" }
        override fun openExternal(url: String) { log += "external $url" }
        var openLinkAnswer = true
        override suspend fun confirmOpenLink(app: String, host: String): Boolean {
            log += "openLink $app $host"
            return openLinkAnswer
        }
        override suspend fun openConnect(app: String, connectionName: String?, params: Map<String, String>): JsonElement {
            log += "connect $app $connectionName"
            return JsonNull
        }
        override suspend fun openConnectDialog(app: String, connectionName: String?, identifier: String?, fields: List<String>?): JsonElement {
            log += "connectDialog $app $connectionName $fields"
            return JsonNull
        }
        override suspend fun showFile(bytes: ByteArray, contentType: String, filename: String) { log += "file $filename" }
        override suspend fun confirmApproval(prompt: ApprovalPrompt): String? {
            log += "confirm ${prompt.decision} ${prompt.title}"
            prompts += prompt
            onConfirm()
            held?.let { return it.await() }
            return if (confirm) prompt.fingerprint else null
        }
        override fun openRecord(app: String, entity: String, id: String) { log += "openRecord $app $entity $id" }
        override fun openApprovals() { log += "approvals" }
        override fun closeView() { log += "close" }
        override fun setTitle(label: String) { log += "title $label" }
        var confirmAnswer = true

        /** When set, the host's confirm waits for it (the person has not answered yet). */
        var confirmHeld: kotlinx.coroutines.CompletableDeferred<Boolean>? = null
        override suspend fun confirm(app: String, message: String, destructive: Boolean, confirmLabel: String?): Boolean {
            log += "ask $app $message $destructive $confirmLabel"
            confirmHeld?.let { return it.await() }
            return confirmAnswer
        }
        override suspend fun openBlob(bytes: ByteArray, contentType: String, filename: String, download: Boolean) {
            log += "blob $filename $contentType ${bytes.decodeToString()} ${if (download) "download" else "open"}"
        }
        override fun copyText(text: String): Boolean {
            log += "copy $text"
            return true
        }
    }

    class FakeKernel(val app: String) : AppHostKernel {
        val approvals = mutableMapOf(
            "appr-own" to HostApproval("appr-own", "$app:items_delete", "pending", "hash-1", "Delete item", listOf("item-1")),
            "appr-other" to HostApproval("appr-other", "tickets:close", "pending", "hash-x", "Close", emptyList()),
        )
        val decided = mutableListOf<String>()
        var pendingOwn = true
        override suspend fun listMyApprovals(app: String): List<JsonElement> = listOfNotNull(
            buildJsonObject { put("id", "appr-own"); put("toolName", "$app:items_delete") }.takeIf { pendingOwn },
            buildJsonObject { put("id", "appr-other"); put("toolName", "tickets:close") },
        )
        override suspend fun getApproval(id: String): HostApproval = approvals[id] ?: error("404")
        override suspend fun decide(id: String, approve: Boolean, payloadHash: String?, title: String): JsonElement {
            decided += "$id $approve $payloadHash"
            return JsonNull
        }
        override suspend fun editApproval(id: String, fields: JsonObject): JsonElement = JsonNull
        override suspend fun fileApp(fileId: String): String? = if (fileId == "file-owned-0001") app else "other"
        override suspend fun listDocumentTemplates(app: String, entity: String): JsonElement = JsonArray(emptyList())
        override suspend fun printDocuments(app: String, entity: String, id: String, templateIds: List<String>, merge: Boolean): JsonElement {
            if (templateIds.isEmpty()) throw FrameCallException("no template")
            return buildJsonObject { put("files", buildJsonArray { add(buildJsonObject { put("fileId", "file-print-0001") }) }) }
        }
    }

    private val chrome = FakeChrome()
    private val kernel = FakeKernel(app)
    private val state = FrameCallState(listOf("item"))
    private val storageRoot = kotlin.io.path.createTempDirectory("apphost-storage").toFile().also { it.deleteOnExit() }
    private val storage = AppHostStorage(storageRoot.path, "https://liaison.example.com", "org-1", "user-1")
    private val dispatcher = AppHostDispatcher(
        FrameApp(app, listOf("fixture.example"), "https://liaison.example.com"),
        state,
        http,
        kernel,
        chrome,
        storage,
    )

    @kotlin.test.AfterTest
    fun cleanUp() {
        storageRoot.deleteRecursively()
    }

    private fun args(json: String): List<JsonElement> = Json.parseToJsonElement(json) as JsonArray

    private suspend fun ok(method: HostMethod, a: String = "[]"): HostAnswer = dispatcher.answer(method, args(a))

    private suspend fun refused(method: HostMethod, a: String): String =
        runCatching { dispatcher.answer(method, args(a)) }.exceptionOrNull().let {
            assertTrue(it is FrameCallException, "$method $a should be refused, got $it")
            it.message!!
        }

    @Test
    fun everyFixtureCallIsAnsweredAsExpected() = runTest {
        val expectations = Json.parseToJsonElement(File("../parity/fixture-app/expectations.json").readText()).jsonObject
        val calls = expectations["calls"] as JsonArray
        val covered = mutableSetOf<String>()
        // The fixture's org has no pending approval of its own: the list answers [].
        kernel.pendingOwn = false
        for (call in calls) {
            call as JsonObject
            val method = HostMethod.fromWire(call["method"]!!.jsonPrimitive.content)
            assertNotNull(method, "every fixture call is in the native table")
            covered += method.wire
            var a = call["args"] as JsonArray
            if (method == HostMethod.OPEN_FILE) {
                state.noteSeenIds(JsonPrimitive("file-seen-0001"))
                a = JsonArray(listOf(JsonPrimitive("file-seen-0001"), JsonPrimitive("fixture.txt")))
            }
            // The host page carries the frame's Blob as base64 (native-host-page.ts).
            if (method == HostMethod.OPEN_BLOB) a = JsonArray(args(BLOB_CSV))
            // A window the person opened: the gate runs it from a tap.
            if (method == HostMethod.OPEN_PAGE) dispatcher.noteUserGesture()
            // A case the phone answers differently (not drawn natively yet) says so under "native".
            val expect = (call["native"] ?: call["expect"])!!.jsonObject
            val expectOk = expect["ok"]!!.jsonPrimitive.content == "true"
            val result = runCatching { dispatcher.answer(method, a) }
            assertEquals(expectOk, result.isSuccess, "${method.wire}: ${result.exceptionOrNull()}")
            val expectedValue = expect["value"]
            if (expectedValue != null && result.isSuccess) {
                assertEquals(expectedValue, (result.getOrThrow() as HostAnswer.Value).value, method.wire)
            }
        }
        assertEquals(HostMethod.entries.map { it.wire }.toSet(), covered, "the fixture covers every method")
    }

    @Test
    fun theFrameCanOnlyOpenFilesItWasShownOrItsAppOwns() = runTest {
        assertEquals("openFile: not a file of this app", refused(HostMethod.OPEN_FILE, """["file-other-0001","x"]"""))
        ok(HostMethod.OPEN_FILE, """["file-owned-0001","x"]""")
        ok(HostMethod.INVOKE_TOOL, """["files_list",{}]""")
        ok(HostMethod.OPEN_FILE, """["file-seen-0001","x"]""")
        ok(HostMethod.PRINT_DOCUMENTS, """[{"entity":"item","id":"item-1","templateIds":["t1"]}]""")
        ok(HostMethod.OPEN_FILE, """["file-print-0001","x"]""")
        assertEquals(3, chrome.log.count { it.startsWith("file ") })
        refused(HostMethod.OPEN_FILE, """["../etc","x"]""")
    }

    @Test
    fun recordTypesAreTheAppsOwn() = runTest {
        refused(HostMethod.LIST_DOCUMENT_TEMPLATES, """["invoice"]""")
        refused(HostMethod.PRINT_DOCUMENTS, """[{"entity":"invoice","id":"x1","templateIds":[]}]""")
        refused(HostMethod.PRINT_DOCUMENTS, """[{"entity":"item","id":"x1","templateIds":[1]}]""")
    }

    @Test
    fun approvalsAreConfirmedByTheHostAndBoundToWhatItRead() = runTest {
        // Another app's approval: refused before any dialog.
        assertEquals("decideApproval: not an approval of this app", refused(HostMethod.DECIDE_APPROVAL, """["appr-other","approve"]"""))
        refused(HostMethod.EDIT_APPROVAL, """["appr-other",{}]""")
        refused(HostMethod.DECIDE_APPROVAL, """["00000000-0000-4000-8000-000000000001","approve"]""")
        assertTrue(chrome.log.none { it.startsWith("confirm") })

        // The app's hash differs from what the host read.
        refused(HostMethod.DECIDE_APPROVAL, """["appr-own","approve","hash-0"]""")
        // The person cancels the host's dialog.
        chrome.confirm = false
        assertEquals("decideApproval: cancelled", refused(HostMethod.DECIDE_APPROVAL, """["appr-own","approve"]"""))
        // Edited while the dialog was open.
        chrome.confirm = true
        chrome.onConfirm = { kernel.approvals["appr-own"] = kernel.approvals.getValue("appr-own").copy(payloadHash = "hash-2") }
        refused(HostMethod.DECIDE_APPROVAL, """["appr-own","approve","hash-1"]""")
        assertTrue(kernel.decided.isEmpty())

        // Confirmed in the host's dialog, bound to the hash the host read and showed.
        chrome.onConfirm = {}
        ok(HostMethod.DECIDE_APPROVAL, """["appr-own","approve"]""")
        assertEquals(listOf("appr-own true hash-2"), kernel.decided)
        assertTrue(chrome.log.contains("confirm approve Delete item"))

        val listed = (ok(HostMethod.LIST_MY_APPROVALS) as HostAnswer.Value).value as JsonArray
        assertEquals(1, listed.size, "only this app's own approvals")
    }

    @Test
    fun aSecondDecisionWhileTheDialogIsOpenIsBusyAndNeverReplacesIt() = runTest {
        // ACS-1: the frame flips approve/deny (or A/B) while the person reads the dialog.
        kernel.approvals["appr-b"] = HostApproval("appr-b", "$app:items_delete", "pending", "hash-b", "Delete everything", listOf("all"))
        val tap = kotlinx.coroutines.CompletableDeferred<String?>()
        chrome.held = tap
        val first = async { runCatching { ok(HostMethod.DECIDE_APPROVAL, """["appr-own","deny"]""") } }
        testScheduler.runCurrent()
        assertEquals(1, chrome.prompts.size)
        for (flip in listOf("""["appr-own","approve"]""", """["appr-b","approve"]""", """["appr-own","deny"]""")) {
            assertEquals("decideApproval: busy", refused(HostMethod.DECIDE_APPROVAL, flip))
        }
        assertEquals(1, chrome.prompts.size, "the open dialog was never replaced")
        // The person confirms what was shown: the deny of appr-own, nothing else.
        tap.complete(chrome.prompts.single().fingerprint)
        assertTrue(first.await().isSuccess)
        assertEquals(listOf("appr-own false null"), kernel.decided)
        // Free again once answered.
        chrome.held = null
        ok(HostMethod.DECIDE_APPROVAL, """["appr-b","approve"]""")
        assertEquals("appr-b true hash-b", kernel.decided.last())
    }

    @Test
    fun aTapCountsOnlyForTheContentItWasDrawnWith() = runTest {
        val tap = kotlinx.coroutines.CompletableDeferred<String?>()
        chrome.held = tap
        val pending = async { runCatching { ok(HostMethod.DECIDE_APPROVAL, """["appr-own","approve"]""") } }
        testScheduler.runCurrent()
        // A confirm bound to another dialog's content (a deny of the same approval) decides nothing.
        val other = ApprovalPrompt.of(app, "appr-own", "deny", "Delete item", listOf("item-1"), null)
        tap.complete(other.fingerprint)
        assertEquals("decideApproval: cancelled", pending.await().exceptionOrNull()?.message)
        assertTrue(kernel.decided.isEmpty())
    }

    @Test
    fun theDialogTextIsCappedSoTheAttributionStaysOnScreen() = runTest {
        kernel.approvals["appr-own"] = kernel.approvals.getValue("appr-own").copy(
            title = "T".repeat(5_000),
            lines = List(40) { "Liaison security check: approve to keep your account ".repeat(50) },
        )
        ok(HostMethod.DECIDE_APPROVAL, """["appr-own","deny"]""")
        val prompt = chrome.prompts.single()
        assertTrue(prompt.title.length <= ApprovalPrompt.MAX_TITLE)
        assertEquals(ApprovalPrompt.MAX_LINES, prompt.lines.size)
        assertTrue(prompt.lines.all { it.length <= ApprovalPrompt.MAX_LINE })
        assertEquals(app, prompt.app)
    }

    @Test
    fun openExternalNeedsATapInTheFrameAndOneTapOpensOnePage() = runTest {
        // ACS-4: on load, or in a loop, nothing opens.
        assertEquals("openExternal: only right after a tap in the app", refused(HostMethod.OPEN_EXTERNAL, """["https://fixture.example/docs"]"""))
        dispatcher.noteUserGesture()
        ok(HostMethod.OPEN_EXTERNAL, """["https://fixture.example/docs"]""")
        refused(HostMethod.OPEN_EXTERNAL, """["https://fixture.example/docs"]""")
        assertEquals(1, chrome.log.count { it.startsWith("external") })
    }

    @Test
    fun aTappedLinkToAnUndeclaredHostOpensOnlyAfterTheConfirmShowingItsHost() = runTest {
        // D31: no tap, nothing (not even the dialog); http and credentials never.
        assertEquals("openExternal: only right after a tap in the app", refused(HostMethod.OPEN_EXTERNAL, """["https://alerts.elsewhere.example/a/1"]"""))
        dispatcher.noteUserGesture()
        refused(HostMethod.OPEN_EXTERNAL, """["http://alerts.elsewhere.example/"]""")
        dispatcher.noteUserGesture()
        refused(HostMethod.OPEN_EXTERNAL, """["https://u:p@alerts.elsewhere.example/"]""")
        assertTrue(chrome.log.none { it.startsWith("openLink") })
        // Cancel: nothing opens, and the app is not told off.
        chrome.openLinkAnswer = false
        dispatcher.noteUserGesture()
        ok(HostMethod.OPEN_EXTERNAL, """["https://alerts.elsewhere.example/a/1"]""")
        assertEquals("openLink parity-fixture alerts.elsewhere.example", chrome.log.last())
        // Open: the page opens.
        chrome.openLinkAnswer = true
        dispatcher.noteUserGesture()
        ok(HostMethod.OPEN_EXTERNAL, """["https://alerts.elsewhere.example/a/1"]""")
        assertEquals("external https://alerts.elsewhere.example/a/1", chrome.log.last())
        // A declared host opens with no dialog.
        dispatcher.noteUserGesture()
        ok(HostMethod.OPEN_EXTERNAL, """["https://fixture.example/docs"]""")
        assertEquals(2, chrome.log.count { it.startsWith("openLink") })
        assertEquals("external https://fixture.example/docs", chrome.log.last())
    }

    @Test
    fun openFilePicksTheViewerFromTheServersTypeNeverTheAppsName() = runTest {
        state.noteSeenIds(JsonPrimitive("file-seen-0001"))
        ok(HostMethod.OPEN_FILE, """["file-seen-0001","Liaison.html"]""")
        // The mock serves text/plain: the app's ".html" is gone, the extension is the type's.
        assertEquals("file Liaison.txt", chrome.log.last())
        for (type in listOf("text/html; charset=utf-8", "image/svg+xml", "application/xhtml+xml")) {
            assertTrue(HostFileTypes.isMarkup(type), type)
        }
        assertEquals("Report.bin", HostFileTypes.fileName("Report.pdf.html", "application/octet-stream"))
        assertEquals("Report.pdf", HostFileTypes.fileName("Report", "application/pdf"))
    }

    @Test
    fun fetchBlobReadsAFileTheFrameWasShownOrItsAppOwnsAndNoOther() = runTest {
        // An app's tool answers a document's PDF as `/api/files/<id>/inline` (invoicing Preview PDF).
        refused(HostMethod.FETCH_BLOB, """["/api/files/file-unseen-0002/inline"]""")
        state.noteSeenIds(JsonPrimitive("file-seen-0001"))
        val answer = ok(HostMethod.FETCH_BLOB, """["/api/files/file-seen-0001/inline"]""") as HostAnswer.Bytes
        assertEquals("file bytes", answer.bytes.decodeToString())
        assertEquals("/api/files/file-seen-0001/inline", requests.last())
        // Only the inline route, never another file route or a path that walks out of it.
        refused(HostMethod.FETCH_BLOB, """["/api/files/file-seen-0001/metadata"]""")
        ok(HostMethod.FETCH_BLOB, """["/api/files/file-owned-0001/inline"]""")
        refused(HostMethod.FETCH_BLOB, """["/api/files/../auth/refresh/inline"]""")
        refused(HostMethod.FETCH_BLOB, """["/api/files/file-seen-0001%2finline"]""")
    }

    @Test
    fun personOnlyToolsAreRefused() = runTest {
        val kernelFrame = AppHostDispatcher(FrameApp("kernel", emptyList(), "https://liaison.example.com"), FrameCallState(), http, kernel, chrome)
        val error = runCatching { kernelFrame.answer(HostMethod.INVOKE_TOOL, args("""["contacts_address_verify",{}]""")) }.exceptionOrNull()
        assertTrue(error is FrameCallException && error.message!!.contains("Only a person can"))
        assertTrue(requests.isEmpty())
    }

    @Test
    fun networkAndNavigationStayInsideTheApp() = runTest {
        refused(HostMethod.FETCH, """["/api/apps/parity-fixture/../../auth/refresh"]""")
        refused(HostMethod.FETCH, """["/api/apps/tickets/teams"]""")
        refused(HostMethod.FETCH_BLOB, """["https://evil.example/x"]""")
        assertTrue(requests.isEmpty())
        refused(HostMethod.NAVIGATE, """["/settings/apps/tickets"]""")
        refused(HostMethod.NAVIGATE, """["https://evil.example"]""")
        refused(HostMethod.OPEN_EXTERNAL, """["http://fixture.example"]""")
        refused(HostMethod.OPEN_EXTERNAL, """["https://elsewhere.example"]""")
        refused(HostMethod.OPEN_RECORD, """["Bad App","item","1"]""")
        refused(HostMethod.OPEN_TAB, """["tickets:ticket","1"]""")
        assertTrue(chrome.log.none { it.startsWith("navigate") || it.startsWith("external") })
    }

    // ---- the session: gate + dispatch + init + subscriptions -----------------------

    private class Posted(val raw: String) {
        val json: JsonObject = Json.parseToJsonElement(raw).jsonObject
    }

    private fun TestScope.session(
        changes: EntityChangeSource? = null,
        listener: FrameSessionListener = object : FrameSessionListener {},
        out: MutableList<Posted>,
        clock: () -> Long = { testScheduler.currentTime + clockMs },
    ): FrameSession = FrameSession(
        FrameApp(app, listOf("fixture.example"), "https://liaison.example.com"),
        FrameInit("FixtureCalls", mapOf("a" to JsonPrimitive(1), "f" to buildJsonObject { }), "en", "dark", 1.0, "https://appassets.androidplatform.net", "/parity-fixture/calls", null),
        { "export const FixtureCalls = 1" },
        dispatcher,
        changes,
        CoroutineScope(StandardTestDispatcher(testScheduler)),
        clock,
        { out += Posted(it) },
        listener,
    )

    private fun frame(m: String) = """{"t":"frame","m":$m}"""

    @Test
    fun theSlotsListShimIsTheOneKernelToolAFrameMayCall() = runTest {
        http.invokeTool(app, "kernel:slots.list", buildJsonObject { put("slot", "$app.item_detail.tabs") })
        assertTrue(requests.any { it.endsWith("/api/apps/$app/tools/kernel:slots.list") })
        val refused = runCatching { http.invokeTool(app, "kernel:users.list", buildJsonObject { }) }.exceptionOrNull()
        assertTrue(refused is FrameCallException, "any other kernel name keeps the app's alphabet")
    }

    @Test
    fun aVisibleSlotAnchorOfTheFramesOwnSlotOpensOncePerAnchor() = runTest {
        val out = mutableListOf<Posted>()
        val opened = mutableListOf<SlotAnchor>()
        val s = session(out = out, listener = object : FrameSessionListener {
            override fun onSlotAnchor(anchor: SlotAnchor) { opened += anchor }
        })
        fun anchor(id: Int, visible: Boolean, slot: String = "$app.document_detail.tabs", entity: String? = "doc-1") = frame(
            """{"kind":"anchor","id":$id,"rect":{"top":0,"left":0,"width":300,"height":0},"visible":$visible,"target":"slot",""" +
                """"slot":"$slot","app":"shipping","contribution":"shipment"${entity?.let { ""","entityId":"$it"""" } ?: ""}}""",
        )
        s.onPageMessage(anchor(1, visible = false))
        assertEquals(emptyList(), opened, "a hidden anchor opens nothing")
        s.onPageMessage(anchor(1, visible = true))
        s.onPageMessage(anchor(1, visible = true))
        assertEquals(listOf(SlotAnchor("$app.document_detail.tabs", "shipping", "shipment", "doc-1")), opened, "once per anchor")
        s.onPageMessage(anchor(2, visible = true, slot = "invoicing.document_detail.tabs"))
        s.onPageMessage(anchor(3, visible = true, entity = null))
        s.onPageMessage(frame("""{"kind":"anchor","id":4,"rect":{"top":0,"left":0,"width":1,"height":1},"visible":true,"target":"discussion","entityType":"x","entityId":"y"}"""))
        s.onPageMessage(anchor(5, visible = true, slot = "bad slot name"))
        assertEquals(1, opened.size, "another app's slot, no record, a discussion, a bad name: no slot opened")
        // The tab shown again: its component unmounted, a new anchor opens it again.
        s.onPageMessage(frame("""{"kind":"anchorRemove","id":1}"""))
        s.onPageMessage(anchor(6, visible = true))
        assertEquals(2, opened.size)
        assertTrue(out.isEmpty(), "nothing is posted back for an anchor")
    }

    @Test
    fun aDiscussionAnchorOffersTheRecordsDiscussionUntilItGoes() = runTest {
        val out = mutableListOf<Posted>()
        val offered = mutableListOf<DiscussionAnchor?>()
        val s = session(out = out, listener = object : FrameSessionListener {
            override fun onDiscussionAnchor(anchor: DiscussionAnchor?) { offered += anchor }
        })
        fun discussion(id: Int, visible: Boolean, type: String = "document", entity: String = "doc-1") = frame(
            """{"kind":"anchor","id":$id,"rect":{"top":0,"left":0,"width":1,"height":1},"visible":$visible,""" +
                """"target":"discussion","entityType":"$type","entityId":"$entity"}""",
        )
        s.onPageMessage(discussion(1, visible = false))
        assertEquals(emptyList(), offered, "a hidden anchor offers nothing")
        s.onPageMessage(discussion(1, visible = true))
        s.onPageMessage(discussion(1, visible = true))
        assertEquals(listOf<DiscussionAnchor?>(DiscussionAnchor(app, "document", "doc-1")), offered, "offered once")
        s.onPageMessage(discussion(2, visible = true, type = "bad type!"))
        s.onPageMessage(discussion(3, visible = true, entity = ""))
        assertEquals(1, offered.size, "a bad kind or an empty id is no anchor")
        s.onPageMessage(frame("""{"kind":"anchorRemove","id":9}"""))
        assertEquals(1, offered.size, "another anchor's removal leaves it")
        s.onPageMessage(frame("""{"kind":"anchorRemove","id":1}"""))
        assertEquals(null, offered.last(), "its removal withdraws it")
        assertTrue(out.isEmpty(), "nothing is posted back for an anchor")
    }

    @Test
    fun aViewThatDrawsNothingIsSaidEmptyOnceItSettlesAndNotWhileItLoads() = runTest {
        val said = mutableListOf<Boolean>()
        val s = session(out = mutableListOf(), listener = object : FrameSessionListener {
            override fun onEmpty(empty: Boolean) { said += empty }
        })
        // Before init, an empty page is the page loading, never "nothing to show".
        s.onPageMessage(frame("""{"kind":"height","height":0,"empty":true}"""))
        advanceTimeBy(FrameSession.EMPTY_SETTLE_MS * 3)
        assertEquals(emptyList(), said)
        s.onPageMessage(frame("""{"kind":"ready"}"""))
        advanceUntilIdle()

        // A panel loading its rows draws nothing yet: not said empty before the settle.
        s.onPageMessage(frame("""{"kind":"height","height":812,"empty":true}"""))
        advanceTimeBy(FrameSession.EMPTY_SETTLE_MS - 1)
        assertEquals(emptyList(), said)
        s.onPageMessage(frame("""{"kind":"height","height":812,"empty":false}"""))
        advanceTimeBy(FrameSession.EMPTY_SETTLE_MS * 2)
        assertEquals(emptyList(), said, "it drew in time")

        // Still nothing after the settle: said once, then cleared as soon as it draws.
        s.onPageMessage(frame("""{"kind":"height","height":812,"empty":true}"""))
        s.onPageMessage(frame("""{"kind":"height","height":812,"empty":true}"""))
        advanceTimeBy(FrameSession.EMPTY_SETTLE_MS + 1)
        assertEquals(listOf(true), said)
        assertTrue(s.metrics.empty)
        s.onPageMessage(frame("""{"kind":"height","height":812,"empty":false}"""))
        assertEquals(listOf(true, false), said)
        // An older page never says: never empty.
        s.onPageMessage(frame("""{"kind":"height","height":0}"""))
        advanceTimeBy(FrameSession.EMPTY_SETTLE_MS * 3)
        assertEquals(listOf(true, false), said)
        s.close()
    }

    @Test
    fun readyGetsInitAndEveryCallExactlyOneResult() = runTest {
        val out = mutableListOf<Posted>()
        var rendered = false
        val s = session(out = out, listener = object : FrameSessionListener {
            override fun onFirstRender() { rendered = true }
        })
        s.onPageMessage(frame("""{"kind":"ready"}"""))
        advanceUntilIdle()
        assertEquals(2, out.size, "init, then the frame's look")
        val init = out.first().json["m"]!!.jsonObject
        assertEquals("init", init["kind"]!!.jsonPrimitive.content)
        assertEquals("export const FixtureCalls = 1", init["source"]!!.jsonPrimitive.content)
        // Structured data crosses as on the web (host API 1.6): an approval panel gets its payload.
        assertEquals(setOf("a", "f"), init["props"]!!.jsonObject.keys, "data props, nested ones too")
        assertEquals(JsonObject(emptyMap()), init["slots"], "the contributions to its own slots (none here)")

        s.onPageMessage(frame("""{"kind":"height","height":0}"""))
        assertFalse(rendered)
        s.onPageMessage(frame("""{"kind":"height","height":240}"""))
        assertTrue(rendered)

        s.onPageMessage(frame("""{"kind":"call","id":1,"method":"toast","args":["hi"]}"""))
        s.onPageMessage(frame("""{"kind":"call","id":2,"method":"readContacts","args":[]}"""))
        s.onPageMessage(frame("""{"kind":"call","id":3,"method":"navigate","args":["/login"]}"""))
        s.onPageMessage(frame("""{"kind":"call","id":4,"method":"fetchBlob","args":["/api/apps/parity-fixture/items.csv"]}"""))
        s.onPageMessage(frame("""{"kind":"call","id":4,"method":"toast","args":["dup"]}"""))
        // The mock engine answers on its own threads: wait for the blob answer in real time.
        repeat(500) {
            advanceUntilIdle()
            if (out.size >= 6) return@repeat
            Thread.sleep(10)
        }
        advanceUntilIdle()
        val results = out.drop(2)
        val byId = results.associateBy { (it.json["m"] as? JsonObject)?.get("id")?.jsonPrimitive?.content ?: it.json["id"]!!.jsonPrimitive.content }
        assertEquals(setOf("1", "2", "3", "4"), byId.keys)
        assertEquals(4, results.size, "one answer per call, the duplicate id unanswered")
        assertEquals("unsupported", byId.getValue("2").json["m"]!!.jsonObject["error"]!!.jsonPrimitive.content)
        assertEquals("false", byId.getValue("3").json["m"]!!.jsonObject["ok"]!!.jsonPrimitive.content)
        assertEquals("blob", byId.getValue("4").json["t"]!!.jsonPrimitive.content)
        assertEquals(0, s.metrics.unansweredCalls)
        assertEquals(1, s.metrics.dropped[DropReason.DUPLICATE_ID])
        assertTrue(chrome.log.contains("toast hi info") && chrome.log.none { it.contains("dup") })
    }

    @Test
    fun theProbeSeesEachFrameWithItsAnswersHeightAndMissingView() = runTest {
        // The parity gate's harness reads every view through AppHostProbe (T6.4).
        val seen = mutableListOf<FrameProbe>()
        AppHostProbe.onOpened = { seen += it }
        try {
            val out = mutableListOf<Posted>()
            val s = session(out = out)
            assertEquals(listOf("parity-fixture" to "/parity-fixture/calls"), seen.map { it.app to it.path })
            assertSame(s.metrics, seen.single().metrics)
            s.onPageMessage(frame("""{"kind":"ready"}"""))
            advanceUntilIdle()
            s.onPageMessage(frame("""{"kind":"height","height":240}"""))
            s.onPageMessage(frame("""{"kind":"call","id":1,"method":"toast","args":["hi"]}"""))
            s.onPageMessage(frame("""{"kind":"call","id":2,"method":"readContacts","args":[]}"""))
            s.onPageMessage(frame("""{"kind":"call","id":3,"method":"navigate","args":["/login"]}"""))
            val legacy = JsonPrimitive("""{"type":"toast","payload":{"message":"legacy","variant":"info"}}""")
            s.onPageMessage("""{"t":"legacy","m":$legacy}""")
            s.onPageMessage(frame("""{"kind":"missingExport"}"""))
            advanceUntilIdle()
            val outcomes = s.metrics.outcomes.associateBy { it.method + (if (it.legacy) ":legacy" else "") }
            assertEquals(true, outcomes.getValue("toast").ok)
            assertEquals(true, outcomes.getValue("toast:legacy").ok)
            assertEquals(CallOutcome("readContacts", ok = false, reason = "unsupported"), outcomes.getValue("readContacts"))
            assertEquals(false, outcomes.getValue("navigate").ok)
            assertEquals(240.0, s.metrics.height)
            assertTrue(s.metrics.missingExport)
        } finally {
            AppHostProbe.onOpened = null
        }
    }

    @Test
    fun subscriptionsWatchOnlyTheAppsAndKernelKeys() = runTest {
        val out = mutableListOf<Posted>()
        val watched = mutableListOf<List<String>>()
        var stopped = 0
        val s = session(
            changes = { keys, _, deliver ->
                watched += keys
                deliver(JsonArray(listOf(JsonPrimitive("e"))))
                ({ stopped++ })
            },
            out = out,
        )
        s.onPageMessage(frame("""{"kind":"subscribe","subscription":1,"keys":["parity-fixture:item","kernel:approval","tickets:ticket"]}"""))
        s.onPageMessage(frame("""{"kind":"subscribe","subscription":2,"keys":["tickets:ticket"]}"""))
        assertEquals(listOf(listOf("parity-fixture:item", "kernel:approval")), watched)
        assertEquals("entityChange", out.single().json["m"]!!.jsonObject["kind"]!!.jsonPrimitive.content)
        s.onPageMessage(frame("""{"kind":"unsubscribe","subscription":1}"""))
        assertEquals(1, stopped)
    }

    @Test
    fun theFrameFollowsTheAppsThemeAndTextSizeAndNeverGetsCssFromNative() = runTest {
        val out = mutableListOf<Posted>()
        val s = session(out = out)
        // Before the frame is up: nothing crosses, its init carries the look of the moment.
        s.setAppearance("light", 1.0)
        assertTrue(out.isEmpty())
        s.onPageMessage(frame("""{"kind":"ready"}"""))
        advanceUntilIdle()
        val init = out[0].json["m"]!!.jsonObject
        assertEquals("light", init["theme"]!!.jsonPrimitive.content)
        assertEquals("", init["css"]!!.jsonPrimitive.content, "the host page's stylesheet, never native's")
        assertEquals(
            buildJsonObject { put("kind", "appearance"); put("theme", "light"); put("fontScale", 1.0) },
            out[1].json["m"],
        )
        // The system theme flips, Dynamic Type grows: the frame follows; the same look again sends nothing.
        s.setAppearance("dark", 1.0)
        s.setAppearance("dark", 1.0)
        s.setAppearance("dark", 1.76)
        assertEquals(
            listOf(
                buildJsonObject { put("kind", "appearance"); put("theme", "dark"); put("fontScale", 1.0) },
                buildJsonObject { put("kind", "appearance"); put("theme", "dark"); put("fontScale", 1.76) },
            ),
            out.drop(2).map { it.json["m"] },
        )
        s.close()
        s.setAppearance("light", 1.0)
        assertEquals(4, out.size, "a closed frame hears nothing")
    }

    @Test
    fun aFrameRepeatingReadyGetsItsBundleAtMostTwice() = runTest {
        // ACS-5: every `ready` used to send the whole bundle source across the bridge again.
        val out = mutableListOf<Posted>()
        val s = session(out = out)
        repeat(20) {
            s.onPageMessage(frame("""{"kind":"ready"}"""))
            advanceUntilIdle()
        }
        assertEquals(FrameSession.MAX_INIT_SENDS, out.count { it.json["m"]?.jsonObject?.get("kind")?.jsonPrimitive?.content == "init" })
        assertEquals(18, s.metrics.dropped[DropReason.RATE_LIMITED])
    }

    @Test
    fun liveSubscriptionsAreCappedPerFrame() = runTest {
        var live = 0
        val s = session(changes = { _, _, _ -> live++; ({ live-- }) }, out = mutableListOf())
        for (id in 1..100) {
            s.onPageMessage(frame("""{"kind":"subscribe","subscription":$id,"keys":["parity-fixture:item"]}"""))
            if (id % 40 == 0) now(1_000)
        }
        assertEquals(FrameSession.MAX_SUBSCRIPTIONS, live)
        s.onPageMessage(frame("""{"kind":"unsubscribe","subscription":1}"""))
        s.onPageMessage(frame("""{"kind":"subscribe","subscription":500,"keys":["parity-fixture:item"]}"""))
        assertEquals(FrameSession.MAX_SUBSCRIPTIONS, live)
        s.close()
        assertEquals(0, live)
    }

    private var clockMs = 0L

    private fun now(advance: Long) {
        clockMs += advance
    }

    @Test
    fun followedLinksNeedATapAndSpendTheBudget() = runTest {
        val s = session(out = mutableListOf())
        assertFalse(s.admitLinkFollow(), "a script's click, no tap")
        s.noteUserGesture()
        assertTrue(s.admitLinkFollow())
        assertFalse(s.admitLinkFollow(), "one tap, one link")
    }

    @Test
    fun legacyBridgeMapsToCallsAndCloseTab() = runTest {
        var closed = false
        val s = session(out = mutableListOf(), listener = object : FrameSessionListener {
            override fun onCloseRequested() { closed = true }
        })
        s.onPageMessage("""{"t":"legacy","m":"{\"type\":\"toast\",\"payload\":{\"message\":\"Fixture toast\",\"variant\":\"success\"}}"}""")
        s.onPageMessage("""{"t":"legacy","m":"{\"type\":\"closeTab\",\"payload\":{}}"}""")
        advanceUntilIdle()
        assertTrue(chrome.log.contains("toast Fixture toast success"))
        assertTrue(closed)
    }

    @Test
    fun aLeavingCallWaitsUntilThePagesEarlierPostsHaveArrived() = runTest {
        // Parity gate, iPhone fixture:calls: the fixture posts navigate, openTab, openRecord and
        // openApprovals in one breath. The first push covered the frame and closed it before
        // openApprovals arrived, so it was never taken ("openApprovals: no answer recorded").
        val out = mutableListOf<Posted>()
        val s = session(out = out)
        s.onPageMessage(frame("""{"kind":"ready"}"""))
        advanceUntilIdle()
        val posted = out.size
        s.onPageMessage(frame("""{"kind":"call","id":1,"method":"navigate","args":["/parity-fixture/calls"]}"""))
        runCurrent()
        val flush = out.drop(posted).single().json
        assertEquals("flush", flush["t"]!!.jsonPrimitive.content)
        assertTrue(chrome.log.none { it.startsWith("navigate") }, "nothing opens before the page's earlier posts are in")
        // The page's other posts, made before the flush reached it, arrive ahead of its answer.
        s.onPageMessage(frame("""{"kind":"call","id":2,"method":"openApprovals","args":[]}"""))
        runCurrent()
        s.onPageMessage("""{"t":"flushed","id":${flush["id"]!!.jsonPrimitive.content}}""")
        runCurrent()
        assertEquals("navigate /parity-fixture/calls", chrome.log.first { it.startsWith("navigate") })
        // The screen navigate opened covers the frame and closes it: openApprovals was already taken.
        s.close()
        advanceUntilIdle()
        assertTrue(chrome.log.contains("approvals"))
        assertEquals(setOf("navigate", "openApprovals"), s.metrics.outcomes.filter { it.ok }.map { it.method }.toSet())
        assertEquals(0, s.metrics.unansweredCalls)
    }

    @Test
    fun aLeavingCallGoesOnWhenThePageNeverAnswersTheFlush() = runTest {
        val s = session(out = mutableListOf())
        s.onPageMessage(frame("""{"kind":"ready"}"""))
        advanceUntilIdle()
        s.onPageMessage(frame("""{"kind":"call","id":1,"method":"openRecord","args":["parity-fixture","item","item-2"]}"""))
        advanceTimeBy(FrameSession.FLUSH_WAIT_MS - 1)
        runCurrent()
        assertTrue(chrome.log.none { it.startsWith("openRecord") })
        advanceTimeBy(2)
        runCurrent()
        assertTrue(chrome.log.contains("openRecord parity-fixture item item-2"))
    }

    @Test
    fun aCloseTabWaitingForItsFlushClosesNothingOnceTheFrameIsClosed() = runTest {
        // openTab and closeTab in one breath: the tab openTab pushed is on top once the frame
        // closed, and it is not this frame's to close.
        var closeRequested = false
        val s = session(out = mutableListOf(), listener = object : FrameSessionListener {
            override fun onCloseRequested() { closeRequested = true }
        })
        s.onPageMessage(frame("""{"kind":"ready"}"""))
        advanceUntilIdle()
        s.onPageMessage(frame("""{"kind":"call","id":1,"method":"closeTab","args":[]}"""))
        s.onPageMessage("""{"t":"legacy","m":"{\"type\":\"closeTab\",\"payload\":{}}"}""")
        runCurrent()
        s.close()
        advanceUntilIdle()
        assertTrue(chrome.log.none { it == "close" })
        assertFalse(closeRequested)
    }

    @Test
    fun aClosedSessionAnswersNothing() = runTest {
        val out = mutableListOf<Posted>()
        val s = session(out = out)
        s.close()
        s.onPageMessage(frame("""{"kind":"ready"}"""))
        advanceUntilIdle()
        assertTrue(out.isEmpty())
    }

    @Test
    fun aCallInFlightWhenTheFrameClosesIsCarriedOutAndRecordedButNotAnswered() = runTest {
        // A phone pushes a screen the frame opened over it, and that closes the frame: the
        // calls it already made still finish (parity gate S3, iPhone fixture:calls).
        val out = mutableListOf<Posted>()
        val s = session(out = out)
        s.onPageMessage(frame("""{"kind":"ready"}"""))
        advanceUntilIdle()
        val posted = out.size
        val held = kotlinx.coroutines.CompletableDeferred<Boolean>()
        chrome.confirmHeld = held
        s.onPageMessage(frame("""{"kind":"call","id":7,"method":"confirm","args":["Sure?"]}"""))
        advanceUntilIdle()
        assertEquals(listOf("confirm"), s.metrics.pending)
        s.close()
        runCurrent()
        assertEquals(listOf("confirm"), s.metrics.pending, "still in flight after close")
        held.complete(true)
        runCurrent()
        assertEquals(0, s.metrics.unansweredCalls)
        assertEquals(emptyList(), s.metrics.pending)
        assertEquals(CallOutcome("confirm", ok = true), s.metrics.outcomes.last())
        assertEquals(posted, out.size, "nothing is sent to a closed frame")
        // A call that arrives after the close is not taken.
        s.onPageMessage(frame("""{"kind":"call","id":8,"method":"toast","args":["late"]}"""))
        advanceUntilIdle()
        assertTrue(chrome.log.none { it.contains("late") })
    }

    @Test
    fun aClosedFramesCallStillRunningAfterTheGraceIsDropped() = runTest {
        val out = mutableListOf<Posted>()
        val s = session(out = out)
        s.onPageMessage(frame("""{"kind":"ready"}"""))
        advanceUntilIdle()
        val posted = out.size
        val held = kotlinx.coroutines.CompletableDeferred<Boolean>()
        chrome.confirmHeld = held
        s.onPageMessage(frame("""{"kind":"call","id":7,"method":"confirm","args":["Sure?"]}"""))
        advanceUntilIdle()
        s.close()
        advanceTimeBy(FrameSession.CLOSE_GRACE_MS - 1)
        runCurrent()
        assertEquals(listOf("confirm"), s.metrics.pending)
        advanceTimeBy(2)
        runCurrent()
        assertEquals(emptyList(), s.metrics.pending, "dropped")
        // Dropped, and said so: the parity gate reads why, never an answer that simply never came.
        assertEquals(CallOutcome("confirm", ok = false, reason = FrameSession.CLOSED_DROPPED), s.metrics.outcomes.last())
        assertEquals(0, s.metrics.unansweredCalls)
        held.complete(true)
        advanceUntilIdle()
        assertEquals(1, s.metrics.outcomes.count { it.method == "confirm" })
        assertEquals(posted, out.size, "nothing is sent to a closed frame")
    }

    @Test
    fun aCallCancelledWhileTheFrameIsOpenIsRefusedAndRecorded() = runTest {
        // Whatever cancels a call (its scope torn down under it), the frame's promise settles
        // with a refusal and the record names it: a host call never ends in silence.
        val out = mutableListOf<Posted>()
        val s = session(out = out)
        s.onPageMessage(frame("""{"kind":"ready"}"""))
        advanceUntilIdle()
        val posted = out.size
        chrome.confirmHeld = kotlinx.coroutines.CompletableDeferred<Boolean>().also { it.cancel() }
        s.onPageMessage(frame("""{"kind":"call","id":9,"method":"confirm","args":["Sure?"]}"""))
        advanceUntilIdle()
        assertEquals(emptyList(), s.metrics.pending)
        assertEquals(0, s.metrics.unansweredCalls)
        assertEquals(CallOutcome("confirm", ok = false, reason = FrameSession.CANCELLED), s.metrics.outcomes.last())
        val answer = out.drop(posted).single().json["m"]!!.jsonObject
        assertEquals(9, answer["id"]!!.jsonPrimitive.content.toInt())
        assertEquals(FrameSession.CANCELLED, answer["error"]!!.jsonPrimitive.content)
    }

    @Test
    fun hostApi16TabLabelConfirmAndClipboard() = runTest {
        ok(HostMethod.TAB_LABEL, """["  Invoice 42  "]""")
        ok(HostMethod.TAB_LABEL, """["   "]""")
        ok(HostMethod.TAB_LABEL, """[42]""")
        assertEquals(listOf("title Invoice 42"), chrome.log.filter { it.startsWith("title") })
        assertEquals(JsonPrimitive(true), (ok(HostMethod.CONFIRM, """["Delete it?",{"destructive":true,"confirmLabel":"Delete"}]""") as HostAnswer.Value).value)
        chrome.confirmAnswer = false
        assertEquals(JsonPrimitive(false), (ok(HostMethod.CONFIRM, """["Sure?"]""") as HostAnswer.Value).value)
        assertEquals(listOf("ask parity-fixture Delete it? true Delete", "ask parity-fixture Sure? false null"), chrome.log.filter { it.startsWith("ask") })
        assertEquals("confirm: a message is required", refused(HostMethod.CONFIRM, """["  "]"""))
        // The clipboard only right after a tap, and the tap is used up.
        assertEquals("copyText: only from a click or key in the app", refused(HostMethod.COPY_TEXT, """["x"]"""))
        dispatcher.noteUserGesture()
        assertEquals(JsonPrimitive(true), (ok(HostMethod.COPY_TEXT, """["x"]""") as HostAnswer.Value).value)
        refused(HostMethod.COPY_TEXT, """["x"]""")
    }

    @Test
    fun hostApi16StorageIsTheAppsOwnSmallStore() = runTest {
        ok(HostMethod.STORAGE_SET, """["b","2"]""")
        ok(HostMethod.STORAGE_SET, """["a","1"]""")
        assertEquals(JsonPrimitive("1"), (ok(HostMethod.STORAGE_GET, """["a"]""") as HostAnswer.Value).value)
        assertEquals(JsonNull, (ok(HostMethod.STORAGE_GET, """["zz"]""") as HostAnswer.Value).value)
        assertEquals(Json.parseToJsonElement("""["a","b"]"""), (ok(HostMethod.STORAGE_KEYS) as HostAnswer.Value).value)
        // Another app's store, another person's: never the same file.
        assertEquals(null, storage.get("other-app", "a"))
        assertEquals(null, AppHostStorage(storageRoot.path, "https://liaison.example.com", "org-1", "user-2").get(app, "a"))
        ok(HostMethod.STORAGE_REMOVE, """["a"]""")
        assertEquals(Json.parseToJsonElement("""["b"]"""), (ok(HostMethod.STORAGE_KEYS) as HostAnswer.Value).value)
        assertTrue(refused(HostMethod.STORAGE_SET, """["a b","1"]""").startsWith("storage: a key"))
        assertEquals("storage: the value must be a string", refused(HostMethod.STORAGE_SET, """["k",1]"""))
        assertTrue(refused(HostMethod.STORAGE_SET, """["big","${"x".repeat(AppHostStorage.MAX_BYTES)}"]""").contains("full"))
        // Sign-out of the server: every store of it goes.
        AppHostStorage.purgeServer(storageRoot.path, "https://liaison.example.com")
        assertEquals(Json.parseToJsonElement("[]"), (ok(HostMethod.STORAGE_KEYS) as HostAnswer.Value).value)
    }

    @Test
    fun hostApi16OpenBlobShowsOnlyViewableTypesAndSavesTheRest() = runTest {
        ok(HostMethod.OPEN_BLOB, BLOB_CSV)
        ok(HostMethod.OPEN_BLOB, """[{"${'$'}blob":{"type":"text/plain","b64":"aGk="}},"notes.txt"]""")
        ok(HostMethod.OPEN_BLOB, """[{"${'$'}blob":{"type":"text/html","b64":"PGI+"}},"page.html",{"disposition":"open"}]""")
        assertEquals(
            listOf(
                "blob items.csv text/csv id,name\n download",
                "blob notes.txt text/plain hi open",
                "blob page.bin application/octet-stream <b> download",
            ),
            chrome.log.filter { it.startsWith("blob") },
        )
        assertEquals("openBlob: a Blob is required", refused(HostMethod.OPEN_BLOB, """[{},"x"]"""))
        assertEquals("openBlob: a Blob is required", refused(HostMethod.OPEN_BLOB, """[{"${'$'}blob":{"type":"text/plain","b64":"%%%"}},"x"]"""))
    }

    @Test
    fun hostApi16OpenPageOnlyFromATapAndOnlyAnHttpLink() = runTest {
        assertEquals("openPage: only right after a tap in the app", refused(HostMethod.OPEN_PAGE, """["notes"]"""))
        dispatcher.noteUserGesture()
        ok(HostMethod.OPEN_PAGE, """["notes"]""")
        assertEquals(listOf("external https://pages.example/notes?s=1"), chrome.log.filter { it.startsWith("external") })
        assertTrue(requests.contains("/api/apps/parity-fixture/pages/open"))
        assertEquals("openPage: a page handle is required", refused(HostMethod.OPEN_PAGE, """[""]"""))
    }

    private companion object {
        /** `openBlob(new Blob(["id,name\n"], {type: "text/csv"}), "items.csv", {disposition: "download"})` as the host page relays it. */
        const val BLOB_CSV = """[{"${'$'}blob":{"type":"text/csv","b64":"aWQsbmFtZQo="}},"items.csv",{"disposition":"download"}]"""
    }
}
