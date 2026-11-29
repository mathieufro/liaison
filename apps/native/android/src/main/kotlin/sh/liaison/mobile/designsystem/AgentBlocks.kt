// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import sh.liaison.mobile.R

enum class ToolCallStatus { Running, Succeeded, Failed }

/**
 * One tool call of an agent turn: the tool, its status, and on demand the
 * input and result. Collapsed by default; the caller owns `expanded` so it
 * survives list recycling. Running shows the expressive loading indicator;
 * failure is a word in the error tone, never a red card.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun ToolCallCard(
    toolName: String,
    status: ToolCallStatus,
    expanded: Boolean,
    onExpandedChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    input: String? = null,
    result: String? = null,
    testTag: String = KitTags.TOOL_CALL_CARD,
) {
    val statusLabel = when (status) {
        ToolCallStatus.Running -> stringResource(R.string.native_kit_toolRunning)
        ToolCallStatus.Succeeded -> stringResource(R.string.native_kit_toolSucceeded)
        ToolCallStatus.Failed -> stringResource(R.string.native_kit_toolFailed)
    }
    val statusColor = when (status) {
        ToolCallStatus.Failed -> MaterialTheme.colorScheme.error
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }
    val hasDetails = input != null || result != null
    OutlinedCard(modifier = modifier.fillMaxWidth().testTag(testTag), shape = MaterialTheme.shapes.medium) {
        DisclosureHeader(
            expanded = expanded,
            onExpandedChange = onExpandedChange,
            enabled = hasDetails,
            toggleTag = KitTags.TOOL_CALL_TOGGLE,
            leading = {
                when (status) {
                    ToolCallStatus.Running -> LoadingIndicator(Modifier.size(24.dp))
                    else -> Icon(
                        LiaisonIcons.Build,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(20.dp),
                    )
                }
            },
        ) {
            Text(toolName, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
            Text(statusLabel, style = MaterialTheme.typography.labelMedium, color = statusColor)
        }
        AnimatedVisibility(
            visible = expanded && hasDetails,
            enter = expandVertically(MaterialTheme.motionScheme.defaultSpatialSpec()) +
                fadeIn(MaterialTheme.motionScheme.defaultEffectsSpec()),
            exit = shrinkVertically(MaterialTheme.motionScheme.fastSpatialSpec()) +
                fadeOut(MaterialTheme.motionScheme.fastEffectsSpec()),
        ) {
            Column(
                Modifier.padding(start = 16.dp, end = 16.dp, bottom = 16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (input != null) DetailBlock(stringResource(R.string.native_kit_toolInput), input)
                if (result != null) DetailBlock(stringResource(R.string.native_kit_toolResult), result)
            }
        }
    }
}

/**
 * The model's reasoning for a turn. While the model thinks: the expressive
 * loading indicator and "Thinking"; after: "Reasoning", collapsed, with the
 * text one tap away. The text is quiet (variant tone), it is not the answer.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun ThinkingBlock(
    text: String,
    active: Boolean,
    expanded: Boolean,
    onExpandedChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    testTag: String = KitTags.THINKING_BLOCK,
) {
    Column(
        modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceContainerLow, MaterialTheme.shapes.medium)
            .testTag(testTag),
    ) {
        DisclosureHeader(
            expanded = expanded,
            onExpandedChange = onExpandedChange,
            enabled = text.isNotEmpty(),
            toggleTag = KitTags.THINKING_TOGGLE,
            leading = {
                if (active) {
                    LoadingIndicator(Modifier.size(24.dp))
                } else {
                    Box(
                        Modifier
                            .size(10.dp)
                            .background(MaterialTheme.colorScheme.outline, MaterialTheme.shapes.extraSmall),
                    )
                }
            },
        ) {
            Text(
                stringResource(if (active) R.string.native_kit_thinking else R.string.native_kit_reasoning),
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        AnimatedVisibility(
            visible = expanded && text.isNotEmpty(),
            enter = expandVertically(MaterialTheme.motionScheme.defaultSpatialSpec()) +
                fadeIn(MaterialTheme.motionScheme.defaultEffectsSpec()),
            exit = shrinkVertically(MaterialTheme.motionScheme.fastSpatialSpec()) +
                fadeOut(MaterialTheme.motionScheme.fastEffectsSpec()),
        ) {
            Text(
                text,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 16.dp),
            )
        }
    }
}

/**
 * The tappable header row shared by the tool-call card and the thinking
 * block: a toggle (Role.Button) whose state TalkBack reads as
 * "Show details" / "Hide details".
 */
@Composable
private fun DisclosureHeader(
    expanded: Boolean,
    onExpandedChange: (Boolean) -> Unit,
    enabled: Boolean,
    toggleTag: String,
    leading: @Composable () -> Unit,
    content: @Composable () -> Unit,
) {
    val action = stringResource(if (expanded) R.string.native_kit_hideDetails else R.string.native_kit_showDetails)
    val toggle = if (enabled) {
        Modifier
            .toggleable(value = expanded, role = Role.Button, onValueChange = onExpandedChange)
            .testTag(toggleTag)
            .semantics { stateDescription = action }
    } else {
        Modifier
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .then(toggle)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) { leading() }
        Column(Modifier.weight(1f)) { content() }
        if (enabled) {
            Icon(
                LiaisonIcons.ExpandMore,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.rotate(if (expanded) 180f else 0f).semantics { contentDescription = action },
            )
        }
    }
}

@Composable
private fun DetailBlock(label: String, body: String) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(
            body,
            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
            modifier = Modifier
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.surfaceContainer, MaterialTheme.shapes.small)
                .padding(12.dp),
        )
    }
}
