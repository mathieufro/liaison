// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import UIKit
@preconcurrency import LiaisonCore

/// A row of the `@` / `[[` suggestion list: a person (or agent) to mention, or a page to link.
struct EditorSuggestion: Identifiable, Equatable {
    enum Kind { case person, page }
    let kind: Kind
    let id: String
    let label: String
    var detail: String?
}

/// Where the `@` and `[[` lists find their rows (people and agents to mention, pages to
/// link), and where `/` Image or File picks a file (nil: those rows are not offered).
struct EditorSources {
    let search: (SuggestTrigger, String) async -> [EditorSuggestion]
    var pages = true
    var onPickFile: ((_ image: Bool, _ afterBlock: Int64) -> Void)?
}

/// The page editor's state (web `PageTextEditor`) over the core's [MarkdownDocument]: the
/// document as blocks tied to their source, or the whole text in source mode. A body the
/// editor cannot tie to blocks opens in source mode, as the web's does. [markdown] is what a
/// save sends; untouched, it is the text the page was opened with, byte for byte.
@MainActor
@Observable
final class MarkdownEditorState {
    private(set) var doc: MarkdownDocument
    private(set) var sourceMode: Bool
    private(set) var sourceText: String
    /// Where the caret goes next (after Enter, a slash conversion, a pick).
    var focus: EditorFocus?
    /// The trigger typed in the focused piece, if any.
    var suggest: (at: EditorFocus, query: SuggestQuery)?
    /// Going back to formatting failed: the text holds what the blocks cannot keep.
    private(set) var stuckInSource: Bool

    init(_ initial: String) {
        // A new page has no blocks: one empty paragraph to type in, which writes nothing while empty.
        let doc = MarkdownDocument.companion.open(markdown: initial).editable()
        self.doc = doc
        sourceMode = doc.opensInSource
        sourceText = initial
        stuckInSource = doc.opensInSource
    }

    func markdown() -> String { sourceMode ? sourceText : doc.markdown() }

    func update(_ next: MarkdownDocument) { doc = next }

    func setSource(_ text: String) { sourceText = text }

    /// "Markdown source": the whole text as written.
    func toSource() {
        sourceText = doc.markdown()
        sourceMode = true
        suggest = nil
    }

    /// Back to formatting; false (and stays) when the text holds what the blocks cannot keep.
    @discardableResult
    func toRich() -> Bool {
        let next = MarkdownDocument.companion.open(markdown: sourceText).editable()
        if next.opensInSource {
            stuckInSource = true
            return false
        }
        doc = next
        sourceMode = false
        stuckInSource = false
        return true
    }

    /// Puts an uploaded file's token in a new block after `afterId` (the `/` Image or File pick).
    func insertFile(afterId: Int64?, fileId: String) {
        let added = doc.insertAfter(afterId: afterId.map { KotlinLong(value: $0) }, markdown: InlineTokens.shared.fileToken(id: fileId))
        doc = added.first!
        focus = nil
    }

    /// A piece's stored text was edited to `after` (its caret at `caret`, stored offsets).
    /// Enter goes on in the block's own way; a token the edit cut into goes whole; a typed
    /// trigger opens the suggestion bar. Answers the piece's text and caret after the edit.
    func edit(block: EditorBlock, index: Int, before: String, after: String, caret: Int) -> (String, Int)? {
        if before == after { return (after, caret) }
        let u = Array(after.utf16)
        let typedNewline = u.count == before.utf16.count + 1 && caret > 0 && caret <= u.count && u[caret - 1] == 0x0A && block.kind != .code
        if typedNewline {
            let without = (after as NSString).replacingCharacters(in: NSRange(location: caret - 1, length: 1), with: "")
            let withText = doc.setText(id: block.id, index: Int32(index), text: without)
            if let split = withText.splitAt(id: block.id, index: Int32(index), caret: Int32(caret - 1)) {
                doc = split.first!
                focus = split.second
                suggest = nil
                return nil
            }
        }
        let repaired = TokenDisplay.companion.repair(before: before, after: after)
        let text = repaired.first! as String
        let at = repaired.second!.intValue
        let fixedCaret = text == after ? caret : Int(at)
        doc = doc.setText(id: block.id, index: Int32(index), text: text)
        if block.kind != .code, let q = EditorSuggest.shared.queryAt(text: text, caret: Int32(fixedCaret), slash: true) {
            suggest = (EditorFocus(blockId: block.id, segment: Int32(index), caret: Int32(fixedCaret)), q)
        } else {
            suggest = nil
        }
        return (text, fixedCaret)
    }

    /// A person or page picked from the bar for the query being typed.
    func pick(_ s: EditorSuggestion) {
        guard let (at, query) = suggest, let text = segmentText(at) else { return }
        let done: KotlinPair<NSString, KotlinInt>? = switch s.kind {
        case .person: EditorSuggest.shared.mention(text: text, query: query, label: s.label, ref: s.id)
        case .page: EditorSuggest.shared.pageLink(text: text, query: query, pageId: s.id)
        }
        guard let done, let next = done.first as String?, let caret = done.second?.int32Value else { return }
        doc = doc.setText(id: at.blockId, index: at.segment, text: next)
        focus = EditorFocus(blockId: at.blockId, segment: at.segment, caret: caret)
        suggest = nil
    }

    /// A block picked from the `/` menu: a conversion of this block, an added block, a page
    /// link (`@` typed for the person to go on), or a file the host picks.
    func pick(_ key: SlashKey, sources: EditorSources) {
        guard let (at, query) = suggest, let text = segmentText(at) else { return }
        let dropped = EditorSuggest.shared.dropQuery(text: text, query: query)
        let without = dropped.first! as String
        let caret = dropped.second!.int32Value
        var next = doc.setText(id: at.blockId, index: at.segment, text: without)
        suggest = nil
        if key == .linkToPage {
            let ns = without as NSString
            let withAt = ns.replacingCharacters(in: NSRange(location: Int(caret), length: 0), with: "@")
            doc = next.setText(id: at.blockId, index: at.segment, text: withAt)
            focus = EditorFocus(blockId: at.blockId, segment: at.segment, caret: caret + 1)
        } else if key == .image || key == .file {
            doc = next
            sources.onPickFile?(key == .image, at.blockId)
        } else if SlashMenu.shared.converts(key: key) {
            next = next.convert(id: at.blockId, key: key)
            doc = next
            let segs = next.block(id: at.blockId)?.segments ?? []
            let seg = max(segs.firstIndex { !$0.fixed } ?? 0, 0)
            focus = EditorFocus(blockId: at.blockId, segment: Int32(seg), caret: Int32(segs.indices.contains(seg) ? segs[seg].text.utf16.count : 0))
        } else if let insert = SlashMenu.shared.inserts(key: key) {
            doc = next.insertAfter(afterId: KotlinLong(value: at.blockId), markdown: insert).first!
        }
    }

    private func segmentText(_ at: EditorFocus) -> String? {
        guard let segs = doc.block(id: at.blockId)?.segments, Int(at.segment) < segs.count else { return nil }
        return segs[Int(at.segment)].text
    }
}

/// The native page editor (charter: render, edit, source mode, mentions, page links, the `/`
/// menu as a suggestion bar). Each block the editor can change is edited in place, piece by
/// piece (a list item, a quote line, a heading's text); tables, raw HTML, embedded files and
/// definitions are kept byte for byte and drawn read-only with "Edit as text". Tokens show as
/// chips and delete whole. The host puts [SuggestBar] above the keyboard
/// (`.safeAreaInset(edge: .bottom)`, as the composers do).
struct MarkdownEditor<FileView: View>: View {
    let state: MarkdownEditorState
    let links: MarkdownLinks
    let file: ((String) -> FileView)?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Spacer()
                Button {
                    if state.sourceMode { state.toRich() } else { state.toSource() }
                } label: {
                    Label(state.sourceMode ? "native.editor.formatting" : "kernel.editor.markdownSource", systemImage: "chevron.left.forwardslash.chevron.right")
                }
                .buttonStyle(.glass)
                .disabled(state.sourceMode && state.stuckInSource && MarkdownDocument.companion.open(markdown: state.sourceText).opensInSource)
                .accessibilityIdentifier(SharedTags.sourceToggle)
            }
            if state.sourceMode {
                if state.stuckInSource {
                    Text("native.editor.keptAsText")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                SourceField(state: state)
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(state.doc.visibleBlocks, id: \.id) { block in
                        if block.locked {
                            LockedBlock(block: block, state: state, links: links, file: file)
                        } else {
                            EditBlock(block: block, state: state, links: links)
                        }
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier(SharedTags.editor)
            }
        }
    }
}

extension MarkdownEditor where FileView == EmptyView {
    init(state: MarkdownEditorState, links: MarkdownLinks) {
        self.init(state: state, links: links, file: nil)
    }
}

/// The suggestion list for the trigger being typed, as a bar above the keyboard: the `/`
/// blocks (the core's menu and filter), or the people and pages the host finds.
struct SuggestBar: View {
    let state: MarkdownEditorState
    let sources: EditorSources
    @State private var rows: [EditorSuggestion]?

    var body: some View {
        if let (_, query) = state.suggest {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    if query.trigger == .slash {
                        let keys = SlashMenu.shared.filter(query: query.text, files: sources.onPickFile != nil, pages: sources.pages) { key in
                            let (title, words) = SlashWords.of(key)
                            return KotlinPair(first: title as NSString, second: words as NSString)
                        }
                        if keys.isEmpty { Text("kernel.editor.noBlock").foregroundStyle(.secondary) }
                        ForEach(keys, id: \.self) { key in
                            chip(SlashWords.of(key).0, symbol: nil, id: SharedTags.suggestion(key.key)) { state.pick(key, sources: sources) }
                        }
                    } else if let rows {
                        if rows.isEmpty { Text("kernel.editor.noPage").foregroundStyle(.secondary) }
                        ForEach(rows) { s in
                            chip(s.kind == .person ? "@\(s.label)" : s.label, symbol: s.kind == .page ? "doc.text" : "person", id: SharedTags.suggestion(s.id)) { state.pick(s) } // native-i18n-ignore: mention prefix
                        }
                    } else {
                        Text("kernel.editor.pagesLoading").foregroundStyle(.secondary)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
            }
            .glassEffect(.regular, in: Capsule())
            .padding(.horizontal, 8)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(SharedTags.suggest)
            .task(id: "\(query.trigger)-\(query.text)") {
                guard query.trigger != .slash else { return }
                rows = nil
                rows = await sources.search(query.trigger, query.text)
            }
        }
    }

    private func chip(_ title: String, symbol: String?, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            if let symbol { Label { Text(verbatim: title) } icon: { Image(systemName: symbol) } } else { Text(verbatim: title) }
        }
        .buttonStyle(.glass)
        .accessibilityIdentifier(id)
    }
}

/// The `/` blocks' localized titles and search words.
enum SlashWords {
    static func of(_ key: SlashKey) -> (String, String) {
        (SharedText.text("kernel.editor.\(key.key)"), SharedText.text("kernel.editor.slashWords.\(key.key)"))
    }
}

/// A block kept byte for byte: drawn as read, with "Edit as text" (source mode).
private struct LockedBlock<FileView: View>: View {
    let block: EditorBlock
    let state: MarkdownEditorState
    let links: MarkdownLinks
    let file: ((String) -> FileView)?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ReadBlock(block: block, links: links, file: file, onToggle: nil)
            Button { state.toSource() } label: { Label("native.editor.editAsText", systemImage: "lock") }
                .font(.footnote)
                .accessibilityIdentifier("\(SharedTags.locked(block.id)).edit")
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(SharedTags.locked(block.id))
    }
}

private struct EditBlock: View {
    let block: EditorBlock
    let state: MarkdownEditorState
    let links: MarkdownLinks

    var body: some View {
        let segs = block.segments ?? []
        let callout = block.kind == .callout
        HStack(spacing: 0) {
            if block.kind == .quote { Rectangle().fill(Color(uiColor: .separator)).frame(width: 3) }
            VStack(alignment: .leading, spacing: 2) {
                ForEach(Array(segs.enumerated()), id: \.offset) { i, seg in
                    if !seg.fixed {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            if block.kind == .list { marker(seg, i) }
                            SegmentField(block: block, index: i, state: state, links: links)
                        }
                        .padding(.leading, block.kind == .list ? CGFloat(seg.depth) * 16 : 0)
                    }
                }
            }
            .padding(.leading, block.kind == .quote || callout ? 10 : 0)
            .padding(.vertical, callout ? 8 : 0)
        }
        .fixedSize(horizontal: false, vertical: true)
        .background(callout ? LiaisonColor.accentWash : .clear, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(SharedTags.block(block.id))
    }

    @ViewBuilder
    private func marker(_ seg: MdSegment, _ i: Int) -> some View {
        if seg.isTaskItem {
            let label = seg.text.trimmingCharacters(in: .whitespaces).isEmpty
                ? SharedText.text("kernel.editor.checkboxEmpty") : SharedText.format("kernel.editor.checkboxLabel", seg.text)
            TaskBox(checked: seg.isChecked, label: label, id: SharedTags.task(block.id, i), enabled: true) {
                state.update(state.doc.toggleTask(id: block.id, index: Int32(i)))
            }
        } else if let m = seg.listMarker {
            Text(verbatim: m.first?.isNumber == true ? m : "\u{2022}") // native-i18n-ignore: list marker glyph
                .frame(minWidth: 18, alignment: .leading)
                .accessibilityHidden(m.first?.isNumber != true)
        } else {
            Color.clear.frame(width: 18, height: 1)
        }
    }
}

/// One editable piece: its stored text with chips for tokens, Enter going on in the right block.
private struct SegmentField: View {
    let block: EditorBlock
    let index: Int
    let state: MarkdownEditorState
    let links: MarkdownLinks

    var body: some View {
        let seg = block.segments![index]
        TokenTextView(
            stored: seg.text,
            style: style,
            monospaced: block.kind == .code,
            header: block.kind == .heading || block.kind == .setextHeading,
            id: SharedTags.segment(block.id, index),
            pageTitle: links.pageTitle,
            focusCaret: focusCaret,
            onFocused: { state.focus = nil },
            onEdit: { before, after, caret in state.edit(block: block, index: index, before: before, after: after, caret: caret) },
            onBlur: {
                if let at = state.suggest?.at, at.blockId == block.id, Int(at.segment) == index { state.suggest = nil }
            }
        )
        .padding(block.kind == .code ? 10 : 0)
        .background(block.kind == .code ? LiaisonColor.wellBackground : .clear, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    private var focusCaret: Int? {
        guard let f = state.focus, f.blockId == block.id, Int(f.segment) == index else { return nil }
        return Int(f.caret)
    }

    private var style: UIFont.TextStyle {
        guard block.kind == .heading || block.kind == .setextHeading else { return block.kind == .code ? .callout : .body }
        switch block.headingLevel?.intValue ?? 1 {
        case 1: return .title2
        case 2: return .title3
        default: return .headline
        }
    }
}

/// A text field over the core's [TokenDisplay]: tokens show as chips (`@Amina Cherif`, a
/// page's title, "Image or file"), the caret never lands inside one, and an edit that touches
/// one removes all of it. Edits are reported in stored text and stored offsets (UTF-16, as
/// the core counts).
private struct TokenTextView: UIViewRepresentable {
    let stored: String
    let style: UIFont.TextStyle
    let monospaced: Bool
    let header: Bool
    let id: String
    let pageTitle: (String) -> String?
    let focusCaret: Int?
    let onFocused: () -> Void
    let onEdit: (_ before: String, _ after: String, _ caret: Int) -> (String, Int)?
    let onBlur: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.adjustsFontForContentSizeCategory = true
        view.delegate = context.coordinator
        view.accessibilityIdentifier = id
        if header { view.accessibilityTraits.insert(.header) }
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        context.coordinator.render(view, caret: nil)
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        if coordinator.display.stored != stored || view.font != coordinator.font {
            coordinator.render(view, caret: view.isFirstResponder ? coordinator.lastCaret : nil)
        }
        if let caret = focusCaret {
            DispatchQueue.main.async {
                view.becomeFirstResponder()
                coordinator.place(view, storedCaret: caret)
                onFocused()
            }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        let width = proposal.width ?? UIScreen.main.bounds.width
        let size = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        return CGSize(width: width, height: max(size.height, uiView.font?.lineHeight ?? 22))
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: TokenTextView
        var display: TokenDisplay
        var lastCaret = 0
        private var adjusting = false

        init(_ parent: TokenTextView) {
            self.parent = parent
            display = Coordinator.display(parent.stored, parent.pageTitle)
        }

        var font: UIFont {
            let base = UIFont.preferredFont(forTextStyle: parent.style)
            if parent.monospaced { return UIFontMetrics(forTextStyle: parent.style).scaledFont(for: .monospacedSystemFont(ofSize: 16, weight: .regular)) }
            if parent.header, let bold = base.fontDescriptor.withSymbolicTraits(.traitBold) { return UIFont(descriptor: bold, size: 0) }
            return base
        }

        static func display(_ stored: String, _ pageTitle: @escaping (String) -> String?) -> TokenDisplay {
            let labels = MarkdownLabels()
            return TokenDisplay(stored: stored, pageTitle: pageTitle, pageFallback: labels.pageUnavailable, fileLabel: labels.file)
        }

        /// Draws the stored text as shown (chips styled); `caret` (stored) placed after.
        func render(_ view: UITextView, caret: Int?) {
            render(view, stored: parent.stored, caret: caret)
        }

        func render(_ view: UITextView, stored: String, caret: Int?) {
            display = Coordinator.display(stored, parent.pageTitle)
            let shown = NSMutableAttributedString(string: display.shown, attributes: [.font: font, .foregroundColor: UIColor.label])
            for range in display.chipRanges {
                let r = NSRange(location: Int(range.first), length: Int(range.last - range.first + 1))
                shown.addAttributes([.backgroundColor: UIColor(LiaisonColor.accentWash), .foregroundColor: UIColor(LiaisonColor.accent)], range: r)
            }
            adjusting = true
            view.attributedText = shown
            view.typingAttributes = [.font: font, .foregroundColor: UIColor.label]
            adjusting = false
            if let caret { place(view, storedCaret: caret) }
            view.invalidateIntrinsicContentSize()
        }

        func place(_ view: UITextView, storedCaret: Int) {
            let shown = Int(display.toShown(offset: Int32(storedCaret)))
            adjusting = true
            view.selectedRange = NSRange(location: min(shown, view.attributedText.length), length: 0)
            adjusting = false
            lastCaret = storedCaret
        }

        private func chip(at shown: Int) -> NSRange? {
            for range in display.chipRanges {
                let r = NSRange(location: Int(range.first), length: Int(range.last - range.first + 1))
                if shown > r.location && shown < r.location + r.length { return r }
            }
            return nil
        }

        func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            // The shown range, widened to every chip it touches (a chip goes whole).
            var lo = range.location
            var hi = range.location + range.length
            for r in display.chipRanges {
                let start = Int(r.first), end = Int(r.last) + 1
                if range.length > 0, start < hi, end > lo { lo = min(lo, start); hi = max(hi, end) }
                if range.length == 0, lo > start, lo < end { lo = end; hi = end }
            }
            let before = display.stored
            let s = Int(display.toStored(offset: Int32(lo)))
            let e = Int(display.toStored(offset: Int32(hi)))
            let after = (before as NSString).replacingCharacters(in: NSRange(location: s, length: e - s), with: text)
            let caret = s + text.utf16.count
            if let (next, at) = parent.onEdit(before, after, caret) {
                lastCaret = at
                // The model holds the edit; draw it now so the caret stays put while typing.
                if next != display.stored { render(view, stored: next, caret: at) }
            }
            return false
        }

        func textViewDidChangeSelection(_ view: UITextView) {
            guard !adjusting else { return }
            let sel = view.selectedRange
            if sel.length == 0, let r = chip(at: sel.location) {
                adjusting = true
                view.selectedRange = NSRange(location: r.location + r.length, length: 0)
                adjusting = false
            }
            lastCaret = Int(display.toStored(offset: Int32(view.selectedRange.location)))
        }

        func textViewDidEndEditing(_ view: UITextView) { parent.onBlur() }
    }
}

/// Source mode: the whole text as written, in a plain monospace field (web `SourceEditor`).
private struct SourceField: View {
    let state: MarkdownEditorState

    var body: some View {
        TextEditor(text: Binding(get: { state.sourceText }, set: { state.setSource($0) }))
            .font(.callout.monospaced())
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .scrollContentBackground(.hidden)
            .frame(minHeight: 240)
            .padding(8)
            .background(LiaisonColor.wellBackground, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .accessibilityLabel(Text("kernel.editor.sourceEditor"))
            .accessibilityIdentifier(SharedTags.source)
    }
}
