// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.agents

/**
 * An app as people name it, never its id (the web's `categoryChip`, apps/web/src/lib/capability-copy.ts):
 * the catalog name `kernel.capabilities.apps.<app>` ("Workspace" for `kernel`), else the id in
 * words. A scope prefix may spell the app with `_` (`mcp_manager:connection:read`) where the
 * catalog keys use `-` (`mcp-manager`): both read the same name.
 */
object AppNames {
    /** What the server calls a wildcard grant's category (shared `WILDCARD_CAPABILITY_CATEGORY`). */
    const val WILDCARD_CATEGORY: String = "everything this workspace allows"

    /** The catalog key of [app]'s name. */
    fun catalogKey(app: String): String = "kernel.capabilities.apps." + app.trim().replace('_', '-')

    /**
     * [app]'s name in the reader's language through [text] (the platform's catalog: the string
     * behind a key it holds, else null); an app the catalog does not know reads as [humanize].
     */
    fun name(app: String, text: (String) -> String?): String = lookup(catalogKey(app), text) ?: humanize(app)

    /** An agent's capability category (an app, or the wildcard) as the Overview chip reads it. */
    fun capability(category: String, text: (String) -> String?): String =
        if (category == WILDCARD_CATEGORY || category == "*") {
            lookup("kernel.capabilities.everything", text) ?: WILDCARD_CATEGORY
        } else {
            name(category, text)
        }

    /**
     * An add-on's name as the web's `appLabel` reads it: the catalog's in a translated
     * ([english] false) reader's language, else the manifest's [manifestName] (its activity-bar
     * label or `displayName`), else the catalog's, else the id in words. [manifestName] equal to
     * [app] means the manifest names nothing.
     */
    fun addOn(app: String, manifestName: String, english: Boolean, text: (String) -> String?): String {
        val catalog = lookup(catalogKey(app), text)
        if (catalog != null && !english) return catalog
        if (manifestName.isNotBlank() && manifestName != app) return manifestName
        return catalog ?: humanize(app)
    }

    /** Words people use that an id spells as initials ("api" reads "API"). */
    private val INITIALISMS = setOf("api", "imap", "smtp", "mcp", "sso", "url", "vat", "crm", "erp", "sms", "kpi", "ftp", "sftp")

    /** An id the catalog does not know, in words: `stock_watch-pro` reads "Stock watch pro". */
    fun humanize(id: String): String {
        val words = id.split('_', '-', ' ', '.', ':').filter { it.isNotEmpty() }
        if (words.isEmpty()) return id
        val spelled = words.joinToString(" ") { if (it.lowercase() in INITIALISMS) it.uppercase() else it }
        return spelled.replaceFirstChar { it.titlecase() }
    }

    private fun lookup(key: String, text: (String) -> String?): String? =
        text(key)?.takeIf { it.isNotBlank() && it != key }
}
