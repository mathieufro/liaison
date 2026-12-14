// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import sh.liaison.mobile.R

/** The lines a composer field grows to before it scrolls. */
const val COMPOSER_MAX_LINES = 6

/** The composer box's tag: the enclosed container that holds the field and its buttons. */
const val COMPOSER_BOX_SUFFIX = ".box"

/**
 * The one composer look (D34 addendum): a single rounded box, a subtle fill and hairline that
 * read in light and dark, holding the growing field with the attach action at its leading edge
 * and the screen's extras (emoji, dictation) and the send button at its trailing edge, send a
 * filled accent circle enabled only with something to send. The box carries no logic: the
 * screen owns the text, sending and attachments, and supplies its field through [field] (a
 * [ComposerTextField] in every screen). Where the width leaves the field too little room (a
 * narrow window at a large font), the field takes its own row above the buttons.
 */
@Composable
fun ComposerBox(
    canSend: Boolean,
    onSend: () -> Unit,
    sendDescription: String,
    modifier: Modifier = Modifier,
    sendTag: String = KitTags.COMPOSER_SEND,
    leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable RowScope.() -> Unit)? = null,
    /** Drawn in the box's place, in its chrome (a dictation take: the recorder line). */
    replacement: (@Composable () -> Unit)? = null,
    field: @Composable (Modifier) -> Unit,
) {
    ComposerBoxChrome(modifier) {
        if (replacement != null) {
            Box(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 8.dp, vertical = 4.dp), contentAlignment = Alignment.CenterStart) { replacement() }
        } else {
            val send: @Composable () -> Unit = {
                FilledIconButton(
                    onClick = onSend,
                    enabled = canSend,
                    shape = CircleShape,
                    modifier = Modifier.padding(4.dp).size(40.dp).testTag(sendTag),
                ) {
                    Icon(LiaisonIcons.Send, contentDescription = sendDescription, modifier = Modifier.size(20.dp))
                }
            }
            val fieldArea: @Composable () -> Unit = {
                Box(Modifier.heightIn(min = 48.dp).padding(horizontal = 8.dp, vertical = 12.dp), contentAlignment = Alignment.CenterStart) {
                    field(Modifier.fillMaxWidth())
                }
            }
            val fontScale = androidx.compose.ui.platform.LocalDensity.current.fontScale.coerceAtLeast(1f)
            // One layout, the field always in the same slot: when the buttons change (the wand
            // appears with the first character) or the field takes its own row (a large font in
            // a narrow window), the field is moved, never rebuilt, so it keeps focus and the
            // keyboard stays up.
            Layout(
                contents = listOf(
                    { if (leading != null) leading() },
                    fieldArea,
                    { Row(verticalAlignment = Alignment.CenterVertically) { trailing?.invoke(this) } },
                    send,
                ),
                modifier = Modifier.padding(horizontal = 4.dp, vertical = 4.dp),
            ) { (leadingM, fieldM, trailingM, sendM), constraints ->
                val width = constraints.maxWidth
                val loose = constraints.copy(minWidth = 0, minHeight = 0)
                val lead = leadingM.firstOrNull()?.measure(loose)
                val trail = trailingM.first().measure(loose)
                val snd = sendM.first().measure(loose)
                val buttonsWidth = (lead?.width ?: 0) + trail.width + snd.width
                // The field needs room for a few words beside the buttons, more as the font grows.
                val stacked = width - buttonsWidth < (MinFieldWidth * fontScale).roundToPx()
                val fieldWidth = if (stacked) width else width - buttonsWidth
                val fld = fieldM.first().measure(loose.copy(minWidth = fieldWidth, maxWidth = fieldWidth))
                val buttonsHeight = maxOf(lead?.height ?: 0, trail.height, snd.height)
                if (!stacked) {
                    val height = maxOf(fld.height, buttonsHeight)
                    layout(width, height) {
                        var x = 0
                        lead?.let { it.placeRelative(x, height - it.height); x += it.width }
                        fld.placeRelative(x, height - fld.height); x += fld.width
                        trail.placeRelative(x, height - trail.height - (buttonsHeight - trail.height) / 2)
                        snd.placeRelative(width - snd.width, height - snd.height)
                    }
                } else {
                    val height = fld.height + buttonsHeight
                    layout(width, height) {
                        fld.placeRelative(0, 0)
                        val row = fld.height
                        lead?.let { it.placeRelative(0, row + (buttonsHeight - it.height) / 2) }
                        trail.placeRelative(width - snd.width - trail.width, row + (buttonsHeight - trail.height) / 2)
                        snd.placeRelative(width - snd.width, row + (buttonsHeight - snd.height) / 2)
                    }
                }
            }
        }
    }
}

/** The composer box's chrome: the large rounded shape, the subtle fill and hairline. */
@Composable
fun ComposerBoxChrome(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Surface(
        shape = RoundedCornerShape(ComposerBoxRadius),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier.fillMaxWidth(),
    ) { content() }
}

private val ComposerBoxRadius: Dp = 26.dp
private val MinFieldWidth: Dp = 120.dp

/**
 * The composer's text field: no container or indicator of its own (the box is the container),
 * the placeholder while empty, growing to [COMPOSER_MAX_LINES] lines and then scrolling.
 */
@Composable
fun ComposerTextField(
    value: TextFieldValue,
    onValueChange: (TextFieldValue) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    testTag: String = KitTags.COMPOSER_FIELD,
    enabled: Boolean = true,
    visualTransformation: VisualTransformation = VisualTransformation.None,
) {
    val style = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface)
    BasicTextField(
        value = value,
        onValueChange = onValueChange,
        enabled = enabled,
        textStyle = style,
        maxLines = COMPOSER_MAX_LINES,
        visualTransformation = visualTransformation,
        cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
        modifier = modifier.testTag(testTag).semantics { contentDescription = placeholder },
        decorationBox = { inner ->
            Box(contentAlignment = Alignment.CenterStart) {
                if (value.text.isEmpty()) {
                    Text(placeholder, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                inner()
            }
        },
    )
}

/** [ComposerTextField] for a plain string. */
@Composable
fun ComposerTextField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    testTag: String = KitTags.COMPOSER_FIELD,
    enabled: Boolean = true,
) {
    val style = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface)
    BasicTextField(
        value = value,
        onValueChange = onValueChange,
        enabled = enabled,
        textStyle = style,
        maxLines = COMPOSER_MAX_LINES,
        cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
        modifier = modifier.testTag(testTag).semantics { contentDescription = placeholder },
        decorationBox = { inner ->
            Box(contentAlignment = Alignment.CenterStart) {
                if (value.isEmpty()) {
                    Text(placeholder, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                inner()
            }
        },
    )
}

/**
 * The strip a screen's composer sits in at the foot of a conversation: the screen's own
 * background, padded above the navigation bar and the keyboard (edge to edge: no tab bar
 * under a conversation on a phone, D34), with the screen's lines (mentions, status, quote,
 * pending files) above the box.
 */
@Composable
fun ComposerDock(
    modifier: Modifier = Modifier,
    windowInsets: WindowInsets = WindowInsets.navigationBars.union(WindowInsets.ime),
    content: @Composable () -> Unit,
) {
    Surface(color = MaterialTheme.colorScheme.surface, modifier = modifier.fillMaxWidth()) {
        Column(
            Modifier.windowInsetsPadding(windowInsets).padding(start = 12.dp, end = 12.dp, top = 6.dp, bottom = 8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) { content() }
    }
}

/**
 * The kit's composer: attach, a growing field, send, in the one enclosed box. No logic: the
 * caller owns the text, sending and attachments. Edge-to-edge: it pads itself above the
 * navigation bar and the keyboard by default.
 */
@Composable
fun Composer(
    value: String,
    onValueChange: (String) -> Unit,
    onSend: () -> Unit,
    modifier: Modifier = Modifier,
    onAttach: (() -> Unit)? = null,
    sendEnabled: Boolean = value.isNotBlank(),
    windowInsets: WindowInsets = WindowInsets.navigationBars.union(WindowInsets.ime),
    testTag: String = KitTags.COMPOSER,
) {
    val placeholder = stringResource(R.string.native_kit_composerPlaceholder)
    ComposerDock(modifier.testTag(testTag), windowInsets) {
        ComposerBox(
            canSend = sendEnabled,
            onSend = onSend,
            sendDescription = stringResource(R.string.native_kit_send),
            modifier = Modifier.testTag(testTag + COMPOSER_BOX_SUFFIX),
            leading = onAttach?.let { attach ->
                {
                    IconButton(onClick = attach, modifier = Modifier.testTag(KitTags.COMPOSER_ATTACH)) {
                        Icon(LiaisonIcons.Add, contentDescription = stringResource(R.string.native_kit_attach))
                    }
                }
            },
        ) { m -> ComposerTextField(value, onValueChange, placeholder, m) }
    }
}
