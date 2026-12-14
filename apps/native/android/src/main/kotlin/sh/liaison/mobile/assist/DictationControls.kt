// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.assist

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size

import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import kotlinx.coroutines.launch


import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle

import sh.liaison.mobile.R
import sh.liaison.mobile.ui.P3Icons

object DictationTags {
    const val MIC = "dictation.mic"
    const val WAND = "dictation.wand"
    const val RECORDER = "dictation.recorder"
    const val DISCARD = "dictation.discard"
    const val STOP = "dictation.stop"
    const val TIMER = "dictation.timer"
    const val ERROR = "dictation.error"
    const val DISMISS = "dictation.dismiss"
    const val OPEN_SETTINGS = "dictation.openSettings"
    const val TRANSCRIBING = "dictation.transcribing"
    const val WAND_FAILED = "dictation.wandFailed"
}

/**
 * What a composer's assist draws, split for the one composer box (D34 addendum): [buttons]
 * (the wand while there is text, the mic) sit inside the box at its trailing edge, beside
 * Send; while a take runs ([replacesBox]) [line] (the recorder, transcribing, the error)
 * takes the box's place in the same box chrome; [note] (the wand failed) sits above the box.
 */
class AssistUi(
    val replacesBox: Boolean,
    val buttons: @Composable () -> Unit,
    val line: @Composable () -> Unit,
    val note: (@Composable () -> Unit)?,
)

/**
 * The composer's assist controls (charter ui:dictation-magic-wand): the magic wand and,
 * when the server offers dictation, the mic. The first mic tap asks for RECORD_AUDIO at
 * that moment; the take is dropped when the screen leaves or the app goes to the
 * background. [onInsert] gets the text for the caret held when the take began.
 * [showWand] false hides the wand (a composer shows it only while there is text).
 */
@Composable
fun rememberAssistUi(
    dictation: DictationController?,
    dictationAvailable: Boolean,
    onInsert: (String) -> Unit,
    onWand: (() -> Unit)?,
    wandBusy: Boolean = false,
    wandFailed: Boolean = false,
    onOpenSettings: () -> Unit,
    /** The take is about to start: the caller holds the caret the text goes to. */
    onStart: () -> Unit = {},
    showWand: Boolean = true,
): AssistUi {
    val context = LocalContext.current
    val state = dictation?.state?.collectAsStateWithLifecycle()?.value ?: DictationState.Idle
    val capped = dictation?.capped?.collectAsStateWithLifecycle()?.value ?: false
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) {
            onStart()
            dictation?.start(onInsert)
        } else {
            dictation?.permissionDenied()
        }
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(dictation, lifecycle) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_STOP) dictation?.discard() }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            dictation?.discard()
        }
    }
    val buttons: @Composable () -> Unit = {
        if (onWand != null && showWand) {
            IconButton(onClick = onWand, enabled = !wandBusy, modifier = Modifier.testTag(DictationTags.WAND)) {
                Icon(P3Icons.Wand, contentDescription = stringResource(R.string.kernel_magicWand), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (dictation != null && dictationAvailable) {
            IconButton(
                onClick = {
                    if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        onStart()
                        dictation.start(onInsert)
                    } else {
                        dictation.requesting()
                        permission.launch(Manifest.permission.RECORD_AUDIO)
                    }
                },
                modifier = Modifier.testTag(DictationTags.MIC),
            ) { Icon(P3Icons.Mic, contentDescription = stringResource(R.string.kernel_dictation_start), tint = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
    }
    val line: @Composable () -> Unit = {
        when (state) {
            is DictationState.Recording -> RecorderLine(state.elapsedMs, state.levels, onDiscard = { dictation?.discard() }, onStop = { dictation?.stop() })
            is DictationState.Transcribing -> Row(Modifier.padding(horizontal = 12.dp, vertical = 8.dp).testTag(DictationTags.TRANSCRIBING), verticalAlignment = Alignment.CenterVertically) {
                Waveform(state.levels, Modifier.weight(1f).height(28.dp))
                Text(
                    if (capped) stringResource(R.string.kernel_dictation_autoStopped) else stringResource(R.string.kernel_dictation_transcribing),
                    modifier = Modifier.padding(start = 12.dp),
                )
            }
            is DictationState.Failed -> ErrorLine(state.error, onDismiss = { dictation?.dismiss() }, onOpenSettings = onOpenSettings)
            DictationState.Requesting -> Text(stringResource(R.string.kernel_dictation_requesting), modifier = Modifier.padding(horizontal = 12.dp, vertical = 12.dp))
            DictationState.Idle -> Unit
        }
    }
    val note: (@Composable () -> Unit)? = if (wandFailed) {
        {
            Text(
                stringResource(R.string.kernel_magicWandFailed),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.testTag(DictationTags.WAND_FAILED),
            )
        }
    } else {
        null
    }
    return AssistUi(replacesBox = state != DictationState.Idle, buttons = buttons, line = line, note = note)
}

/** The assist controls as one block (a form field, not the composer box: the bug report). */
@Composable
fun AssistControls(
    dictation: DictationController?,
    dictationAvailable: Boolean,
    onInsert: (String) -> Unit,
    onWand: (() -> Unit)?,
    wandBusy: Boolean = false,
    wandFailed: Boolean = false,
    onOpenSettings: () -> Unit,
    modifier: Modifier = Modifier,
    /** The take is about to start: the caller holds the caret the text goes to. */
    onStart: () -> Unit = {},
) {
    val ui = rememberAssistUi(dictation, dictationAvailable, onInsert, onWand, wandBusy, wandFailed, onOpenSettings, onStart)
    Column(modifier) {
        if (ui.replacesBox) {
            ui.line()
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                ui.buttons()
                ui.note?.invoke()
            }
        }
    }
}

/** While recording: Discard, the red dot with the timer, the live waveform, Stop and insert. */
@Composable
fun RecorderLine(elapsedMs: Long, levels: List<Float>, onDiscard: () -> Unit, onStop: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp).testTag(DictationTags.RECORDER), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = onDiscard, modifier = Modifier.testTag(DictationTags.DISCARD)) {
            Icon(P3Icons.Delete, contentDescription = stringResource(R.string.kernel_dictation_discard))
        }
        Icon(P3Icons.Dot, contentDescription = null, tint = MaterialTheme.colorScheme.error, modifier = Modifier.size(12.dp))
        val seconds = elapsedMs / 1000
        Text(android.text.format.DateUtils.formatElapsedTime(seconds), modifier = Modifier.padding(horizontal = 8.dp).testTag(DictationTags.TIMER), style = MaterialTheme.typography.labelLarge)
        Waveform(levels, Modifier.weight(1f).height(28.dp))
        TextButton(onClick = onStop, modifier = Modifier.testTag(DictationTags.STOP)) { Text(stringResource(R.string.kernel_dictation_stop)) }
    }
}

@Composable
private fun Waveform(levels: List<Float>, modifier: Modifier) {
    val color = MaterialTheme.colorScheme.onSurfaceVariant
    Canvas(modifier) {
        val n = DictationController.WAVE_POINTS
        val step = size.width / n
        val mid = size.height / 2
        levels.takeLast(n).forEachIndexed { i, l ->
            val h = (l.coerceIn(0.04f, 1f)) * size.height / 2
            val x = i * step + step / 2
            drawLine(color, Offset(x, mid - h), Offset(x, mid + h), strokeWidth = step * 0.5f)
        }
    }
}

@Composable
private fun ErrorLine(error: DictationError, onDismiss: () -> Unit, onOpenSettings: () -> Unit) {
    val text = when (error) {
        is DictationError.Server -> error.message
        DictationError.NoSpeech -> stringResource(R.string.kernel_dictation_errors_noSpeech)
        DictationError.Network -> stringResource(R.string.kernel_dictation_errors_network)
        DictationError.RateLimited -> stringResource(R.string.kernel_dictation_errors_rateLimited)
        DictationError.Permission -> stringResource(R.string.kernel_dictation_errors_permission_android)
        DictationError.NoDevice -> stringResource(R.string.kernel_dictation_errors_noDevice)
        DictationError.MicLost -> stringResource(R.string.native_dictation_micLost)
        DictationError.Failed -> stringResource(R.string.kernel_dictation_errors_failed)
    }
    Column(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        Text(text, modifier = Modifier.testTag(DictationTags.ERROR), style = MaterialTheme.typography.bodyMedium)
        Row {
            if (error == DictationError.Permission) {
                TextButton(onClick = onOpenSettings, modifier = Modifier.testTag(DictationTags.OPEN_SETTINGS)) { Text(stringResource(R.string.native_settings_openSystemSettings)) }
            }
            TextButton(onClick = onDismiss, modifier = Modifier.testTag(DictationTags.DISMISS)) { Text(stringResource(R.string.kernel_dictation_dismiss)) }
        }
    }
}


/**
 * Dictation and the magic wand for a composer bound to a [TextFieldValue]: the take lands
 * at the caret held when it began, the wand fixes the selection, else the whole text.
 */
@Composable
fun ComposerAssist(
    workspace: sh.liaison.mobile.app.WorkspaceModel,
    value: androidx.compose.ui.text.input.TextFieldValue,
    onValue: (androidx.compose.ui.text.input.TextFieldValue) -> Unit,
): AssistUi {
    val context = LocalContext.current
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    val available = workspace.dictationAvailable.collectAsStateWithLifecycle().value
    androidx.compose.runtime.LaunchedEffect(workspace) { workspace.loadAssist() }
    val dictation = androidx.compose.runtime.remember(workspace) {
        DictationController(workspace.connection.api, scope, { AndroidAudioCapture(context) }, java.io.File(context.cacheDir, "dictation"))
    }
    val proofreader = androidx.compose.runtime.remember(workspace) { Proofreader(workspace.connection.api) }
    val current = androidx.compose.runtime.rememberUpdatedState(value)
    var busy by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(false) }
    var failed by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(false) }
    val caret = androidx.compose.runtime.remember { androidx.compose.runtime.mutableIntStateOf(0) }
    val heldText = androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf("") }
    return rememberAssistUi(
        dictation = dictation,
        dictationAvailable = available,
        onInsert = { text -> onValue(DictationInsert.into(current.value, caret.intValue, heldText.value, text)) },
        onWand = {
            if (!busy) {
                busy = true
                failed = false
                val v = current.value
                scope.launch {
                    try {
                        proofreader.proofread(v.text, v.selection.start, v.selection.end)?.let { fix ->
                            // Applied to the field as it is now: text typed meanwhile is kept, an
                            // edit inside the region refuses the fix (and says so).
                            val out = Proofreader.applyToField(current.value, fix)
                            if (out != null) onValue(out) else failed = true
                        }
                    } catch (_: Proofreader.ProofreadFailed) {
                        failed = true
                    } finally {
                        busy = false
                    }
                }
            }
        },
        wandBusy = busy,
        wandFailed = failed,
        onOpenSettings = {
            context.startActivity(
                android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.fromParts("package", context.packageName, null))
                    .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK),
            )
        },
        onStart = {
            caret.intValue = current.value.selection.start
            heldText.value = current.value.text
        },
        showWand = value.text.isNotBlank(),
    )
}
