// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.admin

/**
 * An import's source label (the prefix of every record's dedup key, so a rerun skips what
 * came before): what the person typed, else derived from the transform's name (web
 * NewImport `labelOf`), always within the server's `[a-z0-9][a-z0-9_-]{0,31}`.
 */
object ImportLabel {
    private val VALID = Regex("^[a-z0-9][a-z0-9_-]{0,31}$")

    fun of(typed: String, transformName: String): String {
        val t = typed.trim().lowercase()
        if (VALID.matches(t)) return t
        val derived = transformName.lowercase().replace(Regex("[^a-z0-9_-]+"), "-").trim('-', '_').take(32)
        return if (VALID.matches(derived)) derived else "import"
    }

    fun isValid(typed: String): Boolean = typed.isBlank() || VALID.matches(typed.trim().lowercase())
}
