// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mail

/**
 * The labels a mail row may show. A Gmail conversation carries Gmail's label ids:
 * the system ones (INBOX, UNREAD, IMPORTANT, CATEGORY_PERSONAL, ...) say what the
 * list already shows another way (the folder, the unread dot, the Primary split),
 * and a user label's id (`Label_123`) is not its name. Neither is shown; a provider
 * that stores readable names keeps them. Mirrors web `visibleMailLabels`.
 */
object MailLabels {
    private val SYSTEM = setOf(
        "INBOX", "SPAM", "TRASH", "UNREAD", "STARRED", "IMPORTANT", "SENT", "DRAFT", "CHAT",
    )
    private val OPAQUE_ID = Regex("^Label_\\d+$")

    fun visible(labels: List<String>): List<String> = labels.filter { label ->
        label.isNotBlank() && label !in SYSTEM && !label.startsWith("CATEGORY_") && !OPAQUE_ID.matches(label)
    }
}
