// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Badge
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import sh.liaison.mobile.R

/**
 * One row of a list (a thread, a ticket, a mail, a setting). Every line wraps:
 * at font scale 2.0 a long subject takes more lines, never an ellipsis.
 * Unread is a weight change and a small accent dot; a count is a quiet badge.
 * Urgency is the caller's sort order, never a colour here.
 */
@Composable
fun ListRow(
    title: String,
    modifier: Modifier = Modifier,
    supporting: String? = null,
    overline: String? = null,
    meta: String? = null,
    unread: Boolean = false,
    badgeCount: Int = 0,
    leading: (@Composable () -> Unit)? = null,
    onClick: (() -> Unit)? = null,
    testTag: String = KitTags.LIST_ROW,
) {
    val clickModifier = if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier
    ListItem(
        modifier = modifier.fillMaxWidth().then(clickModifier).testTag(testTag),
        overlineContent = overline?.let { { Text(it) } },
        headlineContent = {
            Text(
                title,
                fontWeight = if (unread) FontWeight.SemiBold else FontWeight.Normal,
            )
        },
        supportingContent = supporting?.let { { Text(it) } },
        leadingContent = leading,
        trailingContent = if (meta != null || unread || badgeCount > 0) {
            { RowTrailing(meta, unread, badgeCount) }
        } else {
            null
        },
        colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surface),
    )
}

@Composable
private fun RowTrailing(meta: String?, unread: Boolean, badgeCount: Int) {
    androidx.compose.foundation.layout.Column(
        horizontalAlignment = androidx.compose.ui.Alignment.End,
    ) {
        if (meta != null) {
            Text(meta, style = MaterialTheme.typography.labelMedium)
        }
        if (badgeCount > 0) {
            val label = pluralStringResource(R.plurals.native_kit_badgeCount, badgeCount, badgeCount)
            Badge(
                containerColor = MaterialTheme.colorScheme.secondaryContainer,
                contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                modifier = Modifier
                    .padding(top = 4.dp)
                    .testTag(KitTags.LIST_ROW_BADGE)
                    .semantics { contentDescription = label },
            ) { Text(badgeCount.toString()) }
        } else if (unread) {
            val label = stringResource(R.string.native_kit_unread)
            Box(
                Modifier
                    .padding(top = 6.dp)
                    .size(10.dp)
                    .background(MaterialTheme.colorScheme.primary, CircleShape)
                    .testTag(KitTags.LIST_ROW_UNREAD)
                    .semantics { contentDescription = label },
            )
        }
    }
}

/** The heading above a group of rows; a TalkBack heading so it can be jumped to. */
@Composable
fun SectionHeader(
    text: String,
    modifier: Modifier = Modifier,
    testTag: String = KitTags.SECTION_HEADER,
) {
    Text(
        text,
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.primary,
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 16.dp, end = 16.dp, top = 20.dp, bottom = 8.dp)
            .testTag(testTag)
            .semantics { heading() },
    )
}
