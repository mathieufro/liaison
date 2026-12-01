// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
@preconcurrency import LiaisonCore

/// The files staged on one draft, for SwiftUI: the core's [StagedUploads] (each file uploads
/// at once, fails with a reason it can retry, can be removed; a send waits for the uploads
/// and never carries a removed file) on its main-thread host, its state mirrored here.
@MainActor
@Observable
final class StagedUploadsModel {
    private(set) var state = StagedUploadsState(files: [], discarding: 0, sendQueued: false)
    @ObservationIgnored private let host: StagedUploadsHost

    init(host: StagedUploadsHost) {
        self.host = host
        host.watch { [weak self] next in
            MainActor.assumeIsolated { self?.state = next }
        }
    }

    /// The draft's files go to `target` (or an upload session made for it) through `files`.
    convenience init(files: FilesClient, target: FileTarget, inline: Bool = false) {
        self.init(host: StagedUploadsHost.companion.forFiles(files: files, target: target, inline: inline))
    }

    isolated deinit { host.close() }

    var maxBytes: Int64 { host.uploads.maxBytes }

    @discardableResult
    func add(_ picked: PickedAttachment) -> String {
        host.uploads.add(file: LiaisonCore.PickedFile(name: picked.name, mimeType: picked.mimeType, bytes: SwiftBytes.shared.of(data: picked.data)))
    }

    @discardableResult
    func addTooLarge(name: String, mimeType: String, size: Int64) -> String {
        host.uploads.addTooLarge(name: name, mimeType: mimeType, sizeBytes: size)
    }

    func retry(_ localId: String) { host.uploads.retry(localId: localId) }

    func remove(_ localId: String) { host.uploads.remove(localId: localId) }

    /// Sends with the staged files once they are uploaded ("Queued" meanwhile); pressing
    /// again while queued cancels. `onFailed`: a file failed meanwhile, nothing was sent.
    func send(onFailed: @escaping () -> Void, onReady: @escaping ([String]) -> Void) {
        if state.sendQueued {
            host.uploads.cancelSend()
            return
        }
        host.send(onFailed: onFailed, onReady: onReady)
    }

    func clear() { host.uploads.clear() }
}
