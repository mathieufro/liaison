// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.connections

/**
 * A secret a person types (an AI key, an MCP token or header value, a connection's password
 * field, an OAuth client secret): write-only (checklist 14). It goes to the server once, in
 * the request body; it is never cached, logged, echoed or shown back. Its text prints as a
 * mask, so a log line, an error message or a state dump that carries the object never carries
 * the value; only the core reads it, to build the request.
 */
class SecretText(private val raw: String) {
    /** Nothing typed (blank). */
    val isBlank: Boolean get() = raw.isBlank()

    /** The typed value, trimmed: for the request body only. */
    internal fun reveal(): String = raw.trim()

    override fun toString(): String = MASK

    companion object {
        const val MASK: String = "••••••••"

        val EMPTY: SecretText = SecretText("")
    }
}

/**
 * The fields of a credentials connection (`credentialFields`): which ones are secret. A field
 * declared `password`, or not declared `readable`, never shows its value back (the server
 * returns only that it is set).
 */
object SecretFields {
    fun isSecret(type: String, readable: Boolean?): Boolean = type == "password" || readable == false
}
