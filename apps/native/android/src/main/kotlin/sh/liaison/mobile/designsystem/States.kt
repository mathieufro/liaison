// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.toShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import sh.liaison.mobile.R

/**
 * A screen or list with nothing in it: what is missing and, when there is
 * one, the action that fills it. The glyph sits in a soft expressive shape;
 * the copy is the caller's (an invitation to act, never a mood).
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun EmptyState(
    title: String,
    modifier: Modifier = Modifier,
    body: String? = null,
    icon: ImageVector = LiaisonIcons.Inbox,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null,
    testTag: String = KitTags.EMPTY_STATE,
) {
    StateLayout(
        glyph = icon,
        glyphShape = MaterialShapes.Cookie9Sided.toShape(),
        glyphContainer = MaterialTheme.colorScheme.secondaryContainer,
        glyphColor = MaterialTheme.colorScheme.onSecondaryContainer,
        title = title,
        body = body,
        modifier = modifier.testTag(testTag),
    ) {
        if (actionLabel != null && onAction != null) {
            PrimaryButton(actionLabel, onAction, testTag = KitTags.EMPTY_STATE_ACTION)
        }
    }
}

/**
 * Something failed to load: what happened (the caller's copy says how to fix
 * it) and a retry. Only the glyph takes the error tone, on a neutral shape.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun ErrorState(
    title: String,
    modifier: Modifier = Modifier,
    body: String? = null,
    onRetry: (() -> Unit)? = null,
    testTag: String = KitTags.ERROR_STATE,
) {
    StateLayout(
        glyph = LiaisonIcons.ErrorOutline,
        glyphShape = MaterialShapes.Square.toShape(),
        glyphContainer = MaterialTheme.colorScheme.surfaceContainerHigh,
        glyphColor = MaterialTheme.colorScheme.error,
        title = title,
        body = body,
        modifier = modifier.testTag(testTag),
    ) {
        if (onRetry != null) {
            SecondaryButton(stringResource(R.string.native_kit_retry), onRetry, testTag = KitTags.ERROR_STATE_RETRY)
        }
    }
}

@Composable
private fun StateLayout(
    glyph: ImageVector,
    glyphShape: Shape,
    glyphContainer: Color,
    glyphColor: Color,
    title: String,
    body: String?,
    modifier: Modifier,
    action: @Composable () -> Unit,
) {
    Column(
        modifier = modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            Modifier.size(88.dp).background(glyphContainer, glyphShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(glyph, contentDescription = null, tint = glyphColor, modifier = Modifier.size(36.dp))
        }
        Text(
            title,
            style = MaterialTheme.typography.titleLarge,
            textAlign = TextAlign.Center,
            modifier = Modifier.widthIn(max = 480.dp).padding(top = 8.dp),
        )
        if (body != null) {
            Text(
                body,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
                modifier = Modifier.widthIn(max = 480.dp),
            )
        }
        Box(Modifier.padding(top = 8.dp)) { action() }
    }
}

/**
 * A signed-in workspace whose server does not answer while the device is online (web
 * WorkspaceUnreachable): its host and a retry. Provided once by the shell, so every
 * [OfflineBanner] says "Can't reach your workspace" instead of "offline" then.
 */
class UnreachableWorkspace(val host: String, val retry: () -> Unit)

val LocalUnreachableWorkspace = androidx.compose.runtime.staticCompositionLocalOf<UnreachableWorkspace?> { null }

/**
 * Shown above content while the device has no connection: a quiet tonal
 * strip, announced politely once by TalkBack. No red, no motion. When the
 * network is up but the workspace's server does not answer
 * ([LocalUnreachableWorkspace]), it names the host, says the person is still
 * signed in, and offers Retry.
 */
@Composable
fun OfflineBanner(
    modifier: Modifier = Modifier,
    testTag: String = KitTags.OFFLINE_BANNER,
) {
    val unreachable = LocalUnreachableWorkspace.current
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHighest,
        contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
        shape = MaterialTheme.shapes.small,
        modifier = modifier
            .fillMaxWidth()
            .testTag(testTag)
            .semantics { liveRegion = LiveRegionMode.Polite },
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(LiaisonIcons.Cloud, contentDescription = null, modifier = Modifier.size(20.dp))
            if (unreachable == null) {
                Text(stringResource(R.string.native_kit_offline), style = MaterialTheme.typography.bodyMedium)
            } else {
                Column(Modifier.weight(1f).testTag(KitTags.WORKSPACE_UNREACHABLE), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(stringResource(R.string.kernel_workspaceUnreachable_title), style = MaterialTheme.typography.titleSmall)
                    Text(
                        if (unreachable.host.isNotBlank()) stringResource(R.string.kernel_workspaceUnreachable_body, unreachable.host)
                        else stringResource(R.string.kernel_workspaceUnreachable_bodyNoHost),
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
                androidx.compose.material3.TextButton(
                    onClick = unreachable.retry,
                    modifier = Modifier.testTag(KitTags.WORKSPACE_UNREACHABLE_RETRY),
                ) { Text(stringResource(R.string.native_kit_retry)) }
            }
        }
    }
}
