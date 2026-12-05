// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.help

import io.ktor.client.HttpClient
import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.request.get
import io.ktor.client.statement.bodyAsText
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import sh.liaison.core.platform.platformHttpEngine

// tab:kernel:help: the user docs the server's web build ships under `/help-docs/`
// (packages/shared/src/help-docs.ts): an index (nav + search entries) and one JSON file per
// page holding the page's HTML. Static files of the server, read with no session header.

@Serializable
data class HelpDocsHeading(val depth: Int = 2, val text: String = "", val id: String = "")

@Serializable
data class HelpDocsNavPage(val url: String, val title: String)

@Serializable
data class HelpDocsNavSection(val title: String, val pages: List<HelpDocsNavPage> = emptyList())

@Serializable
data class HelpDocsEntry(
    val url: String,
    val title: String,
    val section: String = "",
    val description: String = "",
    val headings: List<HelpDocsHeading> = emptyList(),
    val text: String = "",
)

@Serializable
data class HelpDocsIndex(
    val landing: HelpDocsNavPage,
    val sections: List<HelpDocsNavSection> = emptyList(),
    val entries: List<HelpDocsEntry> = emptyList(),
)

@Serializable
data class HelpDocsPage(
    val url: String,
    val title: String,
    val description: String = "",
    val showLede: Boolean = false,
    val section: String = "",
    val html: String,
    val headings: List<HelpDocsHeading> = emptyList(),
)

/** A link target inside the docs: the page's url ("" is the landing page) and its anchor. */
data class HelpTarget(val url: String, val anchor: String)

/** A search hit: a page, or one heading of it, with a snippet for a match in the text. */
data class HelpSearchHit(val entry: HelpDocsEntry, val heading: HelpDocsHeading?, val snippet: String?, val score: Int)

object HelpDocs {
    const val ROUTE = "/help"
    const val BASE = "/help-docs/"
    const val SITE = "https://liaison.sh/docs/"

    private val json = Json { ignoreUnknownKeys = true }

    /** An index in the bundle's JSON (the apps' tests and stand-ins decode it, never hand-build). */
    fun indexOfJson(text: String): HelpDocsIndex = json.decodeFromString(HelpDocsIndex.serializer(), text)

    /** The bundle file of the page at [url] ("" is the landing page). */
    fun pageFile(url: String): String = "${BASE}pages/${if (url == "") "index" else url}.json"

    /** The docs page an in-bundle href points at (`/help`, `/help/<url>`, with `#anchor`), else null. */
    fun targetOf(href: String): HelpTarget? {
        if (href != ROUTE && !href.startsWith("$ROUTE/") && !href.startsWith("$ROUTE#")) return null
        val at = href.indexOf('#')
        val path = if (at == -1) href else href.substring(0, at)
        val hash = if (at == -1) "" else href.substring(at + 1)
        return HelpTarget(path.substring(ROUTE.length).trim('/'), hash)
    }

    /**
     * A link on the product's own website (its docs, demo or signup pages). The iOS app opens
     * none of them: the site sells workspaces (guideline 3.1.1).
     */
    fun isProductSite(href: String): Boolean {
        val host = hostOf(href) ?: return false
        return host == "liaison.sh" || host.endsWith(".liaison.sh")
    }

    private fun hostOf(href: String): String? {
        val scheme = href.indexOf("://")
        if (scheme <= 0) return null
        return href.substring(scheme + 3).substringBefore('/').substringBefore('?').substringBefore('#')
            .substringAfter('@').substringBefore(':').lowercase().ifEmpty { null }
    }

    /** The same page on the published site ("Open in browser"; Android only, never iOS). */
    fun siteUrl(target: HelpTarget): String =
        SITE + (if (target.url.isNotEmpty()) "${target.url}/" else "") + (if (target.anchor.isNotEmpty()) "#${target.anchor}" else "")

    /**
     * The page as a document for the apps' read-only web view (scripts off by CSP and by the
     * view): the system font, light and dark, the title and lede on top. Relative links and
     * images resolve against the server's origin (the view's base URL); every tap on a link is
     * the app's to decide ([targetOf] opens a docs page natively).
     */
    fun documentHtml(page: HelpDocsPage): String {
        val lede = if (page.showLede && page.description.isNotBlank()) "<p class=\"lede\">${escape(page.description)}</p>" else ""
        return """<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data: https:; style-src 'unsafe-inline'">
<style>
:root { color-scheme: light dark; }
body { font: -apple-system-body, system-ui, sans-serif; font-family: -apple-system, system-ui, Roboto, sans-serif; line-height: 1.5; margin: 0; padding: 16px 16px 48px; word-wrap: break-word; }
h1 { font-size: 1.6em; margin: 0 0 8px; } h2 { font-size: 1.25em; margin-top: 1.6em; } h3 { font-size: 1.05em; }
.lede { color: #6b6b70; margin-top: 0; }
a { color: #2f6fde; } img, video { max-width: 100%; height: auto; }
pre { overflow-x: auto; padding: 12px; border-radius: 8px; background: rgba(127,127,127,.12); }
code { font-family: ui-monospace, Menlo, monospace; font-size: .92em; }
table { border-collapse: collapse; display: block; overflow-x: auto; } td, th { border: 1px solid rgba(127,127,127,.3); padding: 6px 8px; }
blockquote { margin: 0; padding-left: 12px; border-left: 3px solid rgba(127,127,127,.4); }
@media (prefers-color-scheme: dark) { a { color: #7aa7ff; } .lede { color: #a1a1a6; } }
</style></head><body><h1>${escape(page.title)}</h1>$lede${page.html}</body></html>"""
    }

    private fun escape(s: String): String = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")

    /** Lower case, Latin accents dropped: "Réglages" finds "reglages" and the other way round. */
    fun normalize(s: String): String {
        val sb = StringBuilder(s.length)
        for (c in s.lowercase()) sb.append(FOLD[c] ?: c)
        return sb.toString()
    }

    private val FOLD: Map<Char, Char> = buildMap {
        fun put(chars: String, to: Char) = chars.forEach { put(it, to) }
        put("àáâãäåā", 'a'); put("çćč", 'c'); put("èéêëēė", 'e'); put("ìíîïī", 'i'); put("ñń", 'n')
        put("òóôõöøō", 'o'); put("ùúûüū", 'u'); put("ýÿ", 'y'); put("śš", 's'); put("źżž", 'z')
    }

    private const val SNIPPET_BEFORE = 40
    private const val SNIPPET_LENGTH = 160

    private fun snippetAround(text: String, word: String): String? {
        val at = normalize(text).indexOf(word)
        if (at == -1) return null
        val start: Int = maxOf(0, at - SNIPPET_BEFORE)
        val end = minOf(text.length, start + SNIPPET_LENGTH)
        val piece = text.substring(start, end).trim()
        return (if (start > 0) "…" else "") + piece + (if (start + SNIPPET_LENGTH < text.length) "…" else "")
    }

    /**
     * Every page or heading that holds every word of the query (web `searchHelp`): a word in
     * the title ranks first, then in a heading, then in the description, then anywhere in the
     * text; within a rank, nav order.
     */
    fun search(index: HelpDocsIndex, query: String, limit: Int = 20): List<HelpSearchHit> {
        val words = normalize(query).split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (words.isEmpty()) return emptyList()
        fun all(hay: String) = words.all { hay.contains(it) }
        val hits = mutableListOf<HelpSearchHit>()
        for (entry in index.entries) {
            val title = normalize(entry.title)
            val description = normalize(entry.description)
            val text = normalize(entry.text)
            val section = normalize(entry.section)
            when {
                all(title) -> hits += HelpSearchHit(entry, null, null, 4)
                all("$title $section $description") -> hits += HelpSearchHit(entry, null, null, 2)
                all("$title $section $description $text") -> hits += HelpSearchHit(entry, null, snippetAround(entry.text, words[0]), 1)
            }
            for (h in entry.headings) if (all(normalize(h.text))) hits += HelpSearchHit(entry, h, null, 3)
        }
        return hits.sortedByDescending { it.score }.take(limit)
    }
}

/** A docs read that failed (HTTP status, or 0 with no connection). */
class HelpDocsException(val status: Int, message: String) : Exception(message)

/**
 * The docs of one server: read lazily and kept for the session (a failed read is not kept, so
 * Retry reads again). Never sends the session's credentials; never follows a redirect.
 */
class HelpDocsClient(private val origin: String, engine: HttpClientEngine) {
    /** The docs of the server at [origin] over the platform's HTTP engine. */
    constructor(origin: String) : this(origin, platformHttpEngine())

    private val http = HttpClient(engine) {
        expectSuccess = false
        followRedirects = false
    }
    private val json = Json { ignoreUnknownKeys = true }
    private var index: HelpDocsIndex? = null
    private val pages = mutableMapOf<String, HelpDocsPage>()

    @Throws(HelpDocsException::class, kotlin.coroutines.cancellation.CancellationException::class)
    suspend fun index(): HelpDocsIndex = index ?: json.decodeFromString(HelpDocsIndex.serializer(), read("${HelpDocs.BASE}index.json")).also { index = it }

    @Throws(HelpDocsException::class, kotlin.coroutines.cancellation.CancellationException::class)
    suspend fun page(url: String): HelpDocsPage = pages[url] ?: json.decodeFromString(HelpDocsPage.serializer(), read(HelpDocs.pageFile(url))).also { pages[url] = it }

    private suspend fun read(path: String): String {
        val response = try {
            http.get(origin + path)
        } catch (e: kotlin.coroutines.cancellation.CancellationException) {
            throw e
        } catch (e: Exception) {
            throw HelpDocsException(0, e.message ?: "offline")
        }
        if (response.status.value != 200) throw HelpDocsException(response.status.value, "$path: ${response.status.value}")
        return response.bodyAsText()
    }
}
