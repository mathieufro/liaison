// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import sh.liaison.mobile.R

/**
 * The message composer's chrome: attach, a growing text field, send. No
 * logic: the caller owns the text, sending and attachments. Edge-to-edge:
 * it pads itself above the navigation bar and the keyboard by default.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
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
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainer,
        modifier = modifier.fillMaxWidth().testTag(testTag),
    ) {
        Row(
            modifier = Modifier
                .windowInsetsPadding(windowInsets)
                .padding(horizontal = 8.dp, vertical = 8.dp),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            if (onAttach != null) {
                IconButton(onClick = onAttach, modifier = Modifier.testTag(KitTags.COMPOSER_ATTACH)) {
                    Icon(LiaisonIcons.Add, contentDescription = stringResource(R.string.native_kit_attach))
                }
            }
            TextField(
                value = value,
                onValueChange = onValueChange,
                placeholder = { Text(placeholder) },
                maxLines = 6,
                shape = MaterialTheme.shapes.large,
                colors = TextFieldDefaults.colors(
                    focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                    unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                    focusedIndicatorColor = Color.Transparent,
                    unfocusedIndicatorColor = Color.Transparent,
                    disabledIndicatorColor = Color.Transparent,
                ),
                modifier = Modifier
                    .weight(1f)
                    .testTag(KitTags.COMPOSER_FIELD)
                    .semantics { contentDescription = placeholder },
            )
            FilledIconButton(
                onClick = onSend,
                enabled = sendEnabled,
                shapes = IconButtonDefaults.shapes(),
                modifier = Modifier.testTag(KitTags.COMPOSER_SEND),
            ) {
                Icon(LiaisonIcons.Send, contentDescription = stringResource(R.string.native_kit_send))
            }
        }
    }
}
