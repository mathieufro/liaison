// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shell

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LargeTopAppBar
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
import sh.liaison.mobile.app.AttentionRow
import sh.liaison.mobile.app.ListState
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags

/** A tab's root screen: a large collapsing title, the offline line, the content. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TabPage(
    title: String,
    offline: Boolean,
    testTag: String,
    onBack: (() -> Unit)? = null,
    content: @Composable () -> Unit,
) {
    val scroll = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()
    Scaffold(
        modifier = Modifier.nestedScroll(scroll.nestedScrollConnection).testTag(testTag),
        topBar = {
            if (onBack == null) {
                LargeTopAppBar(title = { Text(title) }, scrollBehavior = scroll)
            } else {
                TopAppBar(
                    title = { Text(title) },
                    navigationIcon = {
                        IconButton(onClick = onBack, modifier = Modifier.testTag(AppTags.BACK)) {
                            Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.kernel_back))
                        }
                    },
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

/** Home: the attention feed, most urgent first (order only, calm UI). */
@Composable
fun HomeScreen(
    state: ListState<AttentionRow>,
    offline: Boolean,
    onOpen: (AttentionRow) -> Unit,
    onRetry: () -> Unit,
    /** Home's decision queue, above the feed; its approvals then leave the feed (shown once). */
    decisions: (@Composable () -> Unit)? = null,
) {
    TabPage(stringResource(R.string.kernel_phoneTabHome), offline, AppTags.HOME) {
        ListBody(
            state = if (decisions == null) state else state.copy(items = state.items?.filterNot { it.destination is sh.liaison.core.routing.Destination.Approval }),
            header = decisions,
            emptyTitle = stringResource(R.string.kernel_homeStatusNothingUrgent),
            failedTitle = stringResource(R.string.native_shell_loadFailed),
            onRetry = onRetry,
            key = { it.id },
            row = { item ->
                ListRow(
                    title = item.title,
                    overline = item.app,
                    meta = displayTime(item.occurredAt),
                    onClick = { onOpen(item) },
                    testTag = AppTags.homeRow(item.id),
                )
            },
        )
    }
}

/** Work, Search and the destinations whose native screens land later: said plainly. */
@Composable
fun NotOnMobileYetScreen(title: String, offline: Boolean, testTag: String, icon: androidx.compose.ui.graphics.vector.ImageVector, onBack: (() -> Unit)? = null) {
    TabPage(title, offline, testTag, onBack = onBack) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
            EmptyState(
                title = stringResource(R.string.native_shell_comingSoonTitle),
                body = stringResource(R.string.native_shell_comingSoonBody),
                icon = icon,
            )
        }
    }
}

/** `2026-11-29T09:41:00Z` -> `09:41` today, else a short localized day (`28 Nov`); plain text, no colour. */
internal fun shortTime(iso: String, zone: java.time.ZoneId = java.time.ZoneId.systemDefault(), today: java.time.LocalDate = java.time.LocalDate.now(zone)): String {
    val instant = runCatching { java.time.Instant.parse(iso) }.getOrNull() ?: return iso.take(10)
    val at = instant.atZone(zone)
    val locale = java.util.Locale.getDefault()
    val pattern = if (at.toLocalDate() == today) "Hm" else if (at.year == today.year) "dMMM" else "dMMMy"
    val skeleton = android.text.format.DateFormat.getBestDateTimePattern(locale, pattern)
    return java.time.format.DateTimeFormatter.ofPattern(skeleton, locale).format(at)
}

/** "Today" for the list dates; screenshot tests pin it so goldens do not age. */
val LocalToday = androidx.compose.runtime.staticCompositionLocalOf<java.time.LocalDate?> { null }

/** The zone list times are shown in; screenshot tests pin it so goldens match on any machine. */
val LocalZone = androidx.compose.runtime.staticCompositionLocalOf<java.time.ZoneId?> { null }

@Composable
internal fun displayTime(iso: String): String {
    val zone = LocalZone.current ?: java.time.ZoneId.systemDefault()
    return shortTime(iso, zone, LocalToday.current ?: java.time.LocalDate.now(zone))
}
