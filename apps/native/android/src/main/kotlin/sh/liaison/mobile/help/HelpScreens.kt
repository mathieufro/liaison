// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.help

import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import sh.liaison.core.help.HelpDocs
import sh.liaison.core.help.HelpDocsClient
import sh.liaison.core.help.HelpDocsIndex
import sh.liaison.core.help.HelpDocsPage
import sh.liaison.core.help.HelpSearchHit
import sh.liaison.core.help.HelpTarget
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.SectionHeader
import sh.liaison.mobile.platform.BrowserPages
import sh.liaison.mobile.shell.TabPage
import sh.liaison.mobile.ui.AppIcons

/** tab:kernel:help: the docs index and search. */
@Serializable data object HelpRoute

/** One docs page ("" is the landing page), scrolled to [anchor]. */
@Serializable data class HelpPageRoute(val url: String, val anchor: String = "")

object HelpTags {
    const val SCREEN = "help.screen"
    const val SEARCH = "help.search"
    const val LANDING = "help.landing"
    const val LOADING = "help.loading"
    const val FAILED = "help.failed"
    const val NO_RESULTS = "help.noResults"
    const val PAGE = "help.page"
    const val PAGE_HTML = "help.page.html"
    const val PAGE_FAILED = "help.page.failed"
    const val OPEN_SITE = "help.page.openSite"
    const val WORK_ROW = "work.row.help"
    fun page(url: String) = "help.page.$url"
    fun hit(i: Int) = "help.hit.$i"
}

data class HelpState(
    val index: HelpDocsIndex? = null,
    val failed: Boolean = false,
    val query: String = "",
) {
    val hits: List<HelpSearchHit> get() = index?.takeIf { query.isNotBlank() }?.let { HelpDocs.search(it, query) }.orEmpty()
}

/** The docs of the current server, read by the core (the same client and search as iOS). */
class HelpModel(private val client: HelpDocsClient, private val scope: CoroutineScope) {
    private val _state = MutableStateFlow(HelpState())
    val state: StateFlow<HelpState> = _state.asStateFlow()

    fun load() {
        _state.update { it.copy(failed = false) }
        scope.launch {
            val index = runCatching { client.index() }.getOrNull()
            _state.update { if (index != null) it.copy(index = index) else it.copy(failed = true) }
        }
    }

    fun type(query: String) = _state.update { it.copy(query = query) }

    suspend fun page(url: String): HelpDocsPage? = runCatching { client.page(url) }.getOrNull()
}

@Composable
fun HelpScreen(state: HelpState, offline: Boolean, onType: (String) -> Unit, onOpen: (HelpTarget) -> Unit, onRetry: () -> Unit, onBack: () -> Unit) {
    TabPage(stringResource(R.string.kernel_help_title), offline, HelpTags.SCREEN, onBack = onBack) {
        Column(Modifier.fillMaxSize().imePadding()) {
            OutlinedTextField(
                value = state.query,
                onValueChange = onType,
                placeholder = { Text(stringResource(R.string.kernel_help_searchPlaceholder)) },
                leadingIcon = { Icon(AppIcons.Search, contentDescription = null) },
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(HelpTags.SEARCH),
            )
            val index = state.index
            when {
                index == null && state.failed -> ErrorState(stringResource(R.string.kernel_help_loadFailed), onRetry = onRetry, testTag = HelpTags.FAILED)
                index == null -> Box(Modifier.fillMaxSize().testTag(HelpTags.LOADING), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                state.query.isNotBlank() && state.hits.isEmpty() ->
                    EmptyState(stringResource(R.string.kernel_help_noResults, state.query.trim()), icon = AppIcons.Search, testTag = HelpTags.NO_RESULTS)
                state.query.isNotBlank() -> LazyColumn(Modifier.fillMaxSize()) {
                    items(state.hits.size) { i ->
                        val hit = state.hits[i]
                        ListRow(
                            title = hit.heading?.text ?: hit.entry.title,
                            supporting = hit.snippet ?: if (hit.heading != null) hit.entry.title else hit.entry.section,
                            onClick = { onOpen(HelpTarget(hit.entry.url, hit.heading?.id.orEmpty())) },
                            testTag = HelpTags.hit(i),
                        )
                    }
                }
                else -> LazyColumn(Modifier.fillMaxSize()) {
                    item {
                        ListRow(title = index.landing.title, onClick = { onOpen(HelpTarget("", "")) }, testTag = HelpTags.LANDING)
                    }
                    for (section in index.sections) {
                        item(key = "s:${section.title}") { SectionHeader(section.title) }
                        items(section.pages, key = { "p:${it.url}" }) { page ->
                            ListRow(title = page.title, onClick = { onOpen(HelpTarget(page.url, "")) }, testTag = HelpTags.page(page.url))
                        }
                    }
                }
            }
        }
    }
}

/**
 * One docs page (from its top: no script runs to scroll to a heading): its HTML in a WebView
 * that runs no script and keeps nothing; a docs link
 * opens the next page in the app, another link opens in the browser, and "Open in browser"
 * opens the same page on the published docs (Android only: iOS links nowhere on the product's site).
 */
@Composable
fun HelpPageScreen(model: HelpModel, origin: String, target: HelpTarget, offline: Boolean, onOpen: (HelpTarget) -> Unit, onBack: () -> Unit) {
    var page by remember(target) { mutableStateOf<HelpDocsPage?>(null) }
    var failed by remember(target) { mutableStateOf(false) }
    var attempt by remember(target) { mutableStateOf(0) }
    LaunchedEffect(target, attempt) {
        failed = false
        page = model.page(target.url)
        failed = page == null
    }
    val context = LocalContext.current
    TabPage(page?.title.orEmpty(), offline, HelpTags.PAGE, onBack = onBack, actions = {
        androidx.compose.material3.TextButton(
            onClick = { BrowserPages.open(context, HelpDocs.siteUrl(target)) },
            modifier = Modifier.testTag(HelpTags.OPEN_SITE),
        ) { Text(stringResource(R.string.kernel_help_openInBrowser)) }
    }) {
        val p = page
        when {
            p != null -> HelpHtml(HelpDocs.documentHtml(p), origin) { url ->
                val docs = docsTarget(url, origin)
                if (docs != null) onOpen(docs) else if (url.startsWith("https://") || url.startsWith("http://") || url.startsWith("mailto:")) BrowserPages.open(context, url)
            }
            failed -> ErrorState(stringResource(R.string.kernel_help_loadFailed), onRetry = { attempt++ }, testTag = HelpTags.PAGE_FAILED)
            else -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        }
    }
}

/** The docs page a tapped link names: a `/help/...` link of [origin], else null. */
fun docsTarget(url: String, origin: String): HelpTarget? {
    if (!url.startsWith("$origin/") && url != origin) return null
    return HelpDocs.targetOf(url.removePrefix(origin).ifEmpty { "/" })
}

@Composable
private fun HelpHtml(document: String, origin: String, onLink: (String) -> Unit) {
    AndroidView(
        modifier = Modifier.fillMaxSize().testTag(HelpTags.PAGE_HTML),
        factory = { context ->
            WebView(context).apply {
                settings.javaScriptEnabled = false
                settings.allowFileAccess = false
                settings.allowContentAccess = false
                settings.domStorageEnabled = false
                settings.cacheMode = WebSettings.LOAD_NO_CACHE
                settings.setGeolocationEnabled(false)
                settings.setSupportMultipleWindows(false)
                settings.saveFormData = false
                settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                setBackgroundColor(android.graphics.Color.TRANSPARENT)
                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                        val url = request.url.toString()
                        // A same-page anchor scrolls in place.
                        if (url.startsWith("$origin/#") || url.startsWith("$origin#")) return false
                        onLink(url)
                        return true
                    }
                }
                loadDataWithBaseURL("$origin/", document, "text/html", "utf-8", null)
            }
        },
    )
}

/** gate:route-not-found (web RouteNotFound): a link no page answers here. */
@Composable
fun RouteNotFoundScreen(offline: Boolean, onHome: () -> Unit, onBack: () -> Unit) {
    TabPage("", offline, NOT_FOUND, onBack = onBack) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
            EmptyState(
                title = stringResource(R.string.kernel_shellUi_routeNotFound),
                body = stringResource(R.string.kernel_shellUi_routeNotFoundDetail),
                icon = AppIcons.Search,
                actionLabel = stringResource(R.string.kernel_shellUi_routeNotFoundHome),
                onAction = onHome,
            )
        }
    }
}

const val NOT_FOUND = "route-not-found"

/** The Help screens in the shell's graph. */
fun NavGraphBuilder.helpGraph(nav: NavController, origin: String, offline: () -> Boolean) {
    composable<HelpRoute> {
        val model = rememberHelpModel(origin)
        val state by model.state.collectAsStateWithLifecycle()
        LaunchedEffect(model) { if (state.index == null) model.load() }
        HelpScreen(
            state = state, offline = offline(), onType = model::type,
            onOpen = { t -> nav.navigate(HelpPageRoute(t.url, t.anchor)) },
            onRetry = model::load, onBack = { nav.popBackStack() },
        )
    }
    composable<HelpPageRoute> { e ->
        val r = e.toRoute<HelpPageRoute>()
        HelpPageScreen(
            model = rememberHelpModel(origin), origin = origin, target = HelpTarget(r.url, r.anchor), offline = offline(),
            onOpen = { t -> nav.navigate(HelpPageRoute(t.url, t.anchor)) }, onBack = { nav.popBackStack() },
        )
    }
}

@Composable
private fun rememberHelpModel(origin: String): HelpModel {
    val scope = rememberCoroutineScope()
    return remember(origin) { HelpModel(HelpDocsClient(origin), scope) }
}
