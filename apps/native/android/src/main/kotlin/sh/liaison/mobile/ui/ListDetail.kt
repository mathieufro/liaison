// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.adaptive.ExperimentalMaterial3AdaptiveApi
import androidx.compose.material3.adaptive.layout.AnimatedPane
import androidx.compose.material3.adaptive.layout.ListDetailPaneScaffold
import androidx.compose.material3.adaptive.layout.ListDetailPaneScaffoldRole
import androidx.compose.material3.adaptive.layout.PaneAdaptedValue
import androidx.compose.material3.adaptive.layout.ThreePaneScaffoldDestinationItem
import androidx.compose.material3.adaptive.navigation.rememberListDetailPaneScaffoldNavigator
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusTarget
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.EmptyState

/** Test tag of the "Choose an item" pane a wide window shows until a row is open. */
const val LIST_DETAIL_PICK: String = "listDetail.pick"

/**
 * A list and the open item: side by side on wide windows (tablets, unfolded foldables;
 * [empty] until one is open), one at a time on phones, where the list's route and the
 * item's route stack as before. [detail] gets whether the list shows beside it (then the
 * item needs no back of its own). The routes stay the source of truth: the list route
 * passes `selected = null`, the item route its id.
 */
@OptIn(ExperimentalMaterial3AdaptiveApi::class)
@Composable
fun ListDetail(
    selected: String?,
    list: @Composable () -> Unit,
    empty: @Composable () -> Unit = { PickItem() },
    detail: @Composable (listBeside: Boolean) -> Unit,
) {
    val history = listOfNotNull(
        ThreePaneScaffoldDestinationItem<String>(ListDetailPaneScaffoldRole.List),
        selected?.let { ThreePaneScaffoldDestinationItem(ListDetailPaneScaffoldRole.Detail, it) },
    )
    val navigator = rememberListDetailPaneScaffoldNavigator(initialDestinationHistory = history)
    val listShown = navigator.scaffoldValue[ListDetailPaneScaffoldRole.List] == PaneAdaptedValue.Expanded
    ListDetailPaneScaffold(
        directive = navigator.scaffoldDirective,
        value = navigator.scaffoldValue,
        listPane = { AnimatedPane { PaneFocus { list() } } },
        detailPane = { AnimatedPane { PaneFocus { if (selected != null) detail(listShown) else empty() } } },
    )
}

/**
 * The pane itself takes the focus the scaffold gives the current pane when it opens: the
 * scaffold requests focus on the pane, which Compose passes to the pane's first focusable
 * child, a search field or a composer, and that raised the keyboard on every list screen
 * (S20 F123). With this focus target first, a hardware keyboard still starts in the pane.
 */
@Composable
private fun PaneFocus(content: @Composable () -> Unit) {
    Box(Modifier.fillMaxSize().focusTarget()) { content() }
}

/** The detail pane before anything is open: "Choose an item". */
@Composable
fun PickItem() {
    Box(Modifier.fillMaxSize().testTag(LIST_DETAIL_PICK), contentAlignment = Alignment.Center) {
        EmptyState(stringResource(R.string.native_shell_splitHomeTitle))
    }
}
