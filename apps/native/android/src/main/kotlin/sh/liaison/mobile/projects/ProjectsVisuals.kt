// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.projects

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.ZoneId
import sh.liaison.core.projects.CivilDay
import sh.liaison.core.projects.ProjectStatus
import sh.liaison.core.projects.TaskPriority
import sh.liaison.core.theme.BrandColours
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.BrandColors
import sh.liaison.mobile.designsystem.Pill
import sh.liaison.mobile.designsystem.isDarkScheme
import sh.liaison.mobile.designsystem.ticketPriorityColor
import sh.liaison.mobile.shell.LocalNow

/** The board's and the task's glyphs (Material Icons path data, Apache 2.0). */
internal object ProjectIcons {
    val ViewBoard = icon("ViewBoard", "M10,18h5V5h-5v13zM4,18h5V5H4v13zM16,5v13h5V5h-5z")
    val ViewList = icon("ViewList", "M3,14h4v-4H3v4zM3,19h4v-4H3v4zM3,9h4V5H3v4zM8,14h13v-4H8v4zM8,19h13v-4H8v4zM8,5v4h13V5H8z")
    val Info = icon("Info", "M11,7h2v2h-2zM11,11h2v6h-2zM12,2C6.48,2 2,6.48 2,12s4.48,10 10,10 10,-4.48 10,-10S17.52,2 12,2zM12,20c-4.41,0 -8,-3.59 -8,-8s3.59,-8 8,-8 8,3.59 8,8 -3.59,8 -8,8z")
    val Event = icon("Event", "M17,12h-5v5h5v-5zM16,1v2H8V1H6v2H5c-1.11,0 -1.99,0.9 -1.99,2L3,19c0,1.1 0.89,2 2,2h14c1.1,0 2,-0.9 2,-2V5c0,-1.1 -0.9,-2 -2,-2h-1V1h-2zM19,19H5V8h14v11z")
    val Block = icon("Block", "M12,2C6.48,2 2,6.48 2,12s4.48,10 10,10 10,-4.48 10,-10S17.52,2 12,2zM4,12c0,-4.42 3.58,-8 8,-8 1.85,0 3.55,0.63 4.9,1.69L5.69,16.9C4.63,15.55 4,13.85 4,12zM12,20c-1.85,0 -3.55,-0.63 -4.9,-1.69L18.31,7.1C19.37,8.45 20,10.15 20,12c0,4.42 -3.58,8 -8,8z")
    val CheckCircle = icon("CheckCircle", "M12,2C6.48,2 2,6.48 2,12s4.48,10 10,10 10,-4.48 10,-10S17.52,2 12,2zM10,17l-5,-5 1.41,-1.41L10,14.17l7.59,-7.59L19,8l-9,9z")
    val Check = icon("Check", "M9,16.17L4.83,12l-1.42,1.41L9,19 21,7l-1.41,-1.41z")

    private fun icon(name: String, pathData: String): ImageVector =
        ImageVector.Builder(name = name, defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f)
            .addPath(pathData = addPathNodes(pathData), fill = SolidColor(Color.Black))
            .build()
}

/** The web's project and status colours: a `#rrggbb` or one of the picker's names; null otherwise. */
internal fun projectTint(value: String?): Color? {
    if (value.isNullOrBlank()) return null
    if (value.startsWith("#")) return BrandColors.hex(value).takeIf { it != Color.Unspecified }
    return when (value) {
        "red" -> Color(0xFFDC2626)
        "orange" -> Color(0xFFEA580C)
        "yellow" -> Color(0xFFCA8A04)
        "green" -> Color(0xFF16A34A)
        "teal" -> Color(0xFF0D9488)
        "blue" -> Color(0xFF2563EB)
        "indigo" -> Color(0xFF4F46E5)
        "purple" -> Color(0xFF9333EA)
        "pink" -> Color(0xFFDB2777)
        "gray", "grey" -> Color(0xFF71717A)
        else -> null
    }
}

/** The red of a late date, an urgent priority, a blocked task (the web's danger tone). */
@Composable
internal fun dangerColor(): Color = BrandColors.hex(BrandColours.DANGER.of(isDarkScheme()))

/** Today in the device's zone (the shell's fixed clock in tests). */
@Composable
internal fun boardToday(): CivilDay {
    val d = (LocalNow.current ?: Instant.now()).atZone(ZoneId.systemDefault()).toLocalDate()
    return CivilDay(d.year, d.monthValue, d.dayOfMonth)
}

/** A due date before today on a task not done: the only due date drawn red (D33). */
internal fun isOverdue(due: String?, done: Boolean, today: CivilDay): Boolean {
    if (done) return false
    val day = due?.let(CivilDay::parse) ?: return false
    return day < today
}

/**
 * The project's colour and icon as a small rounded square: an emoji as itself, otherwise the
 * key's first letters in the project's colour. Sized in dp (a glyph, not text); decorative,
 * the project's name always sits beside it.
 */
@Composable
internal fun ProjectBadge(icon: String?, color: String?, key: String, size: Dp = 28.dp) {
    val tint = projectTint(color) ?: MaterialTheme.colorScheme.primary
    val fontSize = with(LocalDensity.current) { (size * 0.46f).toSp() }
    val emoji = icon?.takeIf { s -> s.codePoints().anyMatch { it > 0x2000 && Character.getType(it) == Character.OTHER_SYMBOL.toInt() } }
    Box(
        Modifier.size(size).background(tint.copy(alpha = 0.16f), RoundedCornerShape(size * 0.28f)).clearAndSetSemantics {},
        contentAlignment = Alignment.Center,
    ) {
        // The line height follows the glyph too: the inherited one scales with the text size and
        // would no longer fit the fixed square at large text sizes.
        Text(emoji ?: key.take(2), color = tint, fontSize = fontSize, lineHeight = fontSize, fontWeight = FontWeight.SemiBold, maxLines = 1, softWrap = false)
    }
}

/** A status's mark (Linear's status icons): done as a filled check, any other status as a dot, in its colour. */
@Composable
internal fun StatusMark(status: ProjectStatus, size: Dp = 14.dp) {
    val tint = projectTint(status.color) ?: MaterialTheme.colorScheme.onSurfaceVariant
    if (status.terminal) {
        Icon(ProjectIcons.CheckCircle, contentDescription = null, tint = tint, modifier = Modifier.size(size))
    } else {
        Box(Modifier.size(size).clearAndSetSemantics {}, contentAlignment = Alignment.Center) {
            Box(Modifier.size(size * 0.6f).background(tint, CircleShape))
        }
    }
}

/** A priority as the web's glyph (high orange, urgent red); TalkBack reads "Priority: High". */
@Composable
internal fun PriorityMark(priority: String) {
    val label = stringResource(R.string.native_projects_priorityValue, priorityText(TaskPriority.of(priority)))
    Text(
        BrandColours.TICKET_PRIORITY_GLYPH[priority] ?: "-",
        style = MaterialTheme.typography.labelLarge,
        fontWeight = FontWeight.Bold,
        color = ticketPriorityColor(priority) ?: MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.clearAndSetSemantics { contentDescription = label },
    )
}

/** A due date as a pill: neutral, red only once it is past; TalkBack says "Overdue". */
@Composable
internal fun DueChip(text: String, overdue: Boolean) {
    if (overdue) {
        val spoken = stringResource(R.string.native_projects_dueOverdue, text)
        Pill(text, tone = dangerColor(), modifier = Modifier.clearAndSetSemantics { contentDescription = spoken })
    } else {
        Pill(text)
    }
}

/**
 * A task property as a chip (Linear's issue properties): the shared pill's capsule a size up,
 * a leading mark, the value. With [onClick] it is a control TalkBack reads as "{label}, {value}".
 */
@Composable
internal fun PropertyChip(
    label: String,
    value: String,
    testTag: String,
    modifier: Modifier = Modifier,
    tone: Color? = null,
    onClick: (() -> Unit)? = null,
    leading: @Composable RowScope.() -> Unit = {},
) {
    val color = tone?.copy(alpha = 0.14f) ?: MaterialTheme.colorScheme.surfaceContainerHigh
    val content = tone ?: MaterialTheme.colorScheme.onSurface
    val tagged = modifier.semantics { contentDescription = label }.testTag(testTag)
    val inner: @Composable () -> Unit = {
        Row(
            Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            leading()
            Text(value, style = MaterialTheme.typography.labelLarge)
        }
    }
    if (onClick != null) {
        Surface(onClick = onClick, modifier = tagged, shape = CircleShape, color = color, contentColor = content, content = inner)
    } else {
        Surface(modifier = tagged, shape = CircleShape, color = color, contentColor = content, content = inner)
    }
}
