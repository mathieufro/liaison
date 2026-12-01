// SPDX-License-Identifier: FSL-1.1-ALv2
import QuickLook
import SwiftUI
import UIKit
@preconcurrency import LiaisonCore

/// What a person may do with a saved file (charter ui:attachments "Actions"): open in the
/// system viewer, share out, save to the device, print, and delete when the host allows it
/// (`delete` nil: no Delete offered). Each fetches a fresh download URL ([FileOpener]).
struct FileActions {
    let open: (AttachmentItem) -> Void
    let share: (AttachmentItem) -> Void
    let save: (AttachmentItem) -> Void
    let print: (AttachmentItem) -> Void
    var delete: ((AttachmentItem) -> Void)?
}

/// Why a file action did nothing: the host shows it as a calm toast.
enum FileProblem: Error, Equatable {
    case offline, downloadFailed, noViewer

    var text: String {
        switch self {
        case .offline: SharedText.text("native.sharedFiles.offlineDownload")
        case .downloadFailed: SharedText.text("kernel.filesUi.downloadFailed")
        case .noViewer: SharedText.text("native.sharedFiles.noViewer")
        }
    }
}

/// A saved file's bytes on the device: the server's through the core, or a stand-in.
@MainActor
protocol FileFetching: AnyObject {
    /// The file as a local copy (thumbnail: its preview when there is one), or why not.
    func fetch(_ item: AttachmentItem, thumbnail: Bool) async -> Result<URL, FileProblem>
}

/// The core's files client on one server (charter ui:attachments): a fresh download URL per
/// open ([FilesClient.download], the bearer only to the server's own origin); the bytes land
/// in the person's attachment folder of this server ([AttachmentFiles], wiped at sign-out
/// and server switch). Offline, a file opened before opens from that folder; any other
/// refuses with the offline message.
@MainActor
final class CoreFileFetcher: FileFetching {
    let files: FilesClient
    private let folder: URL

    init(files: FilesClient, server: String, userId: String) {
        self.files = files
        folder = AttachmentFiles.folder(server: server, userId: userId)
    }

    func fetch(_ item: AttachmentItem, thumbnail: Bool) async -> Result<URL, FileProblem> {
        let local = AttachmentFiles.localURL(in: folder, fileId: item.id, thumbnail: thumbnail, filename: item.name)
        do {
            let bytes = try await files.download(fileId: item.id, thumbnail: thumbnail)
            try SwiftBytes.shared.data(bytes: bytes.bytes).write(to: local, options: .atomic)
            return .success(local)
        } catch {
            if CoreFailure.from(error) == .offline {
                return FileManager.default.fileExists(atPath: local.path) ? .success(local) : .failure(.offline)
            }
            return .failure(.downloadFailed)
        }
    }
}

/// Bytes to and from a URL over URLSession for the core ([CallbackFileTransport]): the core
/// decides where and with which headers (the bearer only to the server's own origin); a
/// redirect off that origin drops the bearer ([BearerGuard]).
enum URLSessionFileTransport {
    static func make(session: URLSession = BearerGuard.session) -> CallbackFileTransport {
        CallbackFileTransport(
            putBytes: { url, bytes, contentType, headers, onProgress, done in
                // The core's callbacks are safe from any thread (only the first answer counts).
                let answer = Unchecked(done)
                guard let target = URL(string: url) else { _ = done(KotlinInt(int: 0)); return }
                var request = URLRequest(url: target)
                request.httpMethod = "PUT"
                request.setValue(contentType, forHTTPHeaderField: "Content-Type")
                for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
                let task = session.uploadTask(with: request, from: SwiftBytes.shared.data(bytes: bytes) as Data) { _, response, error in
                    let status = error == nil ? Int32((response as? HTTPURLResponse)?.statusCode ?? 0) : 0
                    DispatchQueue.main.async { _ = answer.value(KotlinInt(int: status)) }
                }
                task.delegate = ProgressRelay(onProgress)
                task.resume()
            },
            getBytes: { url, headers, done in
                let answer = Unchecked(done)
                guard let target = URL(string: url) else { _ = done(KotlinInt(int: 0), nil); return }
                var request = URLRequest(url: target)
                for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
                session.dataTask(with: request) { data, response, error in
                    let status = error == nil ? Int32((response as? HTTPURLResponse)?.statusCode ?? 0) : 0
                    let body = Unchecked(data.map { SwiftBytes.shared.of(data: $0) })
                    DispatchQueue.main.async { _ = answer.value(KotlinInt(int: status), status == 0 ? nil : body.value) }
                }
                .resume()
            }
        )
    }

    /// A value handed across threads that is safe there by construction (the core's callbacks).
    private final class Unchecked<T>: @unchecked Sendable {
        let value: T
        init(_ value: T) { self.value = value }
    }

    /// Hands URLSession's upload progress to the core (0 to 1).
    private final class ProgressRelay: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
        nonisolated(unsafe) let onProgress: (KotlinDouble) -> KotlinUnit
        init(_ onProgress: @escaping (KotlinDouble) -> KotlinUnit) { self.onProgress = onProgress }

        func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
            guard totalBytesExpectedToSend > 0 else { return }
            let fraction = Double(totalBytesSent) / Double(totalBytesExpectedToSend)
            DispatchQueue.main.async { _ = self.onProgress(KotlinDouble(value: fraction)) }
        }

        // A task delegate takes the redirects too: the bearer still never leaves the origin.
        func urlSession(
            _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
        ) {
            completionHandler(BearerPolicy.redirected(request, from: task.originalRequest?.url))
        }
    }
}

/// A URLSession that strips the bearer from a redirect off the origin it was sent to.
enum BearerGuard {
    static let session: URLSession = URLSession(configuration: .default, delegate: BearerRedirectGuard(), delegateQueue: nil)
}

/// Images for thumbs and the lightbox, from [FileFetching] (the attachment folder doubles as
/// the offline cache), held in memory while the app runs.
@MainActor
final class FetchedImages: AttachmentImageLoading {
    private let fetcher: FileFetching
    private let cache = NSCache<NSString, UIImage>()

    init(fetcher: FileFetching) { self.fetcher = fetcher }

    func image(_ item: AttachmentItem, thumbnail: Bool) async -> UIImage? {
        let key = "\(item.id)-\(thumbnail)" as NSString
        if let hit = cache.object(forKey: key) { return hit }
        guard case .success(let url) = await fetcher.fetch(item, thumbnail: thumbnail),
              let image = UIImage(contentsOfFile: url.path) else { return nil }
        cache.setObject(image, forKey: key)
        return image
    }
}

/// The file actions of one surface over a [FileFetching]: Open in Quick Look, the image
/// lightbox, Share (the system share sheet), Save to Files (the export picker: no photo
/// library permission), Print. A problem shows as a toast the host binds ([toast]).
@MainActor
@Observable
final class FileActionsModel {
    let fetcher: FileFetching
    let images: AttachmentImageLoading
    /// The local copy Quick Look shows.
    var previewURL: URL?
    /// The lightbox's images and the one it opens on.
    var lightbox: Lightbox?
    var toast: ToastMessage?
    /// The file an action is fetching (a row shows progress).
    private(set) var busy: String?

    struct Lightbox: Identifiable {
        let id = UUID()
        let images: [AttachmentItem]
        let start: Int
    }

    init(fetcher: FileFetching, images: AttachmentImageLoading? = nil) {
        self.fetcher = fetcher
        self.images = images ?? FetchedImages(fetcher: fetcher)
    }

    func actions(delete: ((AttachmentItem) -> Void)? = nil) -> FileActions {
        FileActions(
            open: { [weak self] item in self?.open(item) },
            share: { [weak self] item in self?.run(item) { SystemSheets.share($0) } },
            save: { [weak self] item in self?.run(item) { SharedSheets.save($0) } },
            print: { [weak self] item in self?.run(item) { SystemSheets.print($0, name: item.name) } },
            delete: delete
        )
    }

    /// An image opens the lightbox; any other file Quick Look, when it can show it.
    func open(_ item: AttachmentItem) {
        if item.isImage {
            lightbox = Lightbox(images: [item], start: 0)
            return
        }
        run(item) { [weak self] url in
            if QLPreviewController.canPreview(url as NSURL) {
                self?.previewURL = url
            } else {
                self?.toast = ToastMessage(text: FileProblem.noViewer.text, systemImage: "exclamationmark.triangle")
            }
        }
    }

    func openImages(_ images: [AttachmentItem], at index: Int) {
        lightbox = Lightbox(images: images, start: index)
    }

    private func run(_ item: AttachmentItem, then: @escaping (URL) -> Void) {
        Task {
            busy = item.id
            defer { busy = nil }
            switch await fetcher.fetch(item, thumbnail: false) {
            case .success(let url): then(url)
            case .failure(let problem): toast = ToastMessage(text: problem.text, systemImage: "exclamationmark.triangle")
            }
        }
    }
}

extension View {
    /// Hosts what [FileActionsModel] opens: Quick Look, the lightbox and the toast.
    func fileActionsHost(_ model: FileActionsModel) -> some View {
        modifier(FileActionsHost(model: model))
    }
}

private struct FileActionsHost: ViewModifier {
    @Bindable var model: FileActionsModel

    func body(content: Content) -> some View {
        content
            .quickLookPreview($model.previewURL)
            .fullScreenCover(item: $model.lightbox) { box in
                ImageLightbox(images: box.images, start: box.start, loader: model.images, actions: model.actions()) {
                    model.lightbox = nil
                }
            }
            .toast($model.toast)
    }
}

/// Save to Files: the system's export picker (a copy; no storage permission).
@MainActor
enum SharedSheets {
    static func save(_ url: URL) {
        guard let top = SystemSheets.topController() else { return }
        let picker = UIDocumentPickerViewController(forExporting: [url], asCopy: true)
        top.present(picker, animated: true)
    }
}

/// The shared components' clients on one signed-in server.
@MainActor
enum SharedClients {
    /// The core's files client over URLSession (bearer only to the server's own origin).
    static func files(api: LiaisonApi) -> FilesClient { FilesClient(api: api, transport: URLSessionFileTransport.make()) }

    /// File actions over the core, caching in the person's attachment folder of this server.
    static func fileActions(api: LiaisonApi, server: String, userId: String) -> FileActionsModel {
        FileActionsModel(fetcher: CoreFileFetcher(files: files(api: api), server: server, userId: userId))
    }
}
