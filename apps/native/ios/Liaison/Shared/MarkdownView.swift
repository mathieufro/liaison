// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// What a page body's tokens resolve to and open, from the host surface: a page's title as
/// THIS reader may see it (nil: "Page you cannot open", no title, nothing to tap), and what a
/// tap on a mention, a page link, a web link or an embedded file does.
struct MarkdownLinks {
    var pageTitle: (String) -> String? = { _ in nil }
    var onOpenPage: (String) -> Void = { _ in }
    var onOpenMention: (String) -> Void = { _ in }
    var onOpenLink: (URL) -> Void = { _ in }
    var onOpenFile: (String) -> Void = { _ in }
}

/// The chip labels the tokens fall back to (web `PageLinkLabels`, `kernel.editor.fileToken`).
struct MarkdownLabels {
    var pageUnavailable = SharedText.text("kernel.editor.pageUnavailable")
    var file = SharedText.text("kernel.editor.fileToken")
    var remoteImage = SharedText.text("kernel.editor.remoteImage")
}

/// Inline markdown (the core's [MarkdownInline] runs) as an attributed string. Taps go
/// through `liaison-md:` links the views resolve with [MarkdownTap].
enum MarkdownInlineText {
    static func attributed(_ text: String, links: MarkdownLinks, labels: MarkdownLabels) -> AttributedString {
        var out = AttributedString()
        let marks = MdInlineCompanion.shared
        for run in MarkdownInline.shared.parse(text: text) {
            switch onEnum(of: run) {
            case .text(let t):
                var piece = AttributedString(t.text)
                let m = Int(t.marks)
                var font = Font.body
                if m & Int(marks.BOLD) != 0 { font = font.bold() }
                if m & Int(marks.ITALIC) != 0 { font = font.italic() }
                if m & Int(marks.CODE) != 0 {
                    font = font.monospaced()
                    piece.backgroundColor = Color(uiColor: .tertiarySystemFill)
                }
                if m & (Int(marks.BOLD) | Int(marks.ITALIC) | Int(marks.CODE)) != 0 { piece.inlinePresentationIntent = intent(m) }
                if m & Int(marks.STRIKE) != 0 { piece.strikethroughStyle = .single }
                if m & Int(marks.UNDERLINE) != 0 { piece.underlineStyle = .single }
                if let href = t.href, let url = MarkdownTap.url("link", href) {
                    piece.link = url
                    piece.underlineStyle = .single
                }
                out += piece
            case .mention(let mention):
                out += chip(InlineTokens.shared.chipText(ref: mention.ref, label: mention.label), tap: MarkdownTap.url("mention", mention.ref))
            case .pageLink(let page):
                if let title = links.pageTitle(page.id), !title.isEmpty {
                    out += chip(title, tap: MarkdownTap.url("page", page.id))
                } else {
                    var piece = chip(labels.pageUnavailable, tap: nil)
                    piece.inlinePresentationIntent = .emphasized
                    out += piece
                }
            case .fileRef(let file):
                out += chip(labels.file, tap: MarkdownTap.url("file", file.id))
            case .remoteImage:
                var piece = AttributedString(labels.remoteImage)
                piece.inlinePresentationIntent = .emphasized
                piece.foregroundColor = Color.secondary
                out += piece
            case .lineBreak:
                out += AttributedString("\n")
            }
        }
        return out
    }

    private static func intent(_ m: Int) -> InlinePresentationIntent {
        let marks = MdInlineCompanion.shared
        var i: InlinePresentationIntent = []
        if m & Int(marks.BOLD) != 0 { i.insert(.stronglyEmphasized) }
        if m & Int(marks.ITALIC) != 0 { i.insert(.emphasized) }
        if m & Int(marks.CODE) != 0 { i.insert(.code) }
        return i
    }

    /// A token as a chip: a soft fill, never an alarm colour.
    private static func chip(_ label: String, tap: URL?) -> AttributedString {
        var piece = AttributedString(label)
        piece.backgroundColor = LiaisonColor.accentWash
        piece.foregroundColor = LiaisonColor.accent
        if let tap { piece.link = tap }
        return piece
    }
}

/// The `liaison-md:<kind>?v=<payload>` links of a reader's text, and what opening one does.
enum MarkdownTap {
    static func url(_ kind: String, _ payload: String) -> URL? {
        var c = URLComponents()
        c.scheme = "liaison-md"
        c.host = kind
        c.queryItems = [URLQueryItem(name: "v", value: payload)]
        return c.url
    }

    static func open(_ url: URL, _ links: MarkdownLinks) -> OpenURLAction.Result {
        guard url.scheme == "liaison-md",
              let value = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "v" })?.value
        else { return .systemAction }
        switch url.host {
        case "link":
            if MarkdownInline.shared.isSafeHref(href: value), let target = URL(string: value) { links.onOpenLink(target) }
        case "mention": links.onOpenMention(value)
        case "page": links.onOpenPage(value)
        case "file": links.onOpenFile(value)
        default: break
        }
        return .handled
    }
}

/// A page body read (web `MarkdownContent` / the document reader): headings, paragraphs,
/// lists with tickable boxes (`onToggleTask`: the host saves the edit), quotes, callouts,
/// code, tables, rules. Raw HTML is shown as its text, never as markup; a web image is never
/// loaded. `file` draws an embedded file (an image thumb, a card); nil: a chip.
struct MarkdownView<FileView: View>: View {
    let markdown: String
    let links: MarkdownLinks
    var onToggleTask: ((MarkdownDocument, Int64, Int) -> Void)?
    let file: ((String) -> FileView)?

    var body: some View {
        let doc = MarkdownDocument.companion.open(markdown: markdown)
        VStack(alignment: .leading, spacing: 10) {
            ForEach(doc.visibleBlocks, id: \.id) { block in
                ReadBlock(block: block, links: links, file: file, onToggle: onToggleTask.map { t in { index in t(doc, block.id, index) } })
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(SharedTags.markdown)
    }
}

extension MarkdownView where FileView == EmptyView {
    init(markdown: String, links: MarkdownLinks, onToggleTask: ((MarkdownDocument, Int64, Int) -> Void)? = nil) {
        self.init(markdown: markdown, links: links, onToggleTask: onToggleTask, file: nil)
    }
}

/// One block as a reader sees it (also the locked blocks of the editor).
struct ReadBlock<FileView: View>: View {
    let block: EditorBlock
    let links: MarkdownLinks
    let file: ((String) -> FileView)?
    let onToggle: ((Int) -> Void)?
    private let labels = MarkdownLabels()

    var body: some View {
        content
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier(SharedTags.block(block.id))
    }

    @ViewBuilder
    private var content: some View {
        switch block.kind {
        case .heading, .setextHeading:
            let text = (block.segments?.first?.text ?? "").replacingOccurrences(of: "\n", with: " ")
            styled(text.trimmingTrailing("# "))
                .font(Self.headingFont(Int(block.headingLevel?.int32Value ?? 1)))
                .accessibilityAddTraits(.isHeader)
        case .paragraph:
            styled(block.segments?.first?.text ?? "")
        case .list:
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array((block.segments ?? []).enumerated()), id: \.offset) { i, seg in
                    ListLine(block: block, index: i, segment: seg, links: links, onToggle: onToggle)
                }
            }
            .accessibilityElement(children: .contain)
        case .quote, .callout:
            let callout = block.kind == .callout
            let lines = (block.segments ?? []).filter { !$0.fixed }.map(\.text).joined(separator: "\n")
            HStack(spacing: 0) {
                if !callout {
                    Rectangle().fill(Color(uiColor: .separator)).frame(width: 3)
                }
                styled(lines)
                    .foregroundStyle(callout ? .primary : .secondary)
                    .padding(.horizontal, 12)
                    .padding(.vertical, callout ? 10 : 2)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .fixedSize(horizontal: false, vertical: true)
            .background(callout ? LiaisonColor.accentWash : .clear, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        case .code:
            Mono(text: block.segments?.dropFirst().first?.text ?? "", muted: false)
        case .rule:
            Divider().padding(.vertical, 6)
        case .table:
            TableBlock(block: block, links: links, labels: labels)
        case .file:
            let tokens = InlineTokens.shared.find(text: block.source).filter { $0.kind == .file }
            let rest = Self.removing(tokens, from: block.source).trimmingCharacters(in: .whitespacesAndNewlines)
            VStack(alignment: .leading, spacing: 6) {
                ForEach(tokens.map(\.ref), id: \.self) { id in
                    if let file { file(id) } else { styled(InlineTokens.shared.fileToken(id: id)) }
                }
                if !rest.isEmpty { styled(rest) }
            }
        case .html, .definition, .unsupported:
            Mono(text: block.source.trimmingCharacters(in: .newlines), muted: true)
        default:
            EmptyView()
        }
    }

    private func styled(_ text: String) -> some View {
        Text(MarkdownInlineText.attributed(text, links: links, labels: labels))
            .fixedSize(horizontal: false, vertical: true)
            .environment(\.openURL, OpenURLAction { MarkdownTap.open($0, links) })
    }

    static func headingFont(_ level: Int) -> Font {
        switch level {
        case 1: .title2.bold()
        case 2: .title3.bold()
        case 3: .headline
        default: .subheadline.bold()
        }
    }

    /// The text of `source` without the tokens (UTF-16 offsets, as the core counts).
    static func removing(_ tokens: [InlineToken], from source: String) -> String {
        let ns = NSMutableString(string: source)
        for t in tokens.reversed() { ns.deleteCharacters(in: NSRange(location: Int(t.start), length: Int(t.end - t.start))) }
        return ns as String
    }
}

private struct ListLine: View {
    let block: EditorBlock
    let index: Int
    let segment: MdSegment
    let links: MarkdownLinks
    let onToggle: ((Int) -> Void)?
    private let labels = MarkdownLabels()

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            if segment.isTaskItem {
                TaskBox(checked: segment.isChecked, label: taskLabel, id: SharedTags.task(block.id, index), enabled: onToggle != nil) { onToggle?(index) }
            } else if let marker = segment.listMarker {
                Text(verbatim: marker.first?.isNumber == true ? marker : "\u{2022}") // native-i18n-ignore: list marker glyph
                    .frame(minWidth: 18, alignment: .leading)
                    .accessibilityHidden(marker.first?.isNumber != true)
            } else {
                Color.clear.frame(width: 18, height: 1)
            }
            Text(MarkdownInlineText.attributed(segment.text, links: links, labels: labels))
                .foregroundStyle(segment.isChecked ? .secondary : .primary)
                .fixedSize(horizontal: false, vertical: true)
                .environment(\.openURL, OpenURLAction { MarkdownTap.open($0, links) })
        }
        .padding(.leading, CGFloat(segment.depth) * 16)
    }

    private var taskLabel: String {
        if segment.text.trimmingCharacters(in: .whitespaces).isEmpty { return SharedText.text("kernel.editor.checkboxEmpty") }
        let plain = MarkdownInline.shared.plainText(text: segment.text, pageTitle: links.pageTitle, pageFallback: labels.pageUnavailable, fileLabel: labels.file)
        return SharedText.format("kernel.editor.checkboxLabel", plain)
    }
}

/// A task item's box: a toggle (VoiceOver reads its state) labelled "Done: <text>".
struct TaskBox: View {
    let checked: Bool
    let label: String
    let id: String
    let enabled: Bool
    let onToggle: () -> Void

    var body: some View {
        Toggle(isOn: Binding(get: { checked }, set: { _ in onToggle() })) { Text(verbatim: label) }
            .toggleStyle(BoxToggleStyle())
            .disabled(!enabled)
            .accessibilityIdentifier(id)
    }

    private struct BoxToggleStyle: ToggleStyle {
        func makeBody(configuration: Configuration) -> some View {
            Button { configuration.isOn.toggle() } label: {
                Image(systemName: configuration.isOn ? "checkmark.square.fill" : "square")
                    .font(.title3)
                    .foregroundStyle(configuration.isOn ? LiaisonColor.accent : .secondary)
                    .frame(minWidth: 32, minHeight: 32)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityRepresentation { Toggle(isOn: configuration.$isOn) { configuration.label } }
        }
    }
}

struct Mono: View {
    let text: String
    let muted: Bool

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            Text(verbatim: text)
                .font(.callout.monospaced())
                .foregroundStyle(muted ? .secondary : .primary)
                .fixedSize()
                .padding(12)
        }
        .background(LiaisonColor.wellBackground, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}

/// A GFM table, drawn read-only, scrolling sideways (its text edits in source mode).
private struct TableBlock: View {
    let block: EditorBlock
    let links: MarkdownLinks
    let labels: MarkdownLabels

    var body: some View {
        let rows = block.source.components(separatedBy: .newlines).filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
            .enumerated().compactMap { i, line in i == 1 ? nil : Self.cells(line) }
        ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.offset) { r, cells in
                    GridRow {
                        ForEach(Array(cells.enumerated()), id: \.offset) { _, cell in
                            Text(MarkdownInlineText.attributed(cell, links: links, labels: labels))
                                .font(r == 0 ? .subheadline.weight(.semibold) : .subheadline)
                                .frame(minWidth: 72, maxWidth: 220, alignment: .leading)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 8)
                                .environment(\.openURL, OpenURLAction { MarkdownTap.open($0, links) })
                        }
                    }
                    if r == 0 { Divider().gridCellUnsizedAxes(.horizontal) }
                }
            }
            .padding(4)
        }
        .background(LiaisonColor.wellBackground, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    /// A table row's cells: split on unescaped pipes, the outer pipes dropped.
    static func cells(_ line: String) -> [String] {
        var out: [String] = []
        var cur = ""
        let t = line.trimmingCharacters(in: .whitespaces)
        var it = Array(t)
        var i = 0
        while i < it.count {
            let c = it[i]
            if c == "\\", i + 1 < it.count, it[i + 1] == "|" {
                cur.append("|")
                i += 2
                continue
            }
            if c == "|" {
                out.append(cur.trimmingCharacters(in: .whitespaces))
                cur = ""
            } else {
                cur.append(c)
            }
            i += 1
        }
        out.append(cur.trimmingCharacters(in: .whitespaces))
        if t.hasPrefix("|") { out.removeFirst() }
        if t.hasSuffix("|"), !out.isEmpty { out.removeLast() }
        it.removeAll()
        return out
    }
}

private extension String {
    func trimmingTrailing(_ chars: String) -> String {
        var s = self
        while let last = s.last, chars.contains(last) { s.removeLast() }
        return s
    }
}
