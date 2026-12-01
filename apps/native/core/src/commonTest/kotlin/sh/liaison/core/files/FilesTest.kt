// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.files

import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.error
import sh.liaison.core.api.json
import sh.liaison.core.api.noContent

/** Upload, list, download, refusals and the staged files of a draft (charter ui:attachments). */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class FilesTest {
    private class Put(val url: String, val headers: Map<String, String>)

    private class FakeTransport(var putStatus: (String) -> Int = { 200 }) : FileTransport {
        val puts = ArrayList<Put>()
        val gets = ArrayList<Put>()

        override suspend fun put(url: String, bytes: ByteArray, contentType: String, headers: Map<String, String>, onProgress: (Double) -> Unit): Int {
            puts += Put(url, headers)
            onProgress(1.0)
            return putStatus(url)
        }

        override suspend fun get(url: String, headers: Map<String, String>): TransferAnswer {
            gets += Put(url, headers)
            return TransferAnswer(200, byteArrayOf(1, 2, 3))
        }
    }

    private fun confirmed(id: String) =
        """{"data":{"app":"knowledge","createdAt":"2026-12-01T00:00:00Z","disposition":"inline","entityId":"d1","entityType":"document","filename":"a.png","id":"$id","mimeType":"image/png","ordinal":0,"sizeBytes":3,"storageKey":"k"}}"""

    private fun server(mode: String, uploadUrl: String = "https://storage.example.net/put?sig=1") = FakeServer { s ->
        when (s.path) {
            "/api/files/upload-url" -> json("""{"data":{"fileToken":"tok","storageKey":"k","uploadMode":"$mode","uploadUrl":"$uploadUrl"}}""")
            "/api/files/confirm" -> json(confirmed("f1"))
            "/api/files/upload-sessions" -> json("""{"data":{"id":"s1","targetApp":"kernel","targetEntityType":"message"}}""")
            "/api/files/f1/download-url" -> json("""{"data":{"app":"knowledge","createdAt":"x","delivery":"direct","disposition":"inline","downloadUrl":"https://storage.example.net/get?sig=2","entityId":"d1","entityType":"document","filename":"a.png","id":"f1","mimeType":"image/png","ordinal":0,"sizeBytes":3,"storageKey":"k","thumbnailUrl":"/api/files/f1/inline?variant=thumb"}}""")
            else -> if (s.data.method == HttpMethod.Delete) noContent() else error(HttpStatusCode.NotFound, null)
        }
    }

    @Test
    fun aDirectUploadSendsNoBearerToStorage() = runTest {
        val server = server("direct")
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val transport = FakeTransport()
        val row = FilesClient(api, transport).upload(PickedFile("a.png", "image/png", byteArrayOf(1, 2, 3)), FileTarget("knowledge", "document", "d1"), null, 0, inline = true) {}
        assertEquals("f1", row.id)
        assertEquals("https://storage.example.net/put?sig=1", transport.puts.single().url)
        assertTrue(transport.puts.single().headers.isEmpty())
        val req = server.seen("/api/files/upload-url").single().json
        assertEquals("knowledge", req["app"]!!.jsonPrimitive.content)
        assertEquals("d1", req["entityId"]!!.jsonPrimitive.content)
        assertEquals("inline", server.seen("/api/files/confirm").single().json["disposition"]!!.jsonPrimitive.content)
    }

    @Test
    fun theRelayGetsTheBearerAndOnlyTheServerOrigin() = runTest {
        val server = server("direct")
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        // Storage refuses: the relay on the server's own origin takes the bytes.
        val transport = FakeTransport { url -> if (url.startsWith("https://storage")) 403 else 200 }
        FilesClient(api, transport).upload(PickedFile("a.png", "image/png", byteArrayOf(1)), null, "s1", 0, inline = false) {}
        assertEquals(2, transport.puts.size)
        assertTrue(transport.puts[0].headers.isEmpty())
        assertEquals("https://liaison.example.com/api/file-relay/tok", transport.puts[1].url)
        assertEquals("Bearer A0", transport.puts[1].headers["Authorization"])
        val req = server.seen("/api/files/upload-url").single().json
        assertEquals("file_upload_session", req["entityType"]!!.jsonPrimitive.content)
        assertEquals("s1", req["entityId"]!!.jsonPrimitive.content)
    }

    @Test
    fun downloadsAskAFreshUrlAndBearerOnlyForTheServer() = runTest {
        val server = server("direct")
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val transport = FakeTransport()
        val files = FilesClient(api, transport)
        files.download("f1")
        files.download("f1")
        files.download("f1", thumbnail = true)
        assertEquals(3, server.seen("/api/files/f1/download-url").size)
        assertTrue(transport.gets[0].headers.isEmpty())
        assertEquals("https://liaison.example.com/api/files/f1/inline?variant=thumb", transport.gets[2].url)
        assertEquals("Bearer A0", transport.gets[2].headers["Authorization"])
    }

    @Test
    fun theListIsFollowedToTheEnd() = runTest {
        val server = FakeServer { s ->
            val offset = s.data.url.parameters["offset"]!!.toInt()
            val n = if (offset == 0) 2 else 1
            val items = (0 until n).joinToString(",") { i ->
                """{"app":"knowledge","createdAt":"x","disposition":"attachment","entityId":"d1","entityType":"document","filename":"f${offset + i}.pdf","id":"f${offset + i}","mimeType":"application/pdf","ordinal":${offset + i},"sizeBytes":10,"storageKey":"k"}"""
            }
            json("""{"data":[$items],"meta":{"limit":2,"offset":$offset,"total":3}}""")
        }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val all = FilesClient(api, FakeTransport()).list(FileTarget("knowledge", "document", "d1"), pageSize = 2)
        assertEquals(listOf("f0", "f1", "f2"), all.map { it.id })
        assertEquals(2, server.seen.size)
    }

    @Test
    fun refusalsAsTheWebWordsThem() {
        assertEquals(UploadRefusal.TooLarge("25"), UploadRefusal.of(ApiError.Http(413, "FILE_TOO_LARGE", "File exceeds 25 MB", null)))
        assertEquals(UploadRefusal.StorageFull("STORAGE_QUOTA_EXCEEDED"), UploadRefusal.of(ApiError.Http(402, "STORAGE_QUOTA_EXCEEDED", "full", null)))
        assertEquals(UploadRefusal.StorageDown, UploadRefusal.of(ApiError.Http(503, null, "", null)))
        assertEquals(UploadRefusal.NotAllowed, UploadRefusal.of(ApiError.Http(403, null, "", null)))
        assertEquals(UploadRefusal.Offline, UploadRefusal.of(ApiError.Offline(null, null)))
        assertEquals(UploadRefusal.Failed(null), UploadRefusal.of(IllegalStateException()))
    }

    @Test
    fun sameOriginIsSchemeHostAndPort() {
        val o = "https://liaison.example.com"
        assertTrue(FilesClient.sameOrigin("https://liaison.example.com/api/x", o))
        assertTrue(FilesClient.sameOrigin("https://LIAISON.example.com:443/api/x", o))
        assertFalse(FilesClient.sameOrigin("http://liaison.example.com/api/x", o))
        assertFalse(FilesClient.sameOrigin("https://liaison.example.com:8443/x", o))
        assertFalse(FilesClient.sameOrigin("https://liaison.example.com.evil.example/x", o))
        assertFalse(FilesClient.sameOrigin("https://liaison.example.com@evil.example/x", o))
    }

    @Test
    fun kinds() {
        assertEquals(FileKind.IMAGE, FileKind.of("a.bin", "image/heic"))
        assertEquals(FileKind.PDF, FileKind.of("report.PDF", "application/octet-stream"))
        assertEquals(FileKind.SPREADSHEET, FileKind.of("a.csv", ""))
        assertEquals(FileKind.OTHER, FileKind.of("noext", "application/octet-stream"))
    }

    // ---- staged files ----------------------------------------------------------------

    private class FakeUploader : StagedUploader {
        val gates = HashMap<String, CompletableDeferred<String>>()
        val discarded = ArrayList<String>()
        var discardWorks = true
        var restarts = 0
        var uploads = 0

        override suspend fun upload(file: PickedFile, ordinal: Long, onProgress: (Double) -> Unit): String {
            uploads++
            onProgress(0.5)
            return gates.getOrPut(file.name) { CompletableDeferred() }.await()
        }

        override suspend fun discard(fileId: String): Boolean {
            discarded += fileId
            return discardWorks
        }

        override fun restart() {
            restarts++
            gates.clear()
        }
    }

    private fun file(name: String) = PickedFile(name, "application/pdf", byteArrayOf(1))

    @Test
    fun aSendWaitsForTheUploadsAndNeverCarriesARemovedFile() = runTest {
        val up = FakeUploader()
        val staged = StagedUploads(this, up)
        val a = staged.add(file("a"))
        val b = staged.add(file("b"))
        advanceUntilIdle()
        assertEquals(0.5, staged.state.value.files[0].progress)
        var sent: List<String>? = null
        staged.send(onFailed = {}) { sent = it }
        assertTrue(staged.state.value.sendQueued)
        staged.remove(b)
        up.gates["a"]!!.complete("fa")
        advanceUntilIdle()
        assertNull(sent)
        // The removed file lands: it is deleted, never sent.
        up.gates["b"]!!.complete("fb")
        advanceUntilIdle()
        assertEquals(listOf("fa"), sent)
        assertEquals(listOf("fb"), up.discarded)
        assertFalse(staged.state.value.sendQueued)
        assertEquals(listOf(a), staged.state.value.files.map { it.localId })
    }

    @Test
    fun aFailedFileStopsTheSendAndRetries() = runTest {
        val up = FakeUploader()
        val staged = StagedUploads(this, up)
        val a = staged.add(file("a"))
        advanceUntilIdle()
        var failed = false
        var sent: List<String>? = null
        staged.send(onFailed = { failed = true }) { sent = it }
        up.gates["a"]!!.completeExceptionally(ApiError.Http(503, null, "", null))
        advanceUntilIdle()
        assertTrue(failed)
        assertNull(sent)
        val f = staged.state.value.files.single()
        assertEquals(StagedState.FAILED, f.state)
        assertEquals(UploadRefusal.StorageDown, f.refusal)
        assertTrue(f.canRetry)
        up.gates.remove("a")
        staged.retry(a)
        advanceUntilIdle()
        up.gates["a"]!!.complete("fa")
        advanceUntilIdle()
        assertEquals(listOf("fa"), staged.state.value.fileIds)
    }

    @Test
    fun aRemovalThatFailsRestagesTheKeptFiles() = runTest {
        val up = FakeUploader()
        val staged = StagedUploads(this, up)
        staged.add(file("a"))
        val b = staged.add(file("b"))
        advanceUntilIdle()
        up.gates["a"]!!.complete("fa")
        up.gates["b"]!!.complete("fb")
        advanceUntilIdle()
        up.discardWorks = false
        staged.remove(b)
        advanceUntilIdle()
        assertEquals(1, up.restarts)
        assertEquals(StagedState.UPLOADING, staged.state.value.files.single().state)
        assertNull(staged.state.value.fileIds)
        up.gates["a"]!!.complete("fa2")
        advanceUntilIdle()
        assertEquals(listOf("fa2"), staged.state.value.fileIds)
    }

    @Test
    fun aTooLargeFileIsRefusedWithoutUploading() = runTest {
        val up = FakeUploader()
        val staged = StagedUploads(this, up, maxBytes = 0)
        staged.add(file("big"))
        staged.addTooLarge("huge.mov", "video/quicktime", 10_000_000_000)
        advanceUntilIdle()
        assertEquals(0, up.uploads)
        assertTrue(staged.state.value.files.all { it.refusal is UploadRefusal.TooLarge && !it.canRetry })
        assertIs<UploadRefusal.TooLarge>(staged.state.value.files.first().refusal)
        staged.clear()
        assertTrue(staged.state.value.files.isEmpty())
    }

    @Test
    fun aDraftWithASessionUploadsOntoItOnce() = runTest {
        val server = server("relay", uploadUrl = "https://liaison.example.com/api/file-relay/tok")
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val uploader = FilesStagedUploader(FilesClient(api, FakeTransport()), FileTarget("kernel", "message", null))
        uploader.upload(file("a"), 0) {}
        uploader.upload(file("b"), 1) {}
        assertEquals(1, server.seen("/api/files/upload-sessions").size)
        assertEquals("s1", uploader.sessionId)
        assertTrue(uploader.discard("f1"))
        assertEquals(HttpMethod.Delete, server.seen("/api/files/f1").single().data.method)
        uploader.restart()
        assertNull(uploader.sessionId)
    }
}
