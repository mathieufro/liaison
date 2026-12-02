// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.admin

import kotlin.time.Instant
import sh.liaison.core.contract.GetOrgUsageDataStorageEstimate
import sh.liaison.core.contract.ListImportsDataItem
import sh.liaison.core.contract.ListOrgExportsDataItem

/** An org export's state as shown (web OrgExportSection.shownStatus): a ready one past its expiry is Expired. */
enum class ExportState(val key: String) {
    QUEUED("kernel.orgExport.statusQueued"),
    RUNNING("kernel.orgExport.statusRunning"),
    READY("kernel.orgExport.statusCompleted"),
    FAILED("kernel.orgExport.statusFailed"),
    EXPIRED("kernel.orgExport.statusExpired"),
}

/** One export row: its state, size, expiry, why it failed, and whether Download is offered. */
data class ExportRow(
    val id: String,
    val createdAt: String,
    val requester: String?,
    /** Started by whoever runs the server (the CLI): "Server operator". */
    val byOperator: Boolean,
    val state: ExportState,
    val bytes: Long?,
    val expiresAt: String?,
    /** For a failed export: the catalog key of its reason. */
    val failureKey: String?,
) {
    /** Download only for a ready, unexpired archive; the link is fetched fresh at each press. */
    val canDownload: Boolean get() = state == ExportState.READY

    companion object {
        fun of(e: ListOrgExportsDataItem, nowMs: Long): ExportRow {
            val state = when (e.status) {
                "queued" -> ExportState.QUEUED
                "running" -> ExportState.RUNNING
                "completed" -> if (e.expiresAt != null && epochMs(e.expiresAt) <= nowMs) ExportState.EXPIRED else ExportState.READY
                "expired" -> ExportState.EXPIRED
                else -> ExportState.FAILED
            }
            return ExportRow(
                id = e.id,
                createdAt = e.createdAt,
                requester = e.requestedByName,
                byOperator = e.requestedVia == sh.liaison.core.contract.ListOrgExportsDataItemRequestedVia.CLI,
                state = state,
                bytes = e.bytes.takeIf { state != ExportState.FAILED },
                expiresAt = e.expiresAt.takeIf { state == ExportState.READY },
                failureKey = if (state != ExportState.FAILED) null
                else if (e.error?.startsWith("EXPORT_TOO_LARGE") == true) "kernel.orgExport.failedTooLarge"
                else "kernel.orgExport.failedGeneric",
            )
        }

        /** Whether any export is still being built (the list re-reads while one is). */
        fun anyRunning(rows: List<ExportRow>): Boolean = rows.any { it.state == ExportState.QUEUED || it.state == ExportState.RUNNING }

        internal fun epochMs(iso: String): Long = runCatching { Instant.parse(iso).toEpochMilliseconds() }.getOrDefault(Long.MAX_VALUE)
    }
}

/**
 * Where an export archive's bytes come from: a fresh link per press (5 minutes on the
 * server, never kept). A storage URL gets no bearer; the server's own relay does.
 */
data class ExportDownload(val url: String, val sendsBearer: Boolean, val expiresAtMs: Long) {
    companion object {
        fun of(url: String, origin: String, expiresInSec: Long, nowMs: Long): ExportDownload {
            val absolute = if (url.startsWith("/")) origin + url else url
            return ExportDownload(absolute, sh.liaison.core.files.FilesClient.sameOrigin(absolute, origin), nowMs + expiresInSec * 1000)
        }
    }
}

/** One import run (web ImportsSettings): status word, counts summed over kinds, Undo once it ended. */
data class ImportRunRow(
    val id: String,
    val sourceLabel: String,
    val createdAt: String,
    val statusKey: String,
    val created: Long,
    val skipped: Long,
    val failed: Long,
    /** Undo is offered for a run that ended (done, failed, cancelled) to who holds `kernel:imports:undo`. */
    val undoable: Boolean,
) {
    companion object {
        private val FINAL = setOf("done", "failed", "cancelled")
        private val KNOWN = setOf("queued", "running", "done", "failed", "cancelled", "undoing", "undone")

        fun of(run: ListImportsDataItem): ImportRunRow = ImportRunRow(
            id = run.id,
            sourceLabel = run.sourceLabel,
            createdAt = run.createdAt,
            statusKey = "kernel.imports.status.${if (run.status in KNOWN) run.status else "queued"}",
            created = run.counts.values.sumOf { it.created },
            skipped = run.counts.values.sumOf { it.skipped },
            failed = run.counts.values.sumOf { it.failed },
            undoable = run.status in FINAL,
        )

        /** The catalog key of an undo refusal's code (`kernel.imports.errors.<code>`), else the generic one. */
        fun undoErrorKey(code: String?): String = when (code) {
            "forbidden", "locked", "not_final", "already_undone", "not_found", "rate_limited" -> "kernel.imports.errors.$code"
            else -> "kernel.imports.undoFailed"
        }
    }
}

/** The storage estimate line (web OrgUsageSection): "About {used} GB of {limit} GB", over the plan or not. */
data class StorageLine(val usedGb: String, val limitGb: String?, val over: Boolean, val partial: Boolean, val measuredAt: String) {
    companion object {
        fun of(e: GetOrgUsageDataStorageEstimate): StorageLine =
            StorageLine(gb(e.usedGb), e.limitGb?.let(::gb), e.overCap, e.partial, e.measuredAt)

        /** One decimal under 10 GB, whole numbers above (as the web rounds). */
        fun gb(v: Double): String {
            if (v >= 10) return kotlin.math.round(v).toLong().toString()
            val tenths = kotlin.math.round(v * 10).toLong()
            return if (tenths % 10 == 0L) (tenths / 10).toString() else "${tenths / 10}.${tenths % 10}"
        }
    }
}

/** The organization form (name, timezone, default locale): what changed is all a save sends. */
data class OrgDraft(val name: String, val timezone: String, val defaultLocale: String) {
    /** The catalog key of what stops a save, or null. */
    fun problem(validZone: (String) -> Boolean): String? = when {
        name.isBlank() -> "kernel.settingsUi.organizationName"
        !validZone(timezone.trim()) -> "kernel.settingsUi.invalidTimezone"
        else -> null
    }
}
