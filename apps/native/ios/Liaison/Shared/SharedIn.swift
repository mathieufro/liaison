// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
import SwiftUI

/// Files another app handed to Liaison (the share sheet's "Liaison" from Files or Photos, or
/// "Open in"), waiting for the person to pick the conversation they go to. Each arrives as a
/// file URL the system copied into the app's Inbox; it is moved at once to the app's own
/// temporary folder, so the Inbox holds nothing and a sign-out or Cancel deletes the copies.
@MainActor @Observable
final class SharedInbox {
    static let shared = SharedInbox()

    /// At most this many files wait at once; a further one replaces nothing and is dropped.
    static let maxFiles = 10

    struct File: Equatable {
        let url: URL
        let filename: String
    }

    private(set) var pending: [File] = []
    private let folder: URL

    init(folder: URL = FileManager.default.temporaryDirectory.appendingPathComponent("shared-in", isDirectory: true)) {
        self.folder = folder
    }

    /// Takes [url] (a file URL the system handed over) into the inbox; false when it is not a file or cannot be read.
    @discardableResult
    func receive(_ url: URL) -> Bool {
        guard url.isFileURL, pending.count < Self.maxFiles else { return false }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let name = url.lastPathComponent.isEmpty ? "file" : url.lastPathComponent
        let target = folder.appendingPathComponent(UUID().uuidString, isDirectory: true).appendingPathComponent(name)
        do {
            try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
            // A copy the system left in the app's Inbox is moved (the Inbox stays empty); any other is copied.
            if isInbox(url) {
                try FileManager.default.moveItem(at: url, to: target)
            } else {
                try FileManager.default.copyItem(at: url, to: target)
            }
        } catch {
            return false
        }
        pending.append(File(url: target, filename: name))
        return true
    }

    /// The waiting files, handed over once (the caller deletes each after reading it).
    func take() -> [File] {
        let files = pending
        pending = []
        return files
    }

    /// Drops what waits and deletes the copies (Cancel, sign-out).
    func cancel() {
        pending = []
        try? FileManager.default.removeItem(at: folder)
    }

    /// Deletes one taken file's copy.
    func discard(_ file: File) {
        try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent())
    }

    private func isInbox(_ url: URL) -> Bool {
        guard let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else { return false }
        return url.standardizedFileURL.path.hasPrefix(documents.appendingPathComponent("Inbox").standardizedFileURL.path)
    }
}

extension LiaisonStrings {
    /// "Pick a conversation to send 2 files to" (`native.shareIn.pickFiles`).
    static func shareInPick(_ count: Int) -> String {
        String.localizedStringWithFormat(NSLocalizedString("native.shareIn.pickFiles", comment: ""), count)
    }
}

/// Chats' banner while shared files wait: how many, and Cancel.
struct SharedInBanner: View {
    let count: Int
    let onCancel: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "square.and.arrow.down")
                .foregroundStyle(LiaisonColor.accent)
                .accessibilityHidden(true)
            Text(LiaisonStrings.shareInPick(count))
                .font(.subheadline)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
            Button("kernel.common.cancel", action: onCancel)
                .accessibilityIdentifier("chats-share-cancel")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
        .padding(.horizontal, 16)
        .padding(.vertical, 4)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chats-share")
    }
}
