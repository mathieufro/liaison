// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shell

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MediumFlexibleTopAppBar
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import sh.liaison.mobile.R
import sh.liaison.mobile.app.ListState
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags

/**
 * A tab's root screen: a medium collapsing title, the offline line, the content.
 *
 * The root bar is M3 Expressive's medium flexible bar: a headline that folds into the small bar
 * as the content scrolls, so the band above the first row is short at rest and gone once scrolled.
 * A pushed page (with [onBack]) keeps the small bar.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun TabPage(
    title: String,
    offline: Boolean,
    testTag: String,
    onBack: (() -> Unit)? = null,
    actions: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit = {},
    content: @Composable () -> Unit,
) {
    val scroll = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()
    Scaffold(
        // Only the root bar collapses with the content. A pushed page's small bar has no scroll
        // behaviour, so its state never learns a height limit: wired anyway, the connection took
        // every drag for the bar and the page's list never scrolled (walk finding P8-F8, You > Apps).
        modifier = (if (onBack == null) Modifier.nestedScroll(scroll.nestedScrollConnection) else Modifier).testTag(testTag),
        topBar = {
            if (onBack == null) {
                MediumFlexibleTopAppBar(title = { Text(title) }, actions = actions, scrollBehavior = scroll)
            } else {
                TopAppBar(
                    title = { Text(title) },
                    navigationIcon = {
                        IconButton(onClick = onBack, modifier = Modifier.testTag(AppTags.BACK)) {
                            Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.kernel_back))
                        }
                    },
                    actions = actions,
                )
            }
        },
        // The shell's navigation suite already pads for the system bars it draws over.
        contentWindowInsets = androidx.compose.foundation.layout.WindowInsets(0.dp),
    ) { insets ->
        Column(Modifier.fillMaxSize().padding(insets)) {
            if (offline) OfflineBanner(Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            Box(Modifier.fillMaxSize()) { content() }
        }
    }
}

/** A list from the cache and the server: rows, its empty state, or its failure with a retry. */
@Composable
private fun <T> ListBody(
    state: ListState<T>,
    emptyTitle: String,
    failedTitle: String,
    onRetry: () -> Unit,
    row: @Composable (T) -> Unit,
    key: (T) -> String,
    header: (@Composable () -> Unit)? = null,
) {
    val items = state.items
    if (header != null) {
        // A header (Home's decision queue) scrolls with the list and shows whatever the list holds.
        LazyColumn(Modifier.fillMaxSize()) {
            item(key = "header") { header() }
            when {
                items != null && items.isNotEmpty() -> items(items, key = key) { row(it) }
                items == null && state.loading -> Unit
                state.failed && items.isNullOrEmpty() -> item(key = "failed") { ErrorState(failedTitle, onRetry = onRetry) }
                else -> item(key = "empty") { EmptyState(emptyTitle) }
            }
        }
        return
    }
    when {
        items != null && items.isNotEmpty() -> LazyColumn(Modifier.fillMaxSize()) { items(items, key = key) { row(it) } }
        items == null && state.loading -> Box(Modifier.fillMaxSize())
        state.failed && items.isNullOrEmpty() -> ErrorState(failedTitle, onRetry = onRetry)
        else -> EmptyState(emptyTitle)
    }
}

/** Work, Search and the destinations whose native screens land later: said plainly. */
@Composable
fun NotOnMobileYetScreen(
    title: String,
    offline: Boolean,
    testTag: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    onBack: (() -> Unit)? = null,
    /** Opens the item in Liaison on the web (the system browser): offered when there is one. */
    onOpenInBrowser: (() -> Unit)? = null,
) {
    TabPage(title, offline, testTag, onBack = onBack) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
            EmptyState(
                title = stringResource(R.string.native_shell_comingSoonTitle),
                body = stringResource(R.string.native_shell_comingSoonBody),
                icon = icon,
                actionLabel = onOpenInBrowser?.let { stringResource(R.string.kernel_help_openInBrowser) },
                onAction = onOpenInBrowser,
            )
        }
    }
}

/** "Now" for relative times; screenshot tests pin it so goldens do not age. */
val LocalNow = androidx.compose.runtime.staticCompositionLocalOf<java.time.Instant?> { null }

/** "Today" for the list dates; screenshot tests pin it so goldens do not age. */
val LocalToday = androidx.compose.runtime.staticCompositionLocalOf<java.time.LocalDate?> { null }

/** The zone list times are shown in; screenshot tests pin it so goldens match on any machine. */
val LocalZone = androidx.compose.runtime.staticCompositionLocalOf<java.time.ZoneId?> { null }

@Composable
internal fun displayTime(iso: String): String {
    val zone = LocalZone.current ?: java.time.ZoneId.systemDefault()
    return shortTime(iso, zone, LocalToday.current ?: java.time.LocalDate.now(zone))
}

/** A list row's time (chats, mail, tickets): see [rowTime]. "" when [iso] is not a date. */
@Composable
internal fun displayRowTime(iso: String): String {
    val zone = LocalZone.current ?: java.time.ZoneId.systemDefault()
    val now = LocalNow.current ?: LocalToday.current?.atTime(12, 0)?.atZone(zone)?.toInstant() ?: java.time.Instant.now()
    val at = parseInstant(iso, zone) ?: return ""
    return rowTime(at, zone, now.atZone(zone).toLocalDate(), androidx.compose.ui.platform.LocalConfiguration.current.locales[0])
}

/** A Home row's time, relative (P2W-2), through the shell's formatter. */
@Composable
internal fun displayRelativeTime(iso: String): String {
    val zone = LocalZone.current ?: java.time.ZoneId.systemDefault()
    val now = LocalNow.current ?: LocalToday.current?.atTime(12, 0)?.atZone(zone)?.toInstant() ?: java.time.Instant.now()
    val locale = androidx.compose.ui.platform.LocalConfiguration.current.locales[0]
    return relativeTime(iso, now, zone, locale)
}
