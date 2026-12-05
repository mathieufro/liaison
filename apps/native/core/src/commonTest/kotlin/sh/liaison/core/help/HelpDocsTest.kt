// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.help

import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

/** tab:kernel:help on both apps: the server's docs bundle, its search and its links. */
class HelpDocsTest {
    private val indexJson = """{"landing":{"url":"","title":"Liaison docs"},
        "sections":[{"title":"Start","pages":[{"url":"start/first-steps","title":"First steps"}]}],
        "entries":[
          {"url":"start/first-steps","title":"First steps","section":"Start","description":"Sign in and look around.",
           "headings":[{"depth":2,"text":"Réglages du compte","id":"settings"}],"text":"Open Home to see what is asked of you."},
          {"url":"apps/mail","title":"Mail","section":"Apps","description":"Your mailboxes.","headings":[],"text":"Connect Gmail from settings."}
        ]}"""

    private val pageJson = """{"url":"start/first-steps","title":"First steps","description":"Sign in.","showLede":true,"section":"Start",
        "html":"<p>Hello <a href=\"/help/apps/mail#connect\">mail</a></p>","headings":[]}"""

    @Test
    fun theIndexAndPagesAreReadFromTheServersBundleWithNoSessionHeader() = runTest {
        val seen = mutableListOf<String>()
        val engine = MockEngine { request ->
            seen += request.url.encodedPath
            assertNull(request.headers[HttpHeaders.Authorization])
            when (request.url.encodedPath) {
                "/help-docs/index.json" -> respond(indexJson, HttpStatusCode.OK, headersOf(HttpHeaders.ContentType, "application/json"))
                "/help-docs/pages/start/first-steps.json" -> respond(pageJson, HttpStatusCode.OK)
                else -> respond("", HttpStatusCode.NotFound)
            }
        }
        val client = HelpDocsClient("https://acme.liaison.sh", engine)
        val index = client.index()
        assertEquals("Liaison docs", index.landing.title)
        assertEquals("First steps", index.sections.single().pages.single().title)
        client.index()
        assertEquals(1, seen.count { it == "/help-docs/index.json" }, "kept for the session")
        assertEquals("First steps", client.page("start/first-steps").title)
        val missing = assertFailsWith<HelpDocsException> { client.page("nope") }
        assertEquals(404, missing.status)
    }

    @Test
    fun theLandingPageIsTheIndexFile() {
        assertEquals("/help-docs/pages/index.json", HelpDocs.pageFile(""))
        assertEquals("/help-docs/pages/apps/mail.json", HelpDocs.pageFile("apps/mail"))
    }

    @Test
    fun docsLinksOpenInTheAppAndOtherLinksDoNot() {
        assertEquals(HelpTarget("apps/mail", "connect"), HelpDocs.targetOf("/help/apps/mail#connect"))
        assertEquals(HelpTarget("", ""), HelpDocs.targetOf("/help"))
        assertEquals(HelpTarget("", "top"), HelpDocs.targetOf("/help#top"))
        assertNull(HelpDocs.targetOf("/helpers"))
        assertNull(HelpDocs.targetOf("https://example.com/help"))
        assertTrue(HelpDocs.isProductSite("https://liaison.sh/pricing"))
        assertTrue(HelpDocs.isProductSite("https://www.liaison.sh/"))
        assertFalse(HelpDocs.isProductSite("https://acme.example.com/"))
        assertFalse(HelpDocs.isProductSite("https://liaison.sh.evil.com/"))
        assertEquals("https://liaison.sh/docs/apps/mail/#connect", HelpDocs.siteUrl(HelpTarget("apps/mail", "connect")))
    }

    @Test
    fun searchRanksTitleThenHeadingThenDescriptionThenTextAndIgnoresAccents() = runTest {
        val index = kotlinx.serialization.json.Json { ignoreUnknownKeys = true }.decodeFromString(HelpDocsIndex.serializer(), indexJson)
        val first = HelpDocs.search(index, "first")
        assertEquals("start/first-steps", first.first().entry.url)
        assertEquals(4, first.first().score)
        val heading = HelpDocs.search(index, "reglages")
        assertEquals("settings", heading.single().heading?.id)
        val text = HelpDocs.search(index, "gmail")
        assertEquals(1, text.single().score)
        assertTrue(text.single().snippet!!.contains("Gmail"))
        assertTrue(HelpDocs.search(index, "   ").isEmpty())
        assertTrue(HelpDocs.search(index, "zebra").isEmpty())
    }

    @Test
    fun thePageDocumentEscapesTheTitleAndAllowsNoScript() {
        val html = HelpDocs.documentHtml(HelpDocsPage(url = "x", title = "A <b>title</b>", description = "Lede", showLede = true, html = "<p>Body</p>"))
        assertTrue(html.contains("A &lt;b&gt;title&lt;/b&gt;"))
        assertTrue(html.contains("<p class=\"lede\">Lede</p>"))
        assertTrue(html.contains("default-src 'none'"))
        assertFalse(html.contains("script-src"))
    }
}
