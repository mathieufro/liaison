// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.mail

import android.net.Uri
import android.webkit.WebResourceRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * P8-F37: every HTML message painted "Webpage not available": the client refused the
 * data: document loadDataWithBaseURL hands the main frame. The document loads; every
 * other request (a sub-resource, a page navigated to) is still answered by the client.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class MailWebClientTest {
    private val none = object : MailResources {
        override suspend fun proxied(url: String): Pair<ByteArray, String?>? = null

        override suspend fun inline(fileId: String): Pair<ByteArray, String?>? = null
    }
    private val client = MailWebClient(imagesAllowed = false, attachments = emptyList(), resources = none)

    private fun request(url: String, mainFrame: Boolean) = object : WebResourceRequest {
        override fun getUrl(): Uri = Uri.parse(url)

        override fun isForMainFrame() = mainFrame

        override fun isRedirect() = false

        override fun hasGesture() = false

        override fun getMethod() = "GET"

        override fun getRequestHeaders(): Map<String, String> = emptyMap()
    }

    @Test
    fun theMessageDocumentItselfLoads() {
        assertNull(client.shouldInterceptRequest(null, request("data:text/html;charset=utf-8;base64,PGI+aGk8L2I+", mainFrame = true)))
    }

    @Test
    fun everythingElseIsStillAnsweredByTheClient() {
        val subFrame = client.shouldInterceptRequest(null, request("data:text/html;base64,PGI+aGk8L2I+", mainFrame = false))
        assertNotNull(subFrame)
        assertEquals(403, subFrame!!.statusCode)
        val page = client.shouldInterceptRequest(null, request("https://tracker.example/pixel", mainFrame = true))
        assertEquals(403, page!!.statusCode)
    }
}
