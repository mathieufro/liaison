// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.material3.Card
import androidx.compose.material3.CardColors
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CardElevation
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.semantics.SemanticsPropertyKey
import androidx.compose.ui.semantics.SemanticsPropertyReceiver
import androidx.compose.ui.semantics.semantics

/**
 * The one-container rule for cards.
 *
 * A section is a header (plain text, an optional trailing count or link) plus ONE grouped
 * container. A card is never drawn inside another card: [LiaisonCard] draws its rounded
 * container only at the outermost level, and a card composed inside one lays its content out
 * flat (the outer card is the container). This file is the only caller of the material3 card
 * composables (`CardRuleTest` holds it).
 */
val LocalInsideCard = staticCompositionLocalOf { false }

/** Whether this node drew a card's container (read by tests). */
val CardChromeKey = SemanticsPropertyKey<Boolean>("LiaisonCardChrome")
private var SemanticsPropertyReceiver.cardChrome by CardChromeKey

object CardSurface {
    /** A card draws its own container only when it is not already inside one. */
    fun drawsChrome(insideCard: Boolean): Boolean = !insideCard
}

/** A card: the material3 container outside a card, a flat column inside one. */
@Composable
fun LiaisonCard(
    modifier: Modifier = Modifier,
    shape: Shape = CardDefaults.shape,
    colors: CardColors = CardDefaults.cardColors(),
    elevation: CardElevation = CardDefaults.cardElevation(),
    border: BorderStroke? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    if (CardSurface.drawsChrome(LocalInsideCard.current)) {
        Card(modifier = modifier.semantics { cardChrome = true }, shape = shape, colors = colors, elevation = elevation, border = border) {
            CompositionLocalProvider(LocalInsideCard provides true) { content() }
        }
    } else {
        Column(modifier.semantics { cardChrome = false }, content = content)
    }
}

/** A card that opens something when tapped; flat (still tappable) inside another card. */
@Composable
fun LiaisonCard(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    shape: Shape = CardDefaults.shape,
    colors: CardColors = CardDefaults.cardColors(),
    elevation: CardElevation = CardDefaults.cardElevation(),
    border: BorderStroke? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    if (CardSurface.drawsChrome(LocalInsideCard.current)) {
        Card(
            onClick = onClick, modifier = modifier.semantics { cardChrome = true }, enabled = enabled,
            shape = shape, colors = colors, elevation = elevation, border = border,
        ) {
            CompositionLocalProvider(LocalInsideCard provides true) { content() }
        }
    } else {
        Column(modifier.semantics { cardChrome = false }.clickable(enabled = enabled, onClick = onClick), content = content)
    }
}

/** The outlined card (a hairline border on the surface), under the same rule. */
@Composable
fun LiaisonOutlinedCard(
    modifier: Modifier = Modifier,
    shape: Shape = CardDefaults.outlinedShape,
    content: @Composable ColumnScope.() -> Unit,
) = LiaisonCard(
    modifier = modifier,
    shape = shape,
    colors = CardDefaults.outlinedCardColors(),
    elevation = CardDefaults.outlinedCardElevation(),
    border = CardDefaults.outlinedCardBorder(),
    content = content,
)
