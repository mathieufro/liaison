// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.knowledge

import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.error
import sh.liaison.core.api.json
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetKnowledgeTreeDataItem
import sh.liaison.core.contract.SearchKnowledgeData
import sh.liaison.core.contract.SearchKnowledgeDataHitsItem
import sh.liaison.core.contract.SearchKnowledgeDataSourceStatusesItem
import sh.liaison.core.contract.SearchKnowledgeDataSourceStatusesItemState
import sh.liaison.core.contract.SearchKnowledgeRequest
import sh.liaison.core.files.FileTransport
import sh.liaison.core.files.TransferAnswer
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.RouteResult
import sh.liaison.core.routing.Router
import sh.liaison.core.routing.RouterContext
import sh.liaison.core.server.ServerOrigin

/** The knowledge core: tree, merge, search paging, refusals, Notion import, links. */
@OptIn(ExperimentalCoroutinesApi::class)
class KnowledgeCoreTest {
    // ---- tree ----------------------------------------------------------------------------

    private val treeJson = """[
      {"id":"f1","kind":"folder","name":"Policies","parentId":null,"ownerUserId":null,"children":[
        {"id":"f2","kind":"folder","name":"HR","parentId":"f1","ownerUserId":null,"children":[],"documents":[{"id":"d2","title":"Leave","canEdit":true}]}
      ],"documents":[{"id":"d1","title":"Travel","canEdit":true},{"id":"d3","title":"Synced","canEdit":false,"syncedSourceId":"s1"}]},
      {"id":"f9","kind":"folder","name":"Drive","parentId":null,"ownerUserId":null,"syncedSourceId":"s1","children":[],"documents":[]},
      {"id":"p1","kind":"folder","name":"Mine","parentId":null,"ownerUserId":"u1","children":[],"documents":[{"id":"d2","title":"Leave","canEdit":true}]},
      {"id":"__personal_notes__","kind":"personal_notes","name":"Personal notes","parentId":null,"ownerUserId":"u1","virtual":true,"children":[],"documents":[{"id":"n1","title":"Note","canEdit":true}]},
      {"id":"__unfiled__","kind":"unfiled","name":"Unfiled","parentId":null,"ownerUserId":null,"virtual":true,"children":[],"documents":[{"id":"u9","title":"Loose","canEdit":true}]},
      {"id":"__shared_with_me__","kind":"shared_with_me","name":"Shared with me","parentId":null,"ownerUserId":null,"virtual":true,"children":[],"documents":[]}
    ]"""

    private fun tree(): KnowledgeTree =
        KnowledgeTree.of(ContractJson.decodeFromString(kotlinx.serialization.builtins.ListSerializer(GetKnowledgeTreeDataItem.serializer()), treeJson), "u1")

    @Test
    fun theTreeSplitsAsTheWebSidebarDoes() {
        val t = tree()
        assertEquals(listOf("p1", "__personal_notes__"), t.personal.map { it.id })
        assertEquals(listOf("f1", "f9"), t.shared.map { it.id })
        assertEquals("__unfiled__", t.unfiled?.id)
        assertEquals("__shared_with_me__", t.sharedWithMe?.id)
        assertTrue(t.folder("f9")!!.synced)
        assertEquals(listOf("f1", "f2"), t.path("f2").map { it.id })
        assertEquals(setOf("f2", "p1"), t.placesOf("d2").map { it.id }.toSet())
        assertEquals("Leave", t.pageTitle("d2"))
        assertEquals(3, t.folder("f1")!!.pageCount)
    }

    @Test
    fun rowsFlattenOnlyOpenFoldersWithStableKeys() {
        val t = tree()
        val closed = t.rows(t.shared, emptySet())
        assertEquals(listOf("f:f1", "f:f9"), closed.map { it.key })
        val open = t.rows(t.shared, setOf("f1", "f2"))
        assertEquals(listOf("f:f1", "f:f2", "p:f2:d2", "p:f1:d1", "p:f1:d3", "f:f9"), open.map { it.key })
        assertEquals(2, open[2].depth)
    }

    @Test
    fun moveTargetsLeaveOutTheFolderItselfItsInsideAndSyncedFolders() {
        val t = tree()
        assertEquals(listOf("f1", "f2", "p1"), t.moveTargets().map { it.id })
        assertEquals(listOf("p1"), t.moveTargets(excluding = "f1").map { it.id })
        assertEquals(listOf("f2"), t.moveTargets("hr").map { it.id })
        assertEquals(listOf("Policies"), t.moveTargets("hr").single().path)
    }

    // ---- merge ---------------------------------------------------------------------------

    @Test
    fun mergeKeepsEditsToDifferentBlocksAndRefusesTheSameBlock() {
        assertEquals("a!\nb\nc?", PageMerge.mergeBodies("a\nb\nc", "a!\nb\nc", "a\nb\nc?"))
        assertNull(PageMerge.mergeBodies("a\nb", "a1\nb", "a2\nb"))
        // Two inserts at the same place: theirs then mine.
        assertEquals("a\nT\nM\nb", PageMerge.mergeBodies("a\nb", "a\nM\nb", "a\nT\nb"))
        // A fenced code block is one block.
        assertEquals(listOf("x", "```\n1\n2\n```", "y"), PageMerge.blocksOf("x\n```\n1\n2\n```\ny"))
        assertNull(PageMerge.mergeTexts(PageText("t", "a"), PageText("t1", "a"), PageText("t2", "a")))
        assertEquals(PageText("t2", "a!"), PageMerge.mergeTexts(PageText("t", "a"), PageText("t", "a!"), PageText("t2", "a")))
    }

    // ---- search --------------------------------------------------------------------------

    private fun hit(source: String, id: String, type: String = "document") = SearchKnowledgeDataHitsItem(source = source, sourceEntityId = id, title = id, type = type)

    @Test
    fun searchDebouncesKeepsTheLatestQueryAndPagesWithCursors() = runTest {
        val asked = ArrayList<SearchKnowledgeRequest>()
        val search = KnowledgeSearch({ r ->
            asked += r
            when {
                r.cursors == null -> SearchKnowledgeData(cursors = mapOf("drive" to "c2"), duplicates = emptyList(), final = true, hits = listOf(hit("knowledge", "d1"), hit("drive", "x1")), sourceStatuses = emptyList())
                else -> SearchKnowledgeData(cursors = emptyMap(), duplicates = emptyList(), final = true, hits = listOf(hit("drive", "x1"), hit("drive", "x2")), sourceStatuses = emptyList())
            }
        }, backgroundScope)
        search.query("pol")
        search.query("policy")
        settle()
        assertEquals(listOf("policy"), asked.map { it.query })
        assertEquals(listOf("d1", "x1"), search.state.value.hits.map { it.sourceEntityId })
        assertTrue(search.state.value.canLoadMore)
        search.loadMore()
        settle()
        assertEquals(mapOf("drive" to "c2"), asked.last().cursors)
        assertEquals(listOf("drive"), asked.last().sources)
        assertEquals(listOf("d1", "x1", "x2"), search.state.value.hits.map { it.sourceEntityId })
        assertFalse(search.state.value.canLoadMore)
    }

    @Test
    fun aFailedSearchIsNotAnEmptyOneAndTroubleIsListed() = runTest {
        var fail = true
        val search = KnowledgeSearch({
            if (fail) throw ApiError.Offline(null, null)
            SearchKnowledgeData(
                cursors = emptyMap(), duplicates = emptyList(), final = true, hits = emptyList(),
                sourceStatuses = listOf(SearchKnowledgeDataSourceStatusesItem(source = "drive", state = SearchKnowledgeDataSourceStatusesItemState.UNAVAILABLE, retryable = true)),
            )
        }, backgroundScope)
        search.query("x")
        settle()
        assertTrue(search.state.value.failed)
        assertFalse(search.state.value.empty)
        fail = false
        search.retry()
        settle()
        assertTrue(search.state.value.empty)
        assertEquals("drive", search.state.value.trouble.single().source)
    }

    @Test
    fun hitsOpenTheirOwnScreen() {
        assertEquals(HitTarget.Page("d1"), HitTarget.of(hit("knowledge", "d1")))
        assertEquals(HitTarget.SourceLink("l1"), HitTarget.of(hit("knowledge", "l1", "source_link")))
        assertIs<HitTarget.Remote>(HitTarget.of(hit("drive", "x", "file")))
    }

    // ---- refusals, permissions, forms -------------------------------------------------------

    @Test
    fun refusalsMapToTheWebsCopy() {
        assertEquals(KnowledgeProblem.Refused("folder_cycle"), KnowledgeProblem.of(ApiError.Http(422, "VALIDATION", "x", null, details = mapOf("reason" to "folder_cycle"))))
        assertEquals(KnowledgeProblem.NoAccess, KnowledgeProblem.of(ApiError.Http(404, "NOT_FOUND", "x", null)))
        assertEquals(KnowledgeProblem.NoAccess, KnowledgeProblem.of(ApiError.Http(403, "FORBIDDEN", "x", null)))
        assertEquals(KnowledgeProblem.Offline, KnowledgeProblem.of(ApiError.Offline(null, null)))
        assertEquals(KnowledgeProblem.Failed, KnowledgeProblem.of(ApiError.Http(500, null, "x", null)))
    }

    @Test
    fun permissionsFollowTheScopes() {
        val p = KnowledgePermissions.of(listOf("knowledge:documents", "kernel:imports:run", "kernel:imports:read"))
        assertTrue(p.read && p.write && p.admin && p.importRun)
        assertFalse(p.importUndo)
        assertFalse(p.sourcesManage)
        assertTrue(p.orgSources)
        assertFalse(KnowledgePermissions.of(listOf("knowledge:documents:read")).orgSources)
    }

    @Test
    fun theSyncedSourceFormChecksTheFolderId() {
        assertEquals(SyncedSourceForm.FormProblem.FOLDER_ID, SyncedSourceForm(folderId = "short", displayName = "x").problem)
        assertEquals(SyncedSourceForm.FormProblem.FOLDER_ID, SyncedSourceForm(folderId = "0AB/..XYZ123", displayName = "x").problem)
        assertEquals(SyncedSourceForm.FormProblem.NAME, SyncedSourceForm(folderId = "0AB-xyz_12345", displayName = " ").problem)
        assertNull(SyncedSourceForm(folderId = "0AB-xyz_12345", displayName = "Manual").problem)
    }

    // ---- client: keys and set-style writes -----------------------------------------------------

    private val docRow = """{"id":"d9","title":"New","body":"","revision":1,"createdAt":"x","createdBy":"u1","documentScope":"personal","orgAccess":"none","orgId":"o1","reviewStatus":"unverified","team":[],"updatedAt":"x"}"""
    private val sourceRow = """{"id":"s1","appName":"google-drive","createdAt":"x","createdBy":"u1","displayName":"Manual","folderRef":"0AB-xyz_12345","lastSyncStatus":"idle","orgId":"o1","rootCollectionId":"c1","syncIntervalSeconds":3600,"updatedAt":"x"}"""

    @Test
    fun createsCarryTheirKeyAndDeletesTakeA404AsDone() = runTest {
        val server = FakeServer { s ->
            when {
                s.path == "/api/knowledge/documents" -> json("""{"data":$docRow}""", HttpStatusCode.Created)
                s.path == "/api/knowledge/collections" -> json("""{"data":{"id":"c1","name":"HR","createdAt":"x","maintainerUserIds":[],"orgId":"o1","updatedAt":"x"}}""", HttpStatusCode.Created)
                s.path == "/api/knowledge/synced-sources" -> json("""{"data":$sourceRow}""", HttpStatusCode.Created)
                s.path.endsWith("/run-now") -> json("""{"data":{"enqueued":true}}""")
                s.data.method == HttpMethod.Delete -> error(HttpStatusCode.NotFound, "NOT_FOUND")
                else -> error(HttpStatusCode.NotFound, "NOT_FOUND")
            }
        }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val client = KnowledgeClient(api)
        client.createPage("New", "k1")
        client.createFolder("HR", "k2", ownerUserId = null)
        client.addSyncedSource(SyncedSourceForm(folderId = "0AB-xyz_12345", displayName = "Manual", intervalMinutes = 0, sensitivity = sh.liaison.core.contract.CreateKnowledgeDocumentRequestSensitivity.CONFIDENTIAL), "k3")
        client.syncNow("s1", "k4")
        assertEquals("k1", server.seen("/api/knowledge/documents").single().header("Idempotency-Key"))
        assertEquals("personal", server.seen("/api/knowledge/documents").single().bodyString("documentScope"))
        assertEquals("k2", server.seen("/api/knowledge/collections").single().header("Idempotency-Key"))
        val source = server.seen("/api/knowledge/synced-sources").single()
        assertEquals("k3", source.header("Idempotency-Key"))
        assertEquals("60", source.bodyString("syncIntervalSeconds"))
        assertNull(source.json["defaultSensitivity"]?.takeIf { it !is kotlinx.serialization.json.JsonNull }, "a personal source carries no sensitivity")
        assertEquals("k4", server.seen("/api/knowledge/synced-sources/s1/run-now").single().header("Idempotency-Key"))
        client.removeSyncedSource("s1")
        client.deleteForGood("d1")
        client.deleteFolder("c1")
    }

    @Test
    fun theAutosaveSendsTheRevisionAndTheSession() = runTest {
        val server = FakeServer { s -> json("""{"data":${docRow.replace("\"revision\":1", "\"revision\":8")}}""") }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val saved = KnowledgeClient(api).saveApi.save("d9", PageText("New", "Body"), 7, "sess", fresh = true)
        assertEquals(8L, saved.revision)
        val seen = server.seen.single()
        assertEquals("1", seen.data.url.parameters["autosave"])
        assertEquals("sess", seen.data.url.parameters["session"])
        assertEquals("1", seen.data.url.parameters["fresh"])
        assertEquals("7", seen.bodyString("revision"))
    }

    // ---- Notion import -------------------------------------------------------------------

    private class Zip(override val name: String, val bytes: ByteArray, override val mimeType: String = "application/zip") : ImportFile {
        override val size: Long get() = bytes.size.toLong()

        override suspend fun read(offset: Long, length: Int): ByteArray = bytes.copyOfRange(offset.toInt(), minOf(bytes.size, offset.toInt() + length))
    }

    private class Storage(var fail: (String) -> Int = { 200 }) : FileTransport {
        val puts = ArrayList<Pair<String, Map<String, String>>>()

        override suspend fun put(url: String, bytes: ByteArray, contentType: String, headers: Map<String, String>, onProgress: (Double) -> Unit): Int {
            puts += url to headers
            return fail(url)
        }

        override suspend fun get(url: String, headers: Map<String, String>): TransferAnswer = TransferAnswer(200, ByteArray(0))
    }

    private val zipBytes = byteArrayOf(0x50, 0x4b, 0x03, 0x04) + ByteArray(26)

    @Test
    fun theZipIsCheckedBeforeAnyUpload() = runTest {
        val imp = NotionImport(FakeServer { error(HttpStatusCode.NotFound, null) }.api(this), Storage())
        assertEquals(NotionRefusal.PDF, imp.precheck(Zip("export.pdf", zipBytes)))
        assertEquals(NotionRefusal.HTML, imp.precheck(Zip("page.html", zipBytes)))
        assertEquals(NotionRefusal.NOT_ZIP, imp.precheck(Zip("notes.txt", zipBytes)))
        assertEquals(NotionRefusal.NOT_ZIP, imp.precheck(Zip("fake.zip", ByteArray(30))))
        assertNull(imp.precheck(Zip("Export.zip", zipBytes)))
    }

    @Test
    fun partsGoToStorageWithoutTheBearerAndAResumeSendsOnlyTheMissingOnes() = runTest {
        var status = "uploading"
        val server = FakeServer { s ->
            when (s.path) {
                "/api/imports/uploads" -> json("""{"data":{"id":"up1","expiresAt":"x","filename":"e.zip","mimeType":"application/zip","mode":"multipart","partCount":3,"partSize":10,"size":30,"status":"uploading","parts":[{"partNumber":1,"url":"https://storage.example.net/p1"}]}}""")
                "/api/imports/uploads/up1/sign" -> {
                    val wanted = s.json["partNumbers"]!!.jsonArray.map { it.jsonPrimitive.content }
                    json("""{"data":{"parts":[${wanted.joinToString(",") { """{"partNumber":$it,"url":"https://storage.example.net/p$it"}""" }}]}}""")
                }
                "/api/imports/uploads/up1" -> json("""{"data":{"id":"up1","expiresAt":"x","filename":"e.zip","mimeType":"application/zip","mode":"multipart","partCount":3,"partSize":10,"size":30,"status":"$status","received":[{"partNumber":1,"size":10},{"partNumber":2,"size":10}],"missing":[3]}}""")
                "/api/imports/uploads/up1/complete" -> json("""{"data":{"id":"up1","expiresAt":"x","fileId":"file1","filename":"e.zip","mimeType":"application/zip","mode":"multipart","partCount":3,"partSize":10,"size":30,"status":"complete"}}""")
                else -> error(HttpStatusCode.NotFound, null)
            }
        }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val storage = Storage()
        val imp = NotionImport(api, storage)
        assertEquals("file1", imp.upload(Zip("e.zip", zipBytes)))
        assertEquals(listOf("https://storage.example.net/p1", "https://storage.example.net/p2", "https://storage.example.net/p3"), storage.puts.map { it.first })
        assertTrue(storage.puts.all { it.second.isEmpty() }, "storage never gets the bearer")
        // Resume: the server holds parts 1 and 2, only part 3 goes again.
        storage.puts.clear()
        assertEquals("file1", imp.upload(Zip("e.zip", zipBytes), resumeId = "up1"))
        assertEquals(listOf("https://storage.example.net/p3"), storage.puts.map { it.first })
    }

    @Test
    fun aPreviewIsReadAsTheWebReadsIt() {
        val p = ContractJson.decodeFromString(
            sh.liaison.core.contract.PreviewImportData.serializer(),
            """{"previewId":"pv1","counts":{"knowledge.document":{"created":4,"skipped":1,"failed":1},"knowledge.collection":{"created":2,"skipped":0,"failed":0}},"errorRate":0.02,"errors":[{"at":"A/B.md"}],"next":"x","report":{},"transform":"t",
              "named":{"filesToCopy":3,"lossesNotListed":2,"attachmentsMissing":0,"missingFiles":[{"path":"img.png","reason":"no such file"}],"losses":[{"what":"embed (youtube)","where":"Page"},{"what":"12 rows past the first 200 are not in the table","where":"DB"}],"entries":{"markdown":5,"csv":0,"html":0,"other":0}}}""",
        )
        val v = NotionImport.previewOf(p)
        assertEquals(2L, v.folders)
        assertEquals(4L, v.pages)
        assertEquals(3L, v.files)
        assertEquals(1L, v.already)
        assertNull(v.refusal)
        assertFalse(v.tooManyRefused)
        assertEquals(listOf(LossGroup.EMBED, LossGroup.FILE_MISSING, LossGroup.ROWS_PAST, LossGroup.FAILED), v.losses.groups.map { it.first })
        assertEquals(12L, v.losses.groups.first { it.first == LossGroup.ROWS_PAST }.second.single().count)
        assertEquals(4, v.losses.listed)
        assertEquals(2L, v.losses.notListed)
        val empty = NotionImport.previewOf(p.copy(counts = emptyMap(), named = mapOf("entries" to kotlinx.serialization.json.buildJsonObject { put("html", JsonPrimitive(3)); put("markdown", JsonPrimitive(0)) })))
        assertEquals(NotionRefusal.HTML_EXPORT, empty.refusal)
    }

    @Test
    fun uploadRefusalsAreWorded() {
        assertEquals(NotionRefusal.ENCRYPTED, NotionImport.refusalOf(ApiError.Http(422, "X", "x", null, details = mapOf("reason" to "zip_encrypted"))))
        assertEquals(NotionRefusal.FORBIDDEN, NotionImport.refusalOf(ApiError.Http(403, "FORBIDDEN", "x", null)))
        assertEquals(NotionRefusal.OTHER, NotionImport.refusalOf(IllegalStateException()))
    }

    // ---- links ---------------------------------------------------------------------------

    private val ctx = RouterContext(ServerOrigin.parse("https://acme.liaison.sh")!!)

    private fun opened(link: String): RouteResult.Open = assertIs<RouteResult.Open>(Router.route(link, ctx), link)

    @Test
    fun knowledgeLinksOpenAboveTheirList() {
        assertEquals(listOf(Destination.Work, Destination.KnowledgeHome), opened("https://acme.liaison.sh/knowledge").backStack)
        val doc = opened("https://acme.liaison.sh/knowledge/documents/d1")
        assertEquals(listOf(Destination.Work, Destination.KnowledgeHome, Destination.KnowledgeDocument("d1")), doc.backStack)
        assertEquals(Destination.KnowledgeFolder("c1"), opened("https://acme.liaison.sh/knowledge/folders/c1").destination)
        assertEquals(Destination.KnowledgeSource("l1"), opened("https://acme.liaison.sh/knowledge/sources/l1").destination)
        assertEquals(Destination.KnowledgeImport, opened("https://acme.liaison.sh/knowledge/import").destination)
        val add = opened("https://acme.liaison.sh/knowledge/settings/synced-sources/add")
        assertEquals(listOf(Destination.Settings, Destination.AppSettings("knowledge", "synced-sources"), Destination.KnowledgeSyncedSourceAdd), add.backStack)
        assertEquals(Destination.KnowledgeDocument("d7"), opened("liaison://attention/knowledge/document/d7").destination)
        // A push opens cold too.
        val push = Router.routePush(mapOf("deepLink" to "liaison://attention/knowledge/document/d8"), RouterContext(null))
        assertEquals(Destination.KnowledgeDocument("d8"), assertIs<RouteResult.Open>(push).destination)
    }

    @Test
    fun malformedKnowledgeLinksAreRefused() {
        for (link in listOf("https://acme.liaison.sh/knowledge/documents", "https://acme.liaison.sh/knowledge/documents/a/b", "https://acme.liaison.sh/knowledge/documents/..", "https://acme.liaison.sh/knowledge/other/x")) {
            assertEquals(RouteResult.Ignored, Router.route(link, ctx), link)
        }
    }

    @Test
    fun realtimeFramesNameWhatChanged() {
        assertTrue(KnowledgeChange.Document("d1", "updated").concernsDocument("d1"))
        assertFalse(KnowledgeChange.Document("d2", "updated").concernsDocument("d1"))
        assertTrue(KnowledgeChange.Folder("c1").concernsFolder("c1"))
        assertFalse(KnowledgeChange.SyncedSource.concernsHome)
        assertTrue(KnowledgeChange.Resync.concernsDocument("d1"))
    }

    /** Background work (the saver's and the search's timers) does not count as busy for advanceUntilIdle. */
    private fun TestScope.settle() {
        advanceTimeBy(60_000)
        runCurrent()
    }
}
