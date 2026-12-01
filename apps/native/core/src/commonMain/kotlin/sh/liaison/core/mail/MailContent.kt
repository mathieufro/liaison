// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mail

/** What the message view does with one resource the HTML asks for. */
sealed interface MailLoad {
    /** A remote image, through `/api/mail/image-proxy` (the server fetches it, https only). */
    data class Proxy(val url: String) : MailLoad

    /** An inline part (`cid:`), from `/api/files/{id}/inline`. */
    data class Inline(val fileId: String) : MailLoad

    /** Anything else: never loaded (scripts, styles, frames, trackers, other schemes). */
    data object Block : MailLoad
}

/**
 * The read view's content rules, shared by both apps' web views (which run no
 * script and are allowed no network of their own): remote images only through
 * the server's image proxy, and only once the person allowed them for this
 * message or the account allows the sender's domain (web MailMessageRenderer);
 * inline parts from the message's own attachments; nothing else.
 */
object MailContent {
    private val REMOTE_IMG = Regex("""<img\b[^>]*\bsrc\s*=\s*["']?\s*https?://""", RegexOption.IGNORE_CASE)

    /** How many remote images the HTML would load (the "Show images" line shows when > 0). */
    fun remoteImageCount(html: String?): Int = if (html == null) 0 else REMOTE_IMG.findAll(html).count()

    /** The sender's domain (`b.example` of `a@b.example`), lower case. */
    fun senderDomain(from: MailAddress?): String? = from?.email?.substringAfterLast('@', "")?.lowercase()?.takeIf { it.isNotEmpty() }

    fun imagesAllowed(from: MailAddress?, account: MailAccount?, allowedForMessage: Boolean): Boolean {
        if (allowedForMessage) return true
        val domain = senderDomain(from) ?: return false
        return account?.allowedImageSenderDomains?.any { it.equals(domain, ignoreCase = true) } == true
    }

    /** The rule for one request [url] of a message with [attachments]. */
    fun resolve(url: String, imagesAllowed: Boolean, attachments: List<MailAttachment>): MailLoad {
        val trimmed = url.trim()
        if (trimmed.startsWith("cid:", ignoreCase = true)) {
            val cid = trimmed.substring(4).trim('<', '>')
            val part = attachments.firstOrNull { a -> a.contentId?.trim('<', '>')?.equals(cid, ignoreCase = true) == true }
            return part?.let { MailLoad.Inline(it.id) } ?: MailLoad.Block
        }
        if (!imagesAllowed) return MailLoad.Block
        // The proxy takes https only; an http image is not upgraded behind the sender's back.
        return if (trimmed.startsWith("https://", ignoreCase = true)) MailLoad.Proxy(trimmed) else MailLoad.Block
    }

    /** A plain-text body as safe HTML for the same view (escaped, line breaks kept). */
    fun textAsHtml(text: String): String =
        "<div style=\"white-space:pre-wrap\">" +
            text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;") +
            "</div>"

    /** The quoted original under a reply or a forward (plain text, "> " per line). */
    fun quote(header: String, text: String?): String =
        "\n\n$header\n" + text.orEmpty().trimEnd().lines().joinToString("\n") { "> $it" }
}
