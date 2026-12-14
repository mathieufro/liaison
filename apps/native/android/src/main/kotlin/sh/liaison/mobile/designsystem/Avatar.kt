// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.toShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import sh.liaison.mobile.R

enum class AvatarKind { Person, Agent }

/**
 * A person or an agent. People are circles; agents wear the expressive
 * nine-sided cookie, so "{User}'s agent" never reads as the person
 * themselves (the shape, not only the colour, tells them apart). A team conversation's author
 * column draws people as rounded squares ([roundedSquare], as Slack does); agents keep the cookie.
 * TalkBack reads the name (agents: "<name>, agent").
 * Initials are sized in dp: the avatar is a fixed-size glyph, not text.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun Avatar(
    name: String,
    modifier: Modifier = Modifier,
    kind: AvatarKind = AvatarKind.Person,
    image: Painter? = null,
    size: Dp = 40.dp,
    testTag: String = KitTags.AVATAR,
    /** What picks the colour: a user or agent id when known, else the name. */
    seed: String? = null,
    /** An agent's stored colour slot (`avatarColor`), when the read carried one. */
    agentColor: Long? = null,
    /** A person as a rounded square instead of a disc. */
    roundedSquare: Boolean = false,
) {
    val shape = when {
        kind == AvatarKind.Agent -> MaterialShapes.Cookie9Sided.toShape()
        roundedSquare -> RoundedCornerShape(size * AVATAR_SQUARE_CORNER)
        else -> CircleShape
    }
    val label = if (kind == AvatarKind.Agent) stringResource(R.string.native_kit_agentAvatarLabel, name) else name
    // The web's palettes: a person wears one of eight solid discs, an agent one of eight
    // gradients (never a person's colour); white initials on both.
    val key = seed ?: name
    val fill = if (kind == AvatarKind.Agent) {
        Modifier.background(BrandColors.agent(key, agentColor))
    } else {
        Modifier.background(BrandColors.person(key))
    }
    val content = BrandColors.onAvatar
    Box(
        modifier = modifier
            .size(size)
            .clip(shape)
            .then(fill)
            .testTag(testTag)
            .clearAndSetSemantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        if (image != null) {
            Image(image, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.size(size))
        } else {
            // Fixed glyph size: initials scale with the avatar, not the font size.
            val glyph = with(LocalDensity.current) { (size * 0.4f).toSp() }
            Text(
                initials(name),
                color = content,
                style = MaterialTheme.typography.titleMedium.copy(fontSize = glyph, lineHeight = glyph),
            )
        }
    }
}

/** A rounded-square avatar's corner, of its side (as iOS draws it). */
private const val AVATAR_SQUARE_CORNER = 0.22f

/**
 * Up to two initials: the first letter or digit of the first and last words of a display name.
 * Punctuation is never an initial ("Scheduled job (Invoicing)" is SI, not "S("), and a word with
 * no letter or digit counts for nothing.
 */
internal fun initials(name: String): String {
    val firsts = name.split(Regex("[\\s-]+")).mapNotNull { w -> w.firstOrNull { it.isLetterOrDigit() } }
    return when {
        firsts.isEmpty() -> ""
        firsts.size == 1 -> firsts[0].uppercase()
        else -> (firsts.first().toString() + firsts.last()).uppercase()
    }
}
