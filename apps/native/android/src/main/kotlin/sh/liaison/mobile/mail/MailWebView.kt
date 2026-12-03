// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.mail

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.viewinterop.AndroidView
import java.io.ByteArrayInputStream
import kotlinx.coroutines.runBlocking
import sh.liaison.core.mail.MailAttachment
import sh.liaison.core.mail.MailContent
import sh.liaison.core.mail.MailLoad

/** Fetches what the message view may show: proxied images and inline parts, bearer on the server only. */
interface MailResources {
    suspend fun proxied(url: String): Pair<ByteArray, String?>?

    suspend fun inline(fileId: String): Pair<ByteArray, String?>?
}

/**
 * One message's HTML in a web view that runs no script and has no network of its
 * own: every resource the HTML asks for goes through [MailContent.resolve] (remote
 * images only via the server's image proxy and only once allowed, `cid:` parts from
 * the message's attachments, everything else refused), and a tapped link opens in
 * the browser, never inside the view. The HTML is the server's sanitised body (or
 * the opened text of a private mailbox, held in memory); nothing is cached to disk.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun MailHtmlView(
    html: String,
    imagesAllowed: Boolean,
    attachments: List<MailAttachment>,
    resources: MailResources,
    modifier: Modifier = Modifier,
) {
    val client = remember(imagesAllowed, attachments, resources) { MailWebClient(imagesAllowed, attachments, resources) }
    AndroidView(
        modifier = modifier.testTag(MailTags.HTML),
        factory = { context ->
            WebView(context).apply {
                settings.javaScriptEnabled = false
                settings.allowFileAccess = false
                settings.allowContentAccess = false
                settings.domStorageEnabled = false
                settings.databaseEnabled = false
                settings.cacheMode = WebSettings.LOAD_NO_CACHE
                settings.setGeolocationEnabled(false)
                settings.javaScriptCanOpenWindowsAutomatically = false
                settings.setSupportMultipleWindows(false)
                settings.saveFormData = false
                settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                settings.loadWithOverviewMode = true
                settings.useWideViewPort = false
                isVerticalScrollBarEnabled = false
            }
        },
        update = { view ->
            view.webViewClient = client
            val tag = html.hashCode() to imagesAllowed
            if (view.tag != tag) {
                view.tag = tag
                view.loadDataWithBaseURL(BASE_URL, wrap(html), "text/html", "utf-8", null)
            }
        },
        onRelease = { view ->
            view.stopLoading()
            view.clearCache(true)
            view.destroy()
        },
    )
}

/** The page the HTML sits in: a readable width, the device's text size. */
private fun wrap(html: String): String =
    "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" +
        "<style>body{margin:0;font-family:sans-serif;word-wrap:break-word;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}</style>" +
        "</head><body>$html</body></html>"

/** An origin no request ever reaches: relative URLs resolve under it and are refused. */
internal const val BASE_URL = "https://mail-content.invalid/"

internal class MailWebClient(
    private val imagesAllowed: Boolean,
    private val attachments: List<MailAttachment>,
    private val resources: MailResources,
) : WebViewClient() {
    override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest): WebResourceResponse? {
        val url = request.url.toString()
        // The page itself: the HTML handed to loadDataWithBaseURL, which the WebView loads
        // as a data: document. Refusing it painted "Webpage not available" over every
        // HTML message (P8-F37). Nothing else may load into the main frame
        // (shouldOverrideUrlLoading keeps navigations out).
        if (isOwnDocument(request.isForMainFrame, url)) return null
        val answer = runCatching {
            when (val load = MailContent.resolve(url, imagesAllowed, attachments)) {
                is MailLoad.Proxy -> runBlocking { resources.proxied(load.url) }
                is MailLoad.Inline -> runBlocking { resources.inline(load.fileId) }
                MailLoad.Block -> null
            }
        }.getOrNull()
        return if (answer != null) {
            WebResourceResponse(answer.second?.substringBefore(';') ?: "application/octet-stream", null, ByteArrayInputStream(answer.first))
        } else {
            WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))
        }
    }

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        if (request.isForMainFrame && request.hasGesture()) openExternally(view.context, request.url)
        return true
    }
}

/** The message document [MailHtmlView] loaded itself (a data: page in the main frame). */
internal fun isOwnDocument(isForMainFrame: Boolean, url: String): Boolean =
    isForMainFrame && url.startsWith("data:text/html")

/** A link the person tapped in a message: the browser (or mail app) outside, http(s) and mailto only. */
internal fun openExternally(context: Context, uri: Uri) {
    if (uri.scheme !in setOf("https", "http", "mailto")) return
    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
}
