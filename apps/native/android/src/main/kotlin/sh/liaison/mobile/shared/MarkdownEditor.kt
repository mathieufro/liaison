// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shared

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import sh.liaison.core.markdown.BlockKind
import sh.liaison.core.markdown.EditorBlock
import sh.liaison.core.markdown.EditorFocus
import sh.liaison.core.markdown.EditorSuggest
import sh.liaison.core.markdown.InlineTokens
import sh.liaison.core.markdown.MarkdownDocument
import sh.liaison.core.markdown.SlashKey
import sh.liaison.core.markdown.SlashMenu
import sh.liaison.core.markdown.SuggestQuery
import sh.liaison.core.markdown.SuggestTrigger
import sh.liaison.core.markdown.TokenDisplay
import sh.liaison.mobile.R

/** A row of the `@` / `[[` suggestion list: a person (or agent) to mention, or a page to link. */
data class Suggestion(val kind: Kind, val id: String, val label: String, val detail: String? = null) {
    enum class Kind { PERSON, PAGE }
}

/**
 * The page editor's state (web `PageTextEditor`): the document as blocks tied to their
 * source, or the whole text in source mode. A body the editor cannot tie to blocks opens in
 * source mode, as the web's does. [markdown] is what a save sends; untouched, it is the
 * text the page was opened with, byte for byte.
 */
@Stable
class MarkdownEditorState(initial: String) {
    var doc by mutableStateOf(MarkdownDocument.open(initial).editable())
        private set
    var sourceMode by mutableStateOf(doc.opensInSource)
        private set
    var sourceText by mutableStateOf(initial)
        private set

    /** Where the caret goes next (after Enter, a slash conversion, a pick). */
    var focus by mutableStateOf<EditorFocus?>(null)

    /** The trigger typed in the focused piece, if any. */
    var suggest by mutableStateOf<Pair<EditorFocus, SuggestQuery>?>(null)
        internal set

    /** True when going back to formatting failed: the text holds what the blocks cannot keep. */
    var stuckInSource by mutableStateOf(doc.opensInSource)
        private set

    fun markdown(): String = if (sourceMode) sourceText else doc.markdown()

    fun update(next: MarkdownDocument) {
        doc = next
    }

    fun setSource(text: String) {
        sourceText = text
    }

    /** "Markdown source": the whole text as written. */
    fun toSource() {
        sourceText = doc.markdown()
        sourceMode = true
        suggest = null
    }

    /** Back to formatting; false (and stays) when the text holds what the blocks cannot keep. */
    fun toRich(): Boolean {
        val next = MarkdownDocument.open(sourceText).editable()
        if (next.opensInSource) {
            stuckInSource = true
            return false
        }
        doc = next
        sourceMode = false
        stuckInSource = false
        return true
    }

    /** Puts an uploaded file's token in a new block after [afterId] (the `/` Image or File pick). */
    fun insertFile(afterId: Long?, fileId: String) {
        val (next, id) = doc.insertAfter(afterId, InlineTokens.fileToken(fileId))
        doc = next
        if (id >= 0) focus = null
    }
}

/**
 * Where the `@` and `[[` lists find their rows (people and agents to mention, pages to
 * link), and where `/` Image or File picks a file (null: those rows are not offered).
 */
class EditorSources(
    val search: suspend (SuggestTrigger, String) -> List<Suggestion>,
    val pages: Boolean = true,
    val onPickFile: ((image: Boolean, afterBlock: Long) -> Unit)? = null,
)

/**
 * The native page editor (charter: render, edit, source mode, mentions, page links, the `/`
 * menu as a suggestion list). Each block the editor can change is edited in place, piece by
 * piece (a list item, a quote line, a heading's text); tables, raw HTML, embedded files and
 * definitions are kept byte for byte and drawn read-only with "Edit as text". Tokens show as
 * chips and delete whole. The host puts [SuggestBar] above the keyboard.
 */
@Composable
fun MarkdownEditor(
    state: MarkdownEditorState,
    links: MarkdownLinks,
    modifier: Modifier = Modifier,
    file: (@Composable (String) -> Unit)? = null,
) {
    val labels = markdownLabels()
    Column(modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            TextButton(
                onClick = { if (state.sourceMode) state.toRich() else state.toSource() },
                enabled = !(state.sourceMode && state.stuckInSource && MarkdownDocument.open(state.sourceText).opensInSource),
                modifier = Modifier.testTag(SharedTags.SOURCE_TOGGLE),
            ) {
                Icon(SharedIcons.Source, contentDescription = null)
                Text(
                    stringResource(if (state.sourceMode) R.string.native_editor_formatting else R.string.kernel_editor_markdownSource),
                    modifier = Modifier.padding(start = 6.dp),
                )
            }
        }
        if (state.sourceMode) {
            if (state.stuckInSource) {
                Text(
                    stringResource(R.string.native_editor_keptAsText),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(bottom = 8.dp),
                )
            }
            SourceField(state)
        } else {
            Column(Modifier.fillMaxWidth().testTag(SharedTags.EDITOR), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                for (b in state.doc.visibleBlocks) {
                    if (b.locked) {
                        LockedBlock(b, state, links, labels, file)
                    } else {
                        EditBlock(b, state, links, labels)
                    }
                }
            }
        }
    }
}

/** The suggestion list for the trigger being typed, as a bar above the keyboard. */
@Composable
fun SuggestBar(state: MarkdownEditorState, sources: EditorSources, modifier: Modifier = Modifier) {
    val (at, query) = state.suggest ?: return
    val slashWords = slashWords()
    var rows by remember { mutableStateOf<List<Suggestion>?>(null) }
    if (query.trigger != SuggestTrigger.SLASH) {
        LaunchedEffect(query.trigger, query.text) {
            rows = null
            rows = runCatching { sources.search(query.trigger, query.text) }.getOrDefault(emptyList())
        }
    }
    Surface(color = MaterialTheme.colorScheme.surfaceContainer, modifier = modifier.fillMaxWidth().testTag(SharedTags.SUGGEST)) {
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 8.dp, vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            if (query.trigger == SuggestTrigger.SLASH) {
                val keys = SlashMenu.filter(query.text, files = sources.onPickFile != null, pages = sources.pages) { slashWords.getValue(it) }
                if (keys.isEmpty()) Text(stringResource(R.string.kernel_editor_noBlock), style = MaterialTheme.typography.bodyMedium)
                for (k in keys) {
                    AssistChip(onClick = { pickSlash(state, sources, at, query, k) }, label = { Text(slashWords.getValue(k).first) }, modifier = Modifier.testTag(SharedTags.suggestion(k.key)))
                }
            } else {
                val list = rows
                when {
                    list == null -> Text(stringResource(R.string.kernel_editor_pagesLoading), style = MaterialTheme.typography.bodyMedium)
                    list.isEmpty() -> Text(stringResource(R.string.kernel_editor_noPage), style = MaterialTheme.typography.bodyMedium)
                    else -> for (s in list) {
                        AssistChip(
                            onClick = { pickSuggestion(state, at, query, s) },
                            label = { Text(if (s.kind == Suggestion.Kind.PERSON) "@${s.label}" else s.label) }, // native-i18n-ignore: mention prefix
                            leadingIcon = { Icon(if (s.kind == Suggestion.Kind.PAGE) SharedIcons.Page else SharedIcons.Group, contentDescription = null) },
                            modifier = Modifier.testTag(SharedTags.suggestion(s.id)),
                        )
                    }
                }
            }
        }
    }
}

private fun pickSuggestion(state: MarkdownEditorState, at: EditorFocus, query: SuggestQuery, s: Suggestion) {
    val text = state.doc.block(at.blockId)?.segments?.getOrNull(at.segment)?.text ?: return
    val done = when (s.kind) {
        Suggestion.Kind.PERSON -> EditorSuggest.mention(text, query, s.label, s.id)
        Suggestion.Kind.PAGE -> EditorSuggest.pageLink(text, query, s.id)
    } ?: return
    state.update(state.doc.setText(at.blockId, at.segment, done.first))
    state.focus = EditorFocus(at.blockId, at.segment, done.second)
    state.suggest = null
}

private fun pickSlash(state: MarkdownEditorState, sources: EditorSources, at: EditorFocus, query: SuggestQuery, key: SlashKey) {
    val text = state.doc.block(at.blockId)?.segments?.getOrNull(at.segment)?.text ?: return
    val (without, caret) = EditorSuggest.dropQuery(text, query)
    var doc = state.doc.setText(at.blockId, at.segment, without)
    state.suggest = null
    when {
        key == SlashKey.LINK_TO_PAGE -> {
            val withAt = without.substring(0, caret) + "@" + without.substring(caret)
            state.update(doc.setText(at.blockId, at.segment, withAt))
            state.focus = EditorFocus(at.blockId, at.segment, caret + 1)
        }
        key == SlashKey.IMAGE || key == SlashKey.FILE -> {
            state.update(doc)
            sources.onPickFile?.invoke(key == SlashKey.IMAGE, at.blockId)
        }
        SlashMenu.converts(key) -> {
            doc = doc.convert(at.blockId, key)
            state.update(doc)
            val seg = doc.block(at.blockId)?.segments?.indexOfFirst { !it.fixed } ?: 0
            state.focus = EditorFocus(at.blockId, seg.coerceAtLeast(0), doc.block(at.blockId)?.segments?.getOrNull(seg)?.text?.length ?: 0)
        }
        else -> {
            val (next, _) = doc.insertAfter(at.blockId, SlashMenu.inserts(key) ?: return)
            state.update(next)
        }
    }
}

@Composable
private fun slashWords(): Map<SlashKey, Pair<String, String>> {
    val title = mapOf(
        SlashKey.TEXT to R.string.kernel_editor_text, SlashKey.HEADING1 to R.string.kernel_editor_heading1, SlashKey.HEADING2 to R.string.kernel_editor_heading2,
        SlashKey.HEADING3 to R.string.kernel_editor_heading3, SlashKey.TASK_LIST to R.string.kernel_editor_taskList, SlashKey.BULLET_LIST to R.string.kernel_editor_bulletList,
        SlashKey.ORDERED_LIST to R.string.kernel_editor_orderedList, SlashKey.QUOTE to R.string.kernel_editor_quote, SlashKey.CALLOUT to R.string.kernel_editor_callout,
        SlashKey.CODE_BLOCK to R.string.kernel_editor_codeBlock, SlashKey.TABLE to R.string.kernel_editor_table, SlashKey.DIVIDER to R.string.kernel_editor_divider,
        SlashKey.IMAGE to R.string.kernel_editor_image, SlashKey.FILE to R.string.kernel_editor_file, SlashKey.LINK_TO_PAGE to R.string.kernel_editor_linkToPage,
    )
    val words = mapOf(
        SlashKey.TEXT to R.string.kernel_editor_slashWords_text, SlashKey.HEADING1 to R.string.kernel_editor_slashWords_heading1, SlashKey.HEADING2 to R.string.kernel_editor_slashWords_heading2,
        SlashKey.HEADING3 to R.string.kernel_editor_slashWords_heading3, SlashKey.TASK_LIST to R.string.kernel_editor_slashWords_taskList, SlashKey.BULLET_LIST to R.string.kernel_editor_slashWords_bulletList,
        SlashKey.ORDERED_LIST to R.string.kernel_editor_slashWords_orderedList, SlashKey.QUOTE to R.string.kernel_editor_slashWords_quote, SlashKey.CALLOUT to R.string.kernel_editor_slashWords_callout,
        SlashKey.CODE_BLOCK to R.string.kernel_editor_slashWords_codeBlock, SlashKey.TABLE to R.string.kernel_editor_slashWords_table, SlashKey.DIVIDER to R.string.kernel_editor_slashWords_divider,
        SlashKey.IMAGE to R.string.kernel_editor_slashWords_image, SlashKey.FILE to R.string.kernel_editor_slashWords_file, SlashKey.LINK_TO_PAGE to R.string.kernel_editor_slashWords_linkToPage,
    )
    return SlashKey.entries.associateWith { stringResource(title.getValue(it)) to stringResource(words.getValue(it)) }
}

/** A block kept byte for byte: drawn as read, with "Edit as text" (source mode). */
@Composable
private fun LockedBlock(b: EditorBlock, state: MarkdownEditorState, links: MarkdownLinks, labels: MarkdownLabels, file: (@Composable (String) -> Unit)?) {
    Column(Modifier.fillMaxWidth().testTag(SharedTags.locked(b.id))) {
        ReadBlock(b, links, labels, file, onToggle = null)
        TextButton(onClick = { state.toSource() }, modifier = Modifier.testTag("${SharedTags.locked(b.id)}.edit")) {
            Icon(SharedIcons.Lock, contentDescription = null)
            Text(stringResource(R.string.native_editor_editAsText), modifier = Modifier.padding(start = 6.dp))
        }
    }
}

@Composable
private fun EditBlock(b: EditorBlock, state: MarkdownEditorState, links: MarkdownLinks, labels: MarkdownLabels) {
    val segs = b.segments ?: return
    val quote = b.kind == BlockKind.QUOTE || b.kind == BlockKind.CALLOUT
    Row(
        Modifier.fillMaxWidth().height(IntrinsicSize.Min)
            .then(if (b.kind == BlockKind.CALLOUT) Modifier.background(MaterialTheme.colorScheme.secondaryContainer, RoundedCornerShape(10.dp)) else Modifier)
            .testTag(SharedTags.block(b.id)),
    ) {
        if (b.kind == BlockKind.QUOTE) Box(Modifier.width(3.dp).fillMaxHeight().background(MaterialTheme.colorScheme.outlineVariant))
        Column(Modifier.weight(1f).padding(start = if (quote) 10.dp else 0.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            segs.forEachIndexed { i, seg ->
                if (seg.fixed) return@forEachIndexed
                Row(Modifier.fillMaxWidth().padding(start = if (b.kind == BlockKind.LIST) (seg.depth * 16).dp else 0.dp), verticalAlignment = Alignment.Top) {
                    if (b.kind == BlockKind.LIST) {
                        val marker = seg.listMarker
                        when {
                            seg.isTaskItem -> {
                                val label = if (seg.text.isBlank()) stringResource(R.string.kernel_editor_checkboxEmpty) else stringResource(R.string.kernel_editor_checkboxLabel, seg.text)
                                Checkbox(
                                    checked = seg.isChecked,
                                    onCheckedChange = { state.update(state.doc.toggleTask(b.id, i)) },
                                    modifier = Modifier.testTag(SharedTags.task(b.id, i)).semantics { contentDescription = label },
                                )
                            }
                            marker == null -> Box(Modifier.width(20.dp))
                            marker[0].isDigit() -> Text(marker, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.widthIn(min = 24.dp).padding(end = 6.dp))
                            else -> Text("•", style = MaterialTheme.typography.bodyLarge, modifier = Modifier.width(20.dp)) // native-i18n-ignore: list bullet glyph
                        }
                    }
                    SegmentField(b, i, state, links, labels, Modifier.weight(1f).padding(top = if (seg.isTaskItem) 12.dp else 0.dp))
                }
            }
        }
    }
}

/** One editable piece: its stored text with chips for tokens, Enter going on in the right block. */
@Composable
private fun SegmentField(b: EditorBlock, index: Int, state: MarkdownEditorState, links: MarkdownLinks, labels: MarkdownLabels, modifier: Modifier) {
    val seg = b.segments!![index]
    val stored = seg.text
    var value by remember(b.id, index) { mutableStateOf(TextFieldValue(stored, TextRange(stored.length))) }
    if (value.text != stored) value = TextFieldValue(stored, TextRange(stored.length))
    val requester = remember(b.id, index) { FocusRequester() }
    val target = state.focus
    LaunchedEffect(target) {
        if (target != null && target.blockId == b.id && target.segment == index) {
            value = value.copy(selection = TextRange(target.caret.coerceIn(0, value.text.length)))
            runCatching { requester.requestFocus() }
            state.focus = null
        }
    }
    val chip = chipStyle()
    val transformation = remember(links, labels, chip) { TokenTransformation(links, labels, chip) }
    val code = b.kind == BlockKind.CODE
    val style: TextStyle = when {
        code -> MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace)
        b.kind == BlockKind.HEADING || b.kind == BlockKind.SETEXT_HEADING -> when (b.headingLevel) {
            1 -> MaterialTheme.typography.headlineSmall
            2 -> MaterialTheme.typography.titleLarge
            else -> MaterialTheme.typography.titleMedium
        }
        else -> MaterialTheme.typography.bodyLarge
    }.copy(color = MaterialTheme.colorScheme.onSurface)
    BasicTextField(
        value = value,
        onValueChange = { next -> onEdit(state, b, index, value, next)?.let { value = it } },
        textStyle = style,
        cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
        visualTransformation = transformation,
        modifier = modifier
            .heightIn(min = 28.dp)
            .then(if (code) Modifier.background(MaterialTheme.colorScheme.surfaceContainerHigh, RoundedCornerShape(8.dp)).padding(10.dp) else Modifier)
            .focusRequester(requester)
            .onFocusChanged { f -> if (!f.isFocused && state.suggest?.first?.let { it.blockId == b.id && it.segment == index } == true) state.suggest = null }
            .semantics { if (b.kind == BlockKind.HEADING || b.kind == BlockKind.SETEXT_HEADING) heading() }
            .testTag(SharedTags.segment(b.id, index)),
    )
}

/** Applies an edit of a piece; answers the field's next value (null: the document moved focus elsewhere). */
private fun onEdit(state: MarkdownEditorState, b: EditorBlock, index: Int, before: TextFieldValue, after: TextFieldValue): TextFieldValue? {
    if (before.text == after.text) return after
    val caret = after.selection.end
    // Enter (one newline typed at the caret) goes on in the block's own way.
    val typedNewline = after.text.length == before.text.length + 1 && caret > 0 && after.text[caret - 1] == '\n' && b.kind != BlockKind.CODE
    if (typedNewline) {
        val without = after.text.removeRange(caret - 1, caret)
        val doc = state.doc.setText(b.id, index, without)
        val split = doc.splitAt(b.id, index, caret - 1)
        if (split != null) {
            state.update(split.first)
            state.focus = split.second
            state.suggest = null
            return TextFieldValue(state.doc.block(b.id)?.segments?.getOrNull(index)?.text ?: without)
        }
    }
    val (repaired, at) = TokenDisplay.repair(before.text, after.text)
    val value = if (repaired == after.text) after else TextFieldValue(repaired, TextRange(at))
    state.update(state.doc.setText(b.id, index, repaired))
    val q = if (b.kind == BlockKind.CODE) null else EditorSuggest.queryAt(repaired, value.selection.end)
    state.suggest = q?.let { EditorFocus(b.id, index, value.selection.end) to it }
    return value
}

/** Tokens as chips in a field: `@[Amina](kernel:user:…)` reads `@Amina`, a page link its title. */
private class TokenTransformation(private val links: MarkdownLinks, private val labels: MarkdownLabels, private val chip: SpanStyle) : VisualTransformation {
    override fun filter(text: AnnotatedString): TransformedText {
        val display = TokenDisplay(text.text, links.pageTitle, labels.pageUnavailable, labels.file)
        if (display.tokens.isEmpty()) return TransformedText(text, OffsetMapping.Identity)
        val shown = buildAnnotatedString {
            append(display.shown)
            for (r in display.chipRanges) addStyle(chip, r.first, r.last + 1)
        }
        return TransformedText(
            shown,
            object : OffsetMapping {
                override fun originalToTransformed(offset: Int): Int = display.toShown(offset)

                override fun transformedToOriginal(offset: Int): Int = display.toStored(offset)
            },
        )
    }

    override fun equals(other: Any?): Boolean = other is TokenTransformation && other.links === links && other.labels === labels && other.chip == chip

    override fun hashCode(): Int = chip.hashCode()
}

/** Source mode: the whole text as written, in a plain monospace field (web `SourceEditor`). */
@Composable
private fun SourceField(state: MarkdownEditorState) {
    val label = stringResource(R.string.kernel_editor_sourceEditor)
    Surface(shape = RoundedCornerShape(8.dp), color = MaterialTheme.colorScheme.surfaceContainerLow, modifier = Modifier.fillMaxWidth()) {
        BasicTextField(
            value = state.sourceText,
            onValueChange = { state.setSource(it) },
            textStyle = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace, color = MaterialTheme.colorScheme.onSurface),
            cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
            modifier = Modifier.fillMaxWidth().heightIn(min = 240.dp).padding(12.dp).semantics { contentDescription = label }.testTag(SharedTags.SOURCE),
        )
    }
}
