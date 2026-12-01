// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
import SwiftUI

/// A composer's dictation and magic wand (web ComposerAssist): the mic shows only when the
/// server's capabilities say dictation is on; a take's text lands at the caret held since
/// it began; the wand replaces exactly the region it proofread, and only when that region
/// was not edited while it ran.
@Observable
@MainActor
final class ComposerAssist {
    let dictation: DictationController
    private let workspace: WorkspaceClient
    /// The composer's text (read and written through these, so the assist never holds a copy).
    private let getText: () -> String
    private let setText: (String) -> Void

    private(set) var dictationAvailable = false
    /// The field's selection, in characters (the wand's region, the take's caret).
    var selection: Range<Int>?
    private(set) var proofreading = false
    /// "Couldn't improve the text. Please try again." (calm, under the field).
    var wandFailed = false
    /// What the take saw when it began.
    private var heldText = ""
    private var heldCaret = 0

    init(workspace: WorkspaceClient, dictation: DictationController, getText: @escaping () -> String, setText: @escaping (String) -> Void) {
        self.workspace = workspace
        self.dictation = dictation
        self.getText = getText
        self.setText = setText
    }

    /// The capabilities: the mic shows only when dictation is on for this server.
    func load() async {
        dictationAvailable = (try? await workspace.assistCapabilities().dictation) ?? false
    }

    /// The mic button.
    func startDictation() async {
        heldText = getText()
        heldCaret = selection?.lowerBound ?? heldText.count
        await dictation.tapMic { [weak self] text in self?.insert(text) }
    }

    private func insert(_ text: String) {
        let current = getText()
        let caret = selection?.lowerBound ?? current.count
        let (joined, after) = DictationInsert.into(text: current, caret: caret, heldText: heldText, heldCaret: heldCaret, inserting: text)
        setText(joined)
        selection = after..<after
    }

    /// The magic wand: the selection, else the whole field.
    func proofread() async {
        guard !proofreading else { return }
        let original = getText()
        let region = ProofreadFix.region(of: original, selection: selection)
        let chars = Array(original)
        let part = String(chars[region])
        guard !part.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        proofreading = true
        wandFailed = false
        defer { proofreading = false }
        do {
            let fixed = try await workspace.proofread(part, html: false)
            let fix = ProofreadFix(original: original, from: region.lowerBound, to: region.upperBound, fixed: fixed)
            // Typing during the call is kept; an edit inside the region refuses the fix.
            guard let applied = fix.apply(to: getText()) else {
                wandFailed = true
                return
            }
            setText(applied.text)
            selection = applied.range
        } catch {
            wandFailed = true
        }
    }

    /// Leaving the screen, the app going to the background: the take is dropped.
    func leave() { dictation.discard() }
}

extension TextSelection {
    /// The selection as character offsets into `text`.
    func offsets(in text: String) -> Range<Int>? {
        switch indices {
        case .selection(let range):
            guard range.lowerBound <= text.endIndex, range.upperBound <= text.endIndex else { return nil }
            let lower = text.distance(from: text.startIndex, to: range.lowerBound)
            return lower..<(lower + text.distance(from: range.lowerBound, to: range.upperBound))
        default:
            return nil
        }
    }

    /// A selection at character offsets of `text`.
    static func at(_ range: Range<Int>, in text: String) -> TextSelection {
        let count = text.count
        let lower = text.index(text.startIndex, offsetBy: min(range.lowerBound, count))
        let upper = text.index(text.startIndex, offsetBy: min(range.upperBound, count))
        return range.isEmpty ? TextSelection(insertionPoint: lower) : TextSelection(range: lower..<upper)
    }
}
