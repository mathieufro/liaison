// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import androidx.compose.material3.AlertDialog
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.window.DialogProperties

/**
 * A dialog, sheet or menu is a window of its own: the app root's `testTagsAsResourceId` does not
 * reach it, so its test tags would be invisible to UI Automator (walks, the Play pre-launch report,
 * accessibility scanners). Every wrapper below sets it again on its window's content.
 */
internal fun Modifier.windowTags(): Modifier = semantics { testTagsAsResourceId = true }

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
    /** The dialog window's own properties (a secret's dialog sets its window secure from the start). */
    properties: DialogProperties = DialogProperties(),
) {
    if (LocalAppLocked.current) return
    AlertDialog(
        onDismissRequest = onDismissRequest,
        confirmButton = confirmButton,
        modifier = modifier.windowTags(),
        dismissButton = dismissButton,
        title = title,
        text = text,
        properties = properties,
    )
}

/**
 * The app's date picker dialog: a calendar with Done and Cancel, hidden under the app lock like
 * [LiaisonAlertDialog]. [onPick] gets the chosen day as UTC midnight millis (the picker's form).
 */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun LiaisonDatePickerDialog(
    initialUtcMillis: Long?,
    confirmLabel: String,
    dismissLabel: String,
    testTag: String,
    onDismissRequest: () -> Unit,
    onPick: (Long) -> Unit,
) {
    if (LocalAppLocked.current) return
    val state = androidx.compose.material3.rememberDatePickerState(initialSelectedDateMillis = initialUtcMillis)
    androidx.compose.material3.DatePickerDialog(
        onDismissRequest = onDismissRequest,
        confirmButton = {
            androidx.compose.material3.TextButton(
                onClick = { state.selectedDateMillis?.let(onPick) ?: onDismissRequest() },
                modifier = Modifier.testTag("$testTag.confirm"),
            ) { androidx.compose.material3.Text(confirmLabel) }
        },
        dismissButton = {
            androidx.compose.material3.TextButton(onClick = onDismissRequest, modifier = Modifier.testTag("$testTag.cancel")) {
                androidx.compose.material3.Text(dismissLabel)
            }
        },
        modifier = Modifier.windowTags().testTag(testTag),
    ) { androidx.compose.material3.DatePicker(state = state) }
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
        modifier = modifier.windowTags(),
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
    androidx.compose.material3.DropdownMenu(expanded = expanded, onDismissRequest = onDismissRequest, modifier = Modifier.windowTags(), content = content)
}

/**
 * A full-screen window over the app (the image lightbox), hidden under the app lock like
 * [LiaisonAlertDialog]. Edge to edge; the content draws its own close control.
 */
@Composable
fun LiaisonFullScreenDialog(
    onDismissRequest: () -> Unit,
    content: @Composable () -> Unit,
) {
    if (LocalAppLocked.current) return
    androidx.compose.ui.window.Dialog(
        onDismissRequest = onDismissRequest,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) { androidx.compose.foundation.layout.Box(Modifier.windowTags()) { content() } }
}
