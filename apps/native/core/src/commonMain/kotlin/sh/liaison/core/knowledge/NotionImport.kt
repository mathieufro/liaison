// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.knowledge

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.CreateImportUploadDataMode
import sh.liaison.core.contract.CreateImportUploadDataStatus
import sh.liaison.core.contract.CreateImportUploadRequest
import sh.liaison.core.contract.ListImportsDataItem
import sh.liaison.core.contract.ListImportsDataItemCountsValue
import sh.liaison.core.contract.PreviewImportData
import sh.liaison.core.contract.PreviewImportRequest
import sh.liaison.core.contract.SignImportUploadPartsRequest
import sh.liaison.core.contract.UndoImportData
import sh.liaison.core.files.FileTransport
import sh.liaison.core.files.FilesClient

/** Why a Notion export is refused (web `notion-import.ts` `Refusal`): each has its own copy. */
enum class NotionRefusal(val key: String) {
    PDF("pdf"), HTML("html"), NOT_ZIP("notZip"), HTML_EXPORT("htmlExport"), NO_PAGES("noPages"),
    ENCRYPTED("encrypted"), ZIP_BOMB("zipBomb"), TOO_MANY_ENTRIES("tooManyEntries"), UNSAFE_ENTRY("unsafeEntry"),
    UNSUPPORTED_METHOD("unsupportedMethod"), TOO_LARGE("tooLarge"), NESTED_TOO_DEEP("nestedTooDeep"),
    FORBIDDEN("forbidden"), OTHER("other"),
}

/** Who can see the imported pages (the preview's `access` parameter). */
enum class ImportAccess(val wire: String) { PRIVATE("private"), VIEW("view"), EDIT("edit") }

/** The web's loss groups, in its order. */
enum class LossGroup(val key: String) {
    ALREADY_IMPORTED("alreadyImported"), IN_TRASH("inTrash"), IMPORTED_DELETED("importedDeleted"), IMPORTED_HIDDEN("importedHidden"),
    WEB_IMAGE("webImage"), EMBED("embed"), DEAD_LINK("deadLink"), FILE_MISSING("fileMissing"), FILE_NOT_CARRIED("fileNotCarried"),
    PAGE_TOO_LARGE("pageTooLarge"), STORAGE_FULL("storageFull"), ROWS_PAST("rowsPast"), DATABASE_ROWS("databaseRows"),
    RELATION_COLUMN("relationColumn"), UNKNOWN_BLOCK("unknownBlock"), FAILED("failed"), OTHER("other"),
}

/** One item that did not come across: [where] it was, a [detail] or the rows-past [count] / [max]. */
data class LossItem(val group: LossGroup, val where: String, val detail: String? = null, val count: Long? = null, val max: Long? = null)

data class LossSummary(val groups: List<Pair<LossGroup, List<LossItem>>>, val listed: Int, val notListed: Long) {
    val total: Long get() = listed + notListed
}

/** A Notion preview as the screen shows it: counts, what will not come across, files to copy. */
data class NotionPreview(
    val previewId: String,
    /** Folders, pages and files the import would create (kinds `knowledge.collection`, `knowledge.document`, files). */
    val folders: Long,
    val pages: Long,
    val files: Long,
    /** Already here (skipped). */
    val already: Long,
    val losses: LossSummary,
    /** The import would create nothing new (everything is already here). */
    val nothingNew: Boolean,
    /** Refused at preview: nothing in the zip is a Notion page. */
    val refusal: NotionRefusal?,
    /** Share of pages that could not be read, 0..1 (over 5% the import is refused, as on the web). */
    val errorRate: Double,
) {
    val pagesToCreate: Long get() = pages + folders
    val tooManyRefused: Boolean get() = errorRate > MAX_ERROR_RATE

    companion object {
        const val MAX_ERROR_RATE: Double = 0.05
    }
}

/** An import run's state as the progress and report screens show it. */
data class ImportRunView(
    val id: String,
    val status: String,
    /** Folders and pages handled so far (created + skipped + failed). */
    val done: Long,
    val created: Map<String, Long>,
    val losses: LossSummary,
) {
    val active: Boolean get() = status in ACTIVE
    val finished: Boolean get() = status in FINAL

    companion object {
        val ACTIVE = setOf("queued", "running", "undoing")
        val FINAL = setOf("done", "failed", "cancelled", "undone")

        fun of(run: ListImportsDataItem): ImportRunView = ImportRunView(
            id = run.id,
            status = run.status,
            done = run.counts.values.sumOf { it.created + it.skipped + it.failed },
            created = run.counts.mapValues { it.value.created },
            losses = NotionImport.summarize(run.report, run.errors, run.counts),
        )
    }
}

/** A file being uploaded: its name, size, type, and a way to read a part (the platform reads the picked file). */
interface ImportFile {
    val name: String
    val size: Long
    val mimeType: String

    /** Bytes [offset] until [offset] + [length] (fewer at the end). */
    @Throws(CancellationException::class, Exception::class)
    suspend fun read(offset: Long, length: Int): ByteArray

    /** The first bytes, for the zip check before anything is sent. */
    @Throws(CancellationException::class, Exception::class)
    suspend fun head(): ByteArray = read(0, 4)
}

/** The upload stopped: [uploadId] can be continued (only its missing parts are sent again). */
class ImportUploadInterrupted(val uploadId: String, cause: Throwable) : Exception("The upload was interrupted", cause)

/**
 * The Notion import (web `notion-import.ts` + `imports/upload-client.ts`): a zip checked on
 * the device, uploaded in presigned parts straight to storage (the bearer never goes there;
 * the API relay, on the server's own origin, is the only other destination), resumable from
 * the parts the server holds; a preview that creates nothing; a keyed start (a retry never
 * starts twice); progress read from the run; Undo.
 */
class NotionImport(private val api: LiaisonApi, private val transport: FileTransport) {
    /** Checks the picked file before any upload: a PDF, a web page or a non-zip is refused here. */
    suspend fun precheck(file: ImportFile): NotionRefusal? {
        val name = file.name.lowercase()
        if (name.endsWith(".pdf")) return NotionRefusal.PDF
        if (name.endsWith(".html") || name.endsWith(".htm")) return NotionRefusal.HTML
        if (!name.endsWith(".zip")) return NotionRefusal.NOT_ZIP
        val head = file.head()
        return if (head.size >= 4 && ZIP_MAGIC.indices.all { head[it] == ZIP_MAGIC[it] }) null else NotionRefusal.NOT_ZIP
    }

    /**
     * Uploads [file] and returns its file id. [resumeId]: an upload of the same file that
     * stopped (only its missing parts go again). [onProgress] 0..1; [onUpload] names the
     * upload as soon as it exists, so the screen can keep it to resume.
     */
    suspend fun upload(
        file: ImportFile,
        resumeId: String? = null,
        onUpload: (String) -> Unit = {},
        onProgress: (Double) -> Unit = {},
        attempts: Int = 4,
    ): String {
        var resumed: sh.liaison.core.contract.GetImportUploadData? = null
        if (resumeId != null) {
            resumed = runCatching { api.getImportUpload(resumeId) }.getOrNull()?.takeIf {
                it.status == CreateImportUploadDataStatus.UPLOADING && it.mode == CreateImportUploadDataMode.MULTIPART && it.size == file.size
            }
        }
        val id: String
        val partSize: Long
        val partCount: Int
        val urls = HashMap<Long, String>()
        val held = HashSet<Long>()
        var todo: List<Long>
        if (resumed != null) {
            id = resumed.id
            partSize = resumed.partSize
            partCount = resumed.partCount.toInt()
            resumed.received.forEach { held.add(it.partNumber) }
            todo = resumed.missing
        } else {
            val created = api.createImportUpload(CreateImportUploadRequest(filename = file.name, mimeType = file.mimeType.ifEmpty { "application/zip" }, size = file.size))
            onUpload(created.id)
            if (created.mode == CreateImportUploadDataMode.RELAY) {
                val url = created.uploadUrl ?: throw ApiError.Decode("The upload has no destination.", null, null)
                relay(url, file)
                onProgress(1.0)
                return complete(created.id)
            }
            id = created.id
            partSize = created.partSize
            partCount = created.partCount.toInt()
            created.parts.orEmpty().forEach { urls[it.partNumber] = it.url }
            todo = (1L..partCount.toLong()).toList()
        }
        onUpload(id)
        fun report() = onProgress(if (partCount == 0) 1.0 else held.size.toDouble() / partCount)
        report()
        var failures = 0
        while (true) {
            try {
                for ((i, n) in todo.withIndex()) {
                    if (n in held) continue
                    val url = urls[n] ?: run {
                        val signed = api.signImportUploadParts(id, SignImportUploadPartsRequest(todo.drop(i).take(SIGN_BATCH)))
                        signed.parts.forEach { urls[it.partNumber] = it.url }
                        urls[n] ?: throw ApiError.Decode("No upload address for part $n.", null, null)
                    }
                    val start = (n - 1) * partSize
                    val bytes = file.read(start, minOf(partSize, file.size - start).toInt())
                    // A presigned storage URL: the bytes only, never the bearer.
                    val status = transport.put(url, bytes, "application/octet-stream", emptyMap()) {}
                    if (status !in 200..299) throw PartFailed(status)
                    held.add(n)
                    failures = 0
                    report()
                }
                return complete(id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!recoverable(e)) throw e
                failures++
                if (failures > attempts) throw ImportUploadInterrupted(id, e)
                delay(BACKOFF_MS * failures)
                val state = runCatching { api.getImportUpload(id) }.getOrNull() ?: continue
                if (state.status == CreateImportUploadDataStatus.COMPLETE && state.fileId != null) return state.fileId!!
                if (state.status != CreateImportUploadDataStatus.UPLOADING) throw e
                held.clear()
                state.received.forEach { held.add(it.partNumber) }
                todo = state.missing
                todo.forEach { urls.remove(it) }
                report()
            }
        }
    }

    private suspend fun relay(url: String, file: ImportFile) {
        val absolute = if (url.startsWith("/")) api.server.origin + url else url
        // The relay is the server itself: the bearer goes only to that exact origin.
        if (!FilesClient.sameOrigin(absolute, api.server.origin)) throw ApiError.Decode("The upload address is not this server.", null, null)
        val bytes = file.read(0, file.size.toInt())
        var status = transport.put(absolute, bytes, file.mimeType.ifEmpty { "application/zip" }, api.authorizedHeaders()) {}
        if (status == 401) {
            api.refreshAccessToken()
            status = transport.put(absolute, bytes, file.mimeType.ifEmpty { "application/zip" }, api.authorizedHeaders()) {}
        }
        if (status !in 200..299) throw PartFailed(status)
    }

    private suspend fun complete(id: String): String =
        api.completeImportUpload(id).fileId ?: throw ApiError.Decode("The upload did not complete.", null, null)

    /** Stops an upload the person gave up on. */
    suspend fun abort(uploadId: String) {
        runCatching { api.abortImportUpload(uploadId) }.exceptionOrNull()?.let { if (it is CancellationException) throw it }
    }

    suspend fun preview(fileId: String, access: ImportAccess): NotionPreview =
        previewOf(api.previewImport(PreviewImportRequest(builtin = "notion-export", fileIds = listOf(fileId), params = mapOf("access" to JsonPrimitive(access.wire)))))

    /** Starts the previewed import (keyed: a resend after a lost answer starts one run). */
    suspend fun start(previewId: String, key: String): String = api.startImportPreview(previewId, idempotencyKey = key).runId

    suspend fun run(id: String): ImportRunView = ImportRunView.of(api.getImport(id))

    /** The person's newest Notion run, to come back to its progress or report (web `pickResumableRun`). */
    suspend fun resumable(userId: String, dismissed: String?): ImportRunView? =
        api.listImports()
            .filter { !it.dryRun && NOTION_LABEL.matches(it.sourceLabel) && it.startedBy == userId }
            .maxByOrNull { it.createdAt }
            ?.takeIf { it.id != dismissed && it.status != "undone" }
            ?.let(ImportRunView::of)

    suspend fun undo(id: String): UndoImportData = api.undoImport(id)

    private class PartFailed(val status: Int) : Exception("Part upload failed (HTTP $status)")

    companion object {
        private val ZIP_MAGIC = byteArrayOf(0x50, 0x4b, 0x03, 0x04)
        private val NOTION_LABEL = Regex("^builtin:notion(:u:.+)?$")
        private const val SIGN_BATCH = 20
        private const val BACKOFF_MS = 1_000L

        private val REASONS = mapOf(
            "zip_encrypted" to NotionRefusal.ENCRYPTED,
            "zip_ratio_exceeded" to NotionRefusal.ZIP_BOMB,
            "zip_decompressed_too_large" to NotionRefusal.ZIP_BOMB,
            "zip_too_many_entries" to NotionRefusal.TOO_MANY_ENTRIES,
            "zip_unsafe_entry" to NotionRefusal.UNSAFE_ENTRY,
            "zip_unsupported_method" to NotionRefusal.UNSUPPORTED_METHOD,
            "invalid_zip" to NotionRefusal.NOT_ZIP,
            "upload_too_large" to NotionRefusal.TOO_LARGE,
            "zip_nested_too_deep" to NotionRefusal.NESTED_TOO_DEEP,
        )

        /** A failed upload or preview, worded (web `refusalOfError`). */
        fun refusalOf(e: Throwable): NotionRefusal {
            val err = (e as? ImportUploadInterrupted)?.cause ?: e
            if (err is ApiError.Http) {
                err.details["reason"]?.let { r -> REASONS[r]?.let { return it } }
                if (err.status == 403) return NotionRefusal.FORBIDDEN
                if (err.status == 413) return NotionRefusal.TOO_LARGE
            }
            return NotionRefusal.OTHER
        }

        /** Whether a failed part or read may go better on a retry (no answer, a 5xx, a 429, a part refused by storage). */
        fun recoverable(e: Throwable): Boolean = when (e) {
            is ApiError.Offline, is ApiError.RateLimited -> true
            is ApiError.Http -> e.status >= 500
            is PartFailed -> e.status == 0 || e.status >= 500 || e.status == 403 || e.status == 408
            is ApiError -> false
            else -> true
        }

        fun previewOf(p: PreviewImportData): NotionPreview {
            val named = p.named.orEmpty()
            val entries = named["entries"] as? JsonObject
            fun entry(k: String) = (entries?.get(k) as? JsonPrimitive)?.longOrNull ?: 0
            var any = 0L
            for (c in p.counts.values) any += c.created + c.skipped + c.failed
            val doc = p.counts["knowledge.document"]
            val col = p.counts["knowledge.collection"]
            val folders = col?.created ?: 0
            val pages = doc?.created ?: 0
            val already = (doc?.skipped ?: 0) + (col?.skipped ?: 0)
            val refusal = if (any > 0) null else if (entry("html") > 0 && entry("markdown") == 0L) NotionRefusal.HTML_EXPORT else NotionRefusal.NO_PAGES
            val files = (named["filesToCopy"] as? JsonPrimitive)?.longOrNull ?: 0
            return NotionPreview(
                previewId = p.previewId,
                folders = folders,
                pages = pages,
                files = files,
                already = already,
                losses = summarize(named, p.errors, p.counts.filterKeys { it == "knowledge.document" || it == "knowledge.collection" }),
                nothingNew = refusal == null && folders + pages == 0L,
                refusal = refusal,
                errorRate = p.errorRate,
            )
        }

        /** Every item that did not come across, grouped in the web's order (web `summarizeLosses`). */
        fun summarize(report: Map<String, JsonElement>, errors: List<Map<String, JsonElement>>, counts: Map<String, ListImportsDataItemCountsValue>): LossSummary {
            fun text(o: JsonObject, k: String) = (o[k] as? JsonPrimitive)?.contentOrNull.orEmpty()
            fun num(k: String) = (report[k] as? JsonPrimitive)?.doubleOrNull?.toLong() ?: 0L
            val losses = (report["losses"] as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }.map { classify(text(it, "what"), text(it, "where")) }
            val missing = (report["missingFiles"] as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }.map { missingFile(text(it, "path"), text(it, "reason")) }
            val failedItems = errors.map { LossItem(LossGroup.FAILED, (it["at"] as? JsonPrimitive)?.contentOrNull.orEmpty()) }
            val items = losses + missing + failedItems
            val byGroup = items.groupBy { it.group }
            val groups = LossGroup.entries.filter { it in byGroup }.map { it to byGroup.getValue(it) }
            val failed = counts.values.sumOf { it.failed }
            val notListed = maxOf(0, num("lossesNotListed")) +
                maxOf(0, num("attachmentsMissing") - missing.size) +
                maxOf(0, failed - errors.size)
            return LossSummary(groups, items.size, notListed)
        }

        private fun inParens(s: String): String? = Regex("\\((.*)\\)$").find(s)?.groupValues?.get(1)

        fun classify(what: String, where: String): LossItem {
            fun item(g: LossGroup, detail: String? = null) = LossItem(g, where, detail)
            when (what) {
                "already imported" -> return item(LossGroup.ALREADY_IMPORTED)
                "in Trash" -> return item(LossGroup.IN_TRASH)
                "already imported, deleted since" -> return item(LossGroup.IMPORTED_DELETED)
                "already imported, you cannot open it" -> return item(LossGroup.IMPORTED_HIDDEN)
                "the database's rows are not in the export" -> return item(LossGroup.DATABASE_ROWS)
            }
            if (what.startsWith("web image")) return item(LossGroup.WEB_IMAGE, inParens(what))
            if (what == "embed" || what.startsWith("embed (")) return item(LossGroup.EMBED, inParens(what))
            Regex("^unknown block <(.+)>$").find(what)?.let { return item(LossGroup.UNKNOWN_BLOCK, it.groupValues[1]) }
            if (what.startsWith("link to a page not in the export")) return item(LossGroup.DEAD_LINK, inParens(what))
            if (what.startsWith("file missing from the export")) return item(LossGroup.FILE_MISSING, inParens(what))
            Regex("^file not carried \\((.*?)\\):").find(what)?.let { return item(LossGroup.FILE_NOT_CARRIED, it.groupValues[1]) }
            if (what.startsWith("relation column kept as text")) return item(LossGroup.RELATION_COLUMN, inParens(what))
            Regex("^(\\d+) rows past the first (\\d+) are not in the table$").find(what)?.let {
                return LossItem(LossGroup.ROWS_PAST, where, count = it.groupValues[1].toLong(), max = it.groupValues[2].toLong())
            }
            return item(LossGroup.OTHER, what)
        }

        fun missingFile(path: String, reason: String): LossItem = when {
            reason.contains("over 1 MB") -> LossItem(LossGroup.PAGE_TOO_LARGE, path)
            reason.contains("storage quota") -> LossItem(LossGroup.STORAGE_FULL, path)
            reason.contains("no such file") -> LossItem(LossGroup.FILE_MISSING, path)
            else -> LossItem(LossGroup.OTHER, path, reason)
        }
    }
}
