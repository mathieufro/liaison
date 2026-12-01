// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.tickets

/**
 * The thread map of a long conversation (web `thread-map-model.ts`, `ThreadMapDrawer`): one
 * entry per message, its kind, who wrote it, when, and its first line worth a title; tapping
 * an entry jumps to that message. Offered from [MIN_MESSAGES] messages on.
 */
object ThreadMap {
    /** The web's `THREAD_MAP_MIN_MESSAGES`: a shorter thread needs no map. */
    const val MIN_MESSAGES: Int = 3

    private const val LINE_MAX = 90
    private val GREETING = Regex("^(hi|hello|hey|dear|bonjour|salut|cher|chère)\\b", RegexOption.IGNORE_CASE)
    private val SPACES = Regex("\\s+")

    /** Whether a conversation of [messages] messages offers "Open thread map". */
    fun available(messages: Int): Boolean = messages >= MIN_MESSAGES

    /** An entry's colour family: received, sent, or an internal note. */
    enum class Kind { IN, OUT, NOTE }

    fun kind(message: TicketMessage): Kind = when (message.kind) {
        TicketMessage.KIND_NOTE -> Kind.NOTE
        TicketMessage.KIND_INBOUND -> Kind.IN
        else -> Kind.OUT
    }

    /**
     * The body's first line worth a title (web `threadMapFirstLine`): the first non-empty
     * line that is not a greeting ("Hi Lina,") and not a quoted `>` line, cut to 90
     * characters. A body that is nothing but a greeting keeps the greeting.
     */
    fun firstLine(text: String?): String {
        val lines = (text ?: "").split(Regex("\\r?\\n"))
            .map { it.replace(SPACES, " ").trim() }
            .filter { it.isNotEmpty() && !it.startsWith(">") }
        val line = lines.firstOrNull { !GREETING.containsMatchIn(it) } ?: lines.firstOrNull() ?: ""
        return if (line.length > LINE_MAX) line.take(LINE_MAX - 1).trimEnd() + "…" else line
    }
}
