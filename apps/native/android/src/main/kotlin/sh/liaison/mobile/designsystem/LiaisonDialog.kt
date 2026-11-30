// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import androidx.compose.material3.AlertDialog
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Modifier

/** True while the app lock covers the app: nothing of the workspace may show (S19, P2A-11). */
val LocalAppLocked = compositionLocalOf { false }

/**
 * The app's one dialog. A dialog is its own window and would draw above the lock, so it
 * is not shown while the app is locked; its open state stays, and it comes back once
 * unlocked. Every dialog, sheet or popup of the app goes through a wrapper like this one
 * (a source sweep test refuses a bare AlertDialog, Dialog, ModalBottomSheet or Popup).
 */
@Composable
fun LiaisonAlertDialog(
    onDismissRequest: () -> Unit,
    confirmButton: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    dismissButton: (@Composable () -> Unit)? = null,
    title: (@Composable () -> Unit)? = null,
    text: (@Composable () -> Unit)? = null,
) {
    if (LocalAppLocked.current) return
    AlertDialog(
        onDismissRequest = onDismissRequest,
        confirmButton = confirmButton,
        modifier = modifier,
        dismissButton = dismissButton,
        title = title,
        text = text,
    )
}

/** The app's bottom sheet (fully expanded at once): hidden under the app lock like [LiaisonAlertDialog]. */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun LiaisonBottomSheet(
    onDismissRequest: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit,
) {
    if (LocalAppLocked.current) return
    androidx.compose.material3.ModalBottomSheet(
        onDismissRequest = onDismissRequest,
        sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true),
        modifier = modifier,
        content = content,
    )
}

/** The app's dropdown menu: a popup window, so hidden under the app lock as well. */
@Composable
fun LiaisonDropdownMenu(
    expanded: Boolean,
    onDismissRequest: () -> Unit,
    content: @Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit,
) {
    if (LocalAppLocked.current) return
    androidx.compose.material3.DropdownMenu(expanded = expanded, onDismissRequest = onDismissRequest, content = content)
}
