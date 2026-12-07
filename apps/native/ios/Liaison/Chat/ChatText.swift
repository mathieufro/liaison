// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore
import SwiftUI

/// Message text as the server stores it (Markdown with `@[Name](user:<id>)` and
/// `@[Name](agent:<id>)` mention tokens, `#[Title](thread:<id>)` thread links), turned into
/// what the screens show. Port of packages/shared/src/threads/plain-text.ts (previews) and
/// the web's mention chips.
enum ChatText {
    /// A mention or thread token: sigil, label (with `\]` escapes), target.
    private static let token = try! NSRegularExpression(pattern: #"([@#])\[((?:[^\]\\]|\\.)+)\]\(([^)\s]+)\)"#)
    private static let link = try! NSRegularExpression(pattern: #"!?\[([^\]]+)\]\([^)\s]*\)"#)
    private static let emphasis = try! NSRegularExpression(pattern: #"(\*\*|__|~~|`)(.+?)\1"#)

    private static func unescape(_ label: String) -> String {
        label.replacingOccurrences(of: #"\\([\]\\\[])"#, with: "$1", options: .regularExpression)
    }

    /// A mention's text as the chip reads it: the sigil from the target ("@" people, agents
    /// and approvals, "#" everything else), never the stored one; a label that already carries
    /// it is kept (core `InlineTokens.chipText`, shared `mentionChipLabel`).
    static func mentionLabel(target: String, label: String) -> String {
        InlineTokens.shared.chipText(ref: target, label: label)
    }

    /// One line of plain text for a list preview or a notification: tokens read `@Name` or
    /// `#label` (sigil from the target),
    /// links their text, emphasis markers dropped, whitespace collapsed.
    static func plain(_ content: String) -> String {
        var text = replace(token, in: content) { groups in mentionLabel(target: groups[3], label: unescape(groups[2])) }
        text = replace(link, in: text) { $0[1] }
        text = replace(emphasis, in: text) { $0[2] }
        return text.split(whereSeparator: \.isNewline)
            .map { line in
                line.replacingOccurrences(of: #"^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)"#, with: "", options: .regularExpression)
            }
            .joined(separator: " ")
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
    }

    /// The mention token the composer inserts for a person or an agent.
    static func mentionToken(_ candidate: MentionCandidate) -> String {
        let label = candidate.label.replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "]", with: "\\]").replacingOccurrences(of: "[", with: "\\[")
        let sigil = candidate.kind == .thread ? "#" : "@"
        return "\(sigil)[\(label)](\(candidate.kind.rawValue):\(candidate.id))"
    }

    /// A segment of a message body: plain Markdown text, or a mention chip.
    enum Segment: Equatable {
        case text(String)
        case mention(label: String, target: String)
    }

    static func segments(_ content: String) -> [Segment] {
        let ns = content as NSString
        var out: [Segment] = []
        var cursor = 0
        for match in token.matches(in: content, range: NSRange(location: 0, length: ns.length)) {
            if match.range.location > cursor {
                out.append(.text(ns.substring(with: NSRange(location: cursor, length: match.range.location - cursor))))
            }
            let target = ns.substring(with: match.range(at: 3))
            let label = mentionLabel(target: target, label: unescape(ns.substring(with: match.range(at: 2))))
            out.append(.mention(label: label, target: target))
            cursor = match.range.location + match.range.length
        }
        if cursor < ns.length { out.append(.text(ns.substring(from: cursor))) }
        return out
    }

    /// Parsed bodies, so a row scrolled back into view does not parse its Markdown again.
    @MainActor private static var attributedCache: [String: AttributedString] = [:]

    /// The message body for a `Text`: inline Markdown, mentions as accent chips (cached).
    @MainActor
    static func attributed(_ content: String) -> AttributedString {
        if let hit = attributedCache[content] { return hit }
        let made = parse(content)
        if attributedCache.count > 2000 { attributedCache.removeAll(keepingCapacity: true) }
        attributedCache[content] = made
        return made
    }

    private static func parse(_ content: String) -> AttributedString {
        var result = AttributedString()
        for segment in segments(content) {
            switch segment {
            case .text(let text):
                let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
                result += (try? AttributedString(markdown: text, options: options)) ?? AttributedString(text)
            case .mention(let label, _):
                var chip = AttributedString(label)
                chip.foregroundColor = LiaisonColor.accent
                chip.backgroundColor = LiaisonColor.accentWash
                chip.inlinePresentationIntent = .stronglyEmphasized
                result += chip
            }
        }
        return result
    }

    /// The `@query` being typed at the end of `text` (after a space or at the start), if any.
    static func mentionQuery(in text: String) -> String? {
        guard let at = text.lastIndex(of: "@") else { return nil }
        if at != text.startIndex {
            let before = text[text.index(before: at)]
            guard before.isWhitespace || before.isNewline else { return nil }
        }
        let query = String(text[text.index(after: at)...])
        guard !query.contains(where: { $0.isNewline }), query.count <= 40,
              !query.hasPrefix(" "), query.split(separator: " ").count <= 2 else { return nil }
        return query
    }

    /// `text` with its trailing `@query` replaced by the candidate's token and a space.
    static func insertMention(_ candidate: MentionCandidate, into text: String) -> String {
        guard let at = text.lastIndex(of: "@") else { return text + mentionToken(candidate) + " " }
        return String(text[..<at]) + mentionToken(candidate) + " "
    }

    private static func replace(_ regex: NSRegularExpression, in text: String, with build: ([String]) -> String) -> String {
        let ns = text as NSString
        var out = ""
        var cursor = 0
        for match in regex.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: cursor, length: match.range.location - cursor))
            let groups = (0..<match.numberOfRanges).map { i -> String in
                let r = match.range(at: i)
                return r.location == NSNotFound ? "" : ns.substring(with: r)
            }
            out += build(groups)
            cursor = match.range.location + match.range.length
        }
        out += ns.substring(from: cursor)
        return out
    }
}
