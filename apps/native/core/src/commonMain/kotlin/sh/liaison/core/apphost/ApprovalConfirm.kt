// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

/**
 * What the host's approval dialog shows for one `decideApproval` (4.7.2 guard, rule 7), with
 * its text already capped: a long line the app's tool wrote never pushes the "asked by" line
 * off the dialog. [fingerprint] names exactly this content; a tap counts only for the dialog
 * that showed it ([ApprovalConfirmGate.tap]).
 */
class ApprovalPrompt private constructor(
    val app: String,
    val approvalId: String,
    /** `approve` or `deny`. */
    val decision: String,
    val title: String,
    val lines: List<String>,
    /** The fingerprint of the approval's payload the host read (approve only). */
    val payloadHash: String?,
) {
    val approve: Boolean get() = decision == "approve"

    /** A digest of everything the dialog shows and what the tap would decide. */
    val fingerprint: String = BundleCache.hex(
        bundleSha256(
            listOf(app, approvalId, decision, title, lines.joinToString("\u0001"), payloadHash.orEmpty())
                .joinToString("\u0000").encodeToByteArray(),
        ),
    )

    companion object {
        /** The web's caps (app-approval-confirm.tsx) or tighter. */
        const val MAX_TITLE: Int = 200
        const val MAX_LINES: Int = 8
        const val MAX_LINE: Int = 300

        fun of(app: String, approvalId: String, decision: String, title: String, lines: List<String>, payloadHash: String?): ApprovalPrompt =
            ApprovalPrompt(
                app = app,
                approvalId = approvalId,
                decision = decision,
                title = clip(title, MAX_TITLE),
                lines = lines.asSequence().map { clip(it, MAX_LINE) }.filter { it.isNotEmpty() }.take(MAX_LINES).toList(),
                payloadHash = payloadHash,
            )

        /** One line, at most [max] characters (an ellipsis marks the cut). */
        private fun clip(text: String, max: Int): String {
            val flat = text.replace(Regex("\\s+"), " ").trim()
            return if (flat.length <= max) flat else flat.take(max - 1).trimEnd() + "…"
        }
    }
}

/**
 * The host's one open approval dialog, the same rules on every platform (ACS-1):
 *
 * - while a dialog is open, a new request is refused ([open] answers false: the frame gets
 *   "busy"); the open dialog never changes under the person's finger;
 * - a tap counts only for the dialog it was drawn with ([ApprovalPrompt.fingerprint]);
 * - the confirm button does nothing for [ARM_DELAY_MS] after the dialog appears (a tap aimed
 *   at what was there before lands on nothing).
 *
 * Main thread only (the platform's dialog and the core's chrome call run there).
 */
class ApprovalConfirmGate(private val clock: () -> Long, private val armDelayMs: Long = ARM_DELAY_MS) {
    private var shownAt = 0L
    private var answer: ((Boolean) -> Unit)? = null

    /** The dialog to draw, or null. */
    var current: ApprovalPrompt? = null
        private set

    /**
     * Shows [prompt]; [answer] gets the person's decision once. False (and [answer] untouched)
     * when another dialog is open.
     */
    fun open(prompt: ApprovalPrompt, answer: (Boolean) -> Unit): Boolean {
        if (current != null) return false
        current = prompt
        shownAt = clock()
        this.answer = answer
        return true
    }

    /** How long the confirm button still waits, in ms (0 when it is live or no dialog is open). */
    fun msUntilArmed(): Long = if (current == null) 0 else (shownAt + armDelayMs - clock()).coerceAtLeast(0)

    val armed: Boolean get() = current != null && msUntilArmed() == 0L

    /**
     * The person tapped Confirm ([confirm] true) or Cancel on the dialog drawn for [fingerprint].
     * True when it decided; a tap on another dialog's content, or a confirm before the button is
     * live, does nothing.
     */
    fun tap(fingerprint: String, confirm: Boolean): Boolean {
        val shown = current ?: return false
        if (shown.fingerprint != fingerprint) return false
        if (confirm && !armed) return false
        settle(confirm)
        return true
    }

    /** The dialog went away (dismissed, the view closed): the request is answered "no". */
    fun cancel() {
        if (current != null) settle(false)
    }

    private fun settle(confirmed: Boolean) {
        val deliver = answer
        current = null
        answer = null
        deliver?.invoke(confirmed)
    }

    companion object {
        const val ARM_DELAY_MS: Long = 500
    }
}

/**
 * The person's own taps in the frame, as the platform's web view sees them (not the page's
 * synthetic events): what opening a page outside Liaison needs (ACS-4). One tap allows one
 * opening, within [WINDOW_MS].
 */
class UserGestures(private val clock: () -> Long) {
    private var lastAt: Long? = null

    fun note() {
        lastAt = clock()
    }

    /** True (and the tap used up) when the person tapped within [WINDOW_MS]. */
    fun consume(): Boolean {
        val at = lastAt ?: return false
        lastAt = null
        return clock() - at in 0..WINDOW_MS
    }

    companion object {
        const val WINDOW_MS: Long = 1_000
    }
}

/** The extension a file shown by the host gets, from its verified content type (ACS-7). */
object HostFileTypes {
    /**
     * Types a viewer would render as a page the app drew (HTML, XHTML, SVG): never shown by the
     * host, whatever the file is called.
     */
    fun isMarkup(contentType: String): Boolean {
        val type = mime(contentType)
        return type == "text/html" || type == "application/xhtml+xml" || type == "image/svg+xml" ||
            type.endsWith("+xml") && type.startsWith("image/") || type == "text/xml" || type == "application/xml"
    }

    private val EXTENSIONS = mapOf(
        "application/pdf" to "pdf",
        "text/plain" to "txt",
        "text/csv" to "csv",
        "text/markdown" to "md",
        "application/json" to "json",
        "image/png" to "png",
        "image/jpeg" to "jpg",
        "image/gif" to "gif",
        "image/webp" to "webp",
        "image/heic" to "heic",
        "application/zip" to "zip",
        "application/msword" to "doc",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" to "docx",
        "application/vnd.ms-excel" to "xls",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" to "xlsx",
        "application/vnd.ms-powerpoint" to "ppt",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation" to "pptx",
        "audio/mpeg" to "mp3",
        "audio/mp4" to "m4a",
        "video/mp4" to "mp4",
        "video/quicktime" to "mov",
    )

    fun mime(contentType: String): String = contentType.substringBefore(';').trim().lowercase()

    /** Types a blob may open as in a viewer (web host-app-calls `VIEWABLE_TYPES`): none runs script. */
    private val VIEWABLE = setOf("application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp", "text/plain")

    /**
     * The type an `openBlob` file is handed on as, from the type the app declared: a viewable or
     * known, non-markup type as it is; anything else opaque bytes (saved, never rendered).
     */
    fun blobType(declared: String): String {
        val type = mime(declared)
        return if (type in VIEWABLE || (type in EXTENSIONS && !isMarkup(type))) type else "application/octet-stream"
    }

    /** Whether a viewer may show [contentType] (else the file is only saved or shared). */
    fun opensInViewer(contentType: String): Boolean = mime(contentType) in VIEWABLE

    /** The extension for [contentType]; `bin` (no viewer guesses from it) for anything else. */
    fun extensionFor(contentType: String): String = EXTENSIONS[mime(contentType)] ?: "bin"

    /**
     * The file name the host writes: the app's name without its own extension (any `.` cut),
     * plain characters only, then the extension of the server's content type.
     */
    fun fileName(appName: String, contentType: String): String {
        val base = appName.substringBefore('.')
            .replace(Regex("[^A-Za-z0-9 _-]"), "_")
            .trim(' ', '_')
            .take(100)
            .ifEmpty { "document" }
        return "$base.${extensionFor(contentType)}"
    }
}

/** The wall clock in ms, the add-on container's default clock. */
@OptIn(kotlin.time.ExperimentalTime::class)
internal fun appHostNowMs(): Long = kotlin.time.Clock.System.now().toEpochMilliseconds()
