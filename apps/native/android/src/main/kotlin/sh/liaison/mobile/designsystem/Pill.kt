// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp

/**
 * The one pill (status, SLA, category, label, mail tag), like Linear's labels and the iOS
 * `Pill`: a full capsule, label size, medium weight. Neutral by default; a [tone] tints the
 * fill (a light wash) and the word, a [dot] leads with the status colour, a [glyph] with the
 * priority mark. The word always stays, so colour is never the only cue.
 */
@Composable
fun Pill(
    label: String,
    modifier: Modifier = Modifier,
    style: TextStyle = MaterialTheme.typography.labelMedium,
    dot: Color? = null,
    tone: Color? = null,
    glyph: String? = null,
) {
    Surface(
        modifier = modifier,
        color = tone?.copy(alpha = 0.14f) ?: MaterialTheme.colorScheme.surfaceContainerHigh,
        contentColor = tone ?: MaterialTheme.colorScheme.onSurfaceVariant,
        shape = CircleShape,
    ) {
        Row(
            Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            if (dot != null) Box(Modifier.size(7.dp).background(dot, CircleShape))
            // The glyph is its own text, hidden from TalkBack: the word is what is read and found.
            if (glyph != null) Text(glyph, style = style, modifier = Modifier.clearAndSetSemantics {})
            Text(label, style = style)
        }
    }
}
