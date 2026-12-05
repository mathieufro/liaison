// SPDX-License-Identifier: FSL-1.1-ALv2
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers
@preconcurrency import LiaisonCore

/// Catalog copy of the shared components by key (keys of apps/native/strings/keys.json),
/// placeholders filled in order (`%1$@`, `%2$@`).
enum SharedText {
    static func text(_ key: String) -> String { NSLocalizedString(key, comment: "") }

    /// [key]'s copy, or [fallback] when the catalog has no such key (a label the server names).
    static func textOr(_ key: String, _ fallback: String) -> String {
        let found = NSLocalizedString(key, comment: "")
        return found == key ? fallback : found
    }

    static func format(_ key: String, _ args: String...) -> String {
        String(format: NSLocalizedString(key, comment: ""), arguments: args.map { $0 as CVarArg })
    }

    /// A plural with an integer count (`%1$lld`).
    static func count(_ key: String, _ n: Int) -> String {
        String.localizedStringWithFormat(NSLocalizedString(key, comment: ""), n)
    }
}

/// A file as every surface shows it: a message's, a ticket's, a page's (web `AttachmentCard` props).
struct AttachmentItem: Identifiable, Hashable, Sendable {
    let id: String
    let name: String
    let mimeType: String
    let sizeBytes: Int64

    var kind: FileKind { FileKind.companion.of(filename: name, mimeType: mimeType) }
    var isImage: Bool { kind == .image }

    init(id: String, name: String, mimeType: String, sizeBytes: Int64) {
        self.id = id
        self.name = name
        self.mimeType = mimeType
        self.sizeBytes = sizeBytes
    }

    /// From the core's list of an entity's files (`GET /api/files`).
    init(_ file: ListFilesDataItem) {
        self.init(id: file.id, name: file.filename, mimeType: file.mimeType, sizeBytes: Int64(file.sizeBytes))
    }

    var sizeText: String { ByteCountFormatter.string(fromByteCount: sizeBytes, countStyle: .file) }
}

/// The SF Symbol of a file kind (web `file-icons.ts`).
func fileSymbol(_ kind: FileKind) -> String {
    switch kind {
    case .image: "photo"
    case .video: "film"
    case .audio: "waveform"
    case .pdf: "doc.richtext"
    case .document: "doc.text"
    case .spreadsheet: "tablecells"
    case .presentation: "rectangle.on.rectangle"
    case .archive: "doc.zipper"
    case .code: "chevron.left.forwardslash.chevron.right"
    case .text: "doc.plaintext"
    default: "doc"
    }
}

/// Why a file was not added, in the person's words (web `uploadRefusal`, `kernel.filesUi.attachmentFailed`).
func refusalText(_ name: String, _ refusal: UploadRefusal?) -> String {
    guard let refusal else { return SharedText.text("kernel.filesUi.attachmentFailedGeneric") }
    switch onEnum(of: refusal) {
    case .tooLarge(let r):
        if let limit = r.limitMb { return SharedText.format("knowledge.files.tooLargeLimit", name, limit) }
        return SharedText.format("knowledge.files.tooLarge", name)
    case .storageFull: return SharedText.format("knowledge.files.storageFull", name)
    case .storageDown: return SharedText.format("knowledge.files.storageDown", name)
    case .notAllowed: return SharedText.format("knowledge.files.notAllowed", name)
    case .offline: return SharedText.text("native.sharedFiles.offlineUpload")
    case .failed(let f):
        if let reason = f.reason { return SharedText.format("kernel.filesUi.attachmentFailed", reason) }
        return SharedText.text("kernel.filesUi.attachmentFailedGeneric")
    }
}

/// Where a surface's image thumbs and lightbox pictures come from (the server through the
/// core, cached per server and user; a stand-in in tests).
@MainActor
protocol AttachmentImageLoading: AnyObject {
    func image(_ item: AttachmentItem, thumbnail: Bool) async -> UIImage?
}

// ---- strip and cards ---------------------------------------------------------------------

/// The files under a message or a page section (web `AttachmentStrip`): images as thumbs,
/// any other file as a card with its icon, name and size. `onOpenImage` opens the lightbox
/// at that image among the strip's images; `onOpen` opens any other file.
struct AttachmentStrip: View {
    let items: [AttachmentItem]
    let images: AttachmentImageLoading?
    let onOpen: (AttachmentItem) -> Void
    let onOpenImage: ([AttachmentItem], Int) -> Void

    var body: some View {
        if !items.isEmpty {
            let pictures = items.filter(\.isImage)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(items) { item in
                        if item.isImage, let images {
                            ImageThumb(item: item, images: images) {
                                onOpenImage(pictures, pictures.firstIndex(of: item) ?? 0)
                            }
                        } else {
                            AttachmentCard(item: item) { onOpen(item) }
                        }
                    }
                }
                .padding(.vertical, 2)
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(SharedTags.strip)
        }
    }
}

/// A file as a card: type icon, name, size (web `AttachmentCard`).
struct AttachmentCard: View {
    let item: AttachmentItem
    let onTap: () -> Void

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: 10) {
                Image(systemName: fileSymbol(item.kind))
                    .font(.title3)
                    .foregroundStyle(LiaisonColor.accent)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: item.name)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.primary)
                        .lineLimit(3)
                        .multilineTextAlignment(.leading)
                    Text(verbatim: item.sizeText)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .frame(minWidth: 160, maxWidth: 280, alignment: .leading)
            .background(LiaisonColor.wellBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(SharedTags.attachment(item.id))
    }
}

/// An image thumb from the cache-backed loader; "Image not available" when it cannot be read.
struct ImageThumb: View {
    let item: AttachmentItem
    let images: AttachmentImageLoading
    let onTap: () -> Void
    @State private var image: UIImage?
    @State private var missing = false
    @ScaledMetric(relativeTo: .body) private var side: CGFloat = 96

    var body: some View {
        Button(action: onTap) {
            ZStack {
                RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous)
                    .fill(LiaisonColor.wellBackground)
                if let image {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFill()
                } else if missing {
                    Text("knowledge.files.unavailable")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(8)
                }
            }
            .frame(width: side * 1.17, height: side)
            .clipShape(RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: item.name))
        .accessibilityAddTraits(.isImage)
        .accessibilityIdentifier(SharedTags.attachment(item.id))
        .task(id: item.id) {
            let loaded = await images.image(item, thumbnail: true)
            image = loaded
            missing = loaded == nil
        }
    }
}

// ---- staged files ------------------------------------------------------------------------

/// The files staged on a draft (web `StagedAttachmentChips`): progress while uploading, the
/// reason with Retry when one failed, Remove on each, and "Queued" while a send waits.
struct StagedFilesView: View {
    let state: StagedUploadsState
    let onRetry: (String) -> Void
    let onRemove: (String) -> Void

    var body: some View {
        if !state.files.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(state.files, id: \.localId) { file in
                    StagedRow(file: file, onRetry: onRetry, onRemove: onRemove)
                }
                if state.sendQueued {
                    Text("kernel.filesUi.sendQueuedUntilUploaded")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 12)
                        .accessibilityIdentifier(SharedTags.queued)
                        .accessibilityAddTraits(.updatesFrequently)
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(SharedTags.staged)
            .onChange(of: state.sendQueued) { _, queued in
                if queued { AccessibilityNotification.Announcement(SharedText.text("kernel.filesUi.sendQueuedUntilUploaded")).post() }
            }
        }
    }
}

private struct StagedRow: View {
    let file: StagedFile
    let onRetry: (String) -> Void
    let onRemove: (String) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(alignment: .center, spacing: 8))
        layout {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: fileSymbol(file.kind))
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: file.name)
                        .font(.subheadline)
                        .lineLimit(2)
                    detail
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            HStack(spacing: 4) {
                if file.canRetry {
                    Button(action: { onRetry(file.localId) }) { Text("kernel.common.retry2") }
                        .buttonStyle(.glass)
                        .accessibilityIdentifier(SharedTags.stagedRetry(file.localId))
                }
                Button(action: { onRemove(file.localId) }) {
                    Image(systemName: "xmark")
                        .font(.body.weight(.semibold))
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(verbatim: SharedText.format("kernel.filesUi.removeFile", file.name)))
                .accessibilityIdentifier(SharedTags.stagedRemove(file.localId))
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(LiaisonColor.wellBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(SharedTags.staged(file.localId))
    }

    @ViewBuilder
    private var detail: some View {
        switch file.state {
        case .failed:
            Text(verbatim: refusalText(file.name, file.refusal))
                .font(.caption)
                .foregroundStyle(.red)
                .fixedSize(horizontal: false, vertical: true)
        case .uploading:
            Text("kernel.filesUi.uploadingEllipsis")
                .font(.caption)
                .foregroundStyle(.secondary)
            ProgressView(value: file.progress)
                .accessibilityLabel(Text("kernel.filesUi.uploadingEllipsis"))
        default:
            Text(verbatim: ByteCountFormatter.string(fromByteCount: file.sizeBytes, countStyle: .file))
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }
}

/// Where a picked file comes from (S19: each has its usage description).
enum AttachSource { case camera, photos, files }

/// A file the person picked, read once: its name, type and bytes.
struct PickedAttachment {
    let name: String
    let mimeType: String
    let data: Data
}

/// "Attach" (web `AttachmentUploadButton`): a menu with Camera, Photos and Files, each
/// through the system picker. Offline it refuses with the offline message instead
/// (`onOffline`); nothing is queued. Files over `maxBytes` are reported unread (`onTooLarge`).
struct AttachButton: View {
    let offline: Bool
    var maxBytes: Int64 = StagedUploads.companion.DEFAULT_MAX_BYTES
    let onPicked: (PickedAttachment) -> Void
    let onTooLarge: (_ name: String, _ mimeType: String, _ size: Int64) -> Void
    let onOffline: () -> Void

    @State private var showPhotos = false
    @State private var showFiles = false
    @State private var showCamera = false
    @State private var photoItems: [PhotosPickerItem] = []
    @ScaledMetric(relativeTo: .body) private var control: CGFloat = 44

    var body: some View {
        Group {
            if offline {
                Button(action: onOffline) { label }
            } else {
                Menu {
                    if UIImagePickerController.isSourceTypeAvailable(.camera) {
                        Button { showCamera = true } label: { Label("native.conversation.camera", systemImage: "camera") }
                            .accessibilityIdentifier(SharedTags.attachCamera)
                    }
                    Button { showPhotos = true } label: { Label("native.conversation.photos", systemImage: "photo.on.rectangle") }
                        .accessibilityIdentifier(SharedTags.attachPhotos)
                    Button { showFiles = true } label: { Label("native.conversation.files", systemImage: "folder") }
                        .accessibilityIdentifier(SharedTags.attachFiles)
                } label: { label }
            }
        }
        .buttonStyle(.glass)
        .buttonBorderShape(.circle)
        .accessibilityLabel(Text("kernel.filesUi.attach"))
        .accessibilityIdentifier(SharedTags.attach)
        .photosPicker(isPresented: $showPhotos, selection: $photoItems, maxSelectionCount: 10, matching: .any(of: [.images, .videos]))
        .onChange(of: photoItems) { _, items in
            guard !items.isEmpty else { return }
            photoItems = []
            Task { await attachPhotos(items) }
        }
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            guard case .success(let urls) = result else { return }
            for url in urls {
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                read(url, name: url.lastPathComponent, mimeType: UTType(filenameExtension: url.pathExtension)?.preferredMIMEType)
            }
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker { image in
                guard let data = image.jpegData(compressionQuality: 0.85) else { return }
                onPicked(PickedAttachment(name: "photo-\(Int(Date().timeIntervalSince1970)).jpg", mimeType: "image/jpeg", data: data))
            }
            .ignoresSafeArea()
        }
    }

    private var label: some View {
        Image(systemName: "paperclip")
            .font(.body.weight(.semibold))
            .frame(width: control, height: control)
    }

    private func attachPhotos(_ items: [PhotosPickerItem]) async {
        for (index, item) in items.enumerated() {
            let type = item.supportedContentTypes.first
            let name = "photo-\(Int(Date().timeIntervalSince1970))-\(index).\(type?.preferredFilenameExtension ?? "jpg")"
            guard let picked = try? await item.loadTransferable(type: PickedCopy.self) else { continue }
            read(picked.url, name: name, mimeType: type?.preferredMIMEType)
            try? FileManager.default.removeItem(at: picked.url)
        }
    }

    /// The size is checked before the bytes are read (the core refuses a larger file unread).
    private func read(_ url: URL, name: String, mimeType: String?) {
        let mime = mimeType ?? "application/octet-stream"
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize).map { Int64($0) } ?? 0
        if size > maxBytes {
            onTooLarge(name, mime, size)
            return
        }
        guard let data = try? Data(contentsOf: url) else { return }
        onPicked(PickedAttachment(name: name, mimeType: mime, data: data))
    }
}

/// A picked photo or video, copied by the system to a temporary file.
private struct PickedCopy: Transferable {
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .item) { received in
            let copy = FileManager.default.temporaryDirectory
                .appendingPathComponent(UUID().uuidString)
                .appendingPathExtension(received.file.pathExtension)
            try FileManager.default.copyItem(at: received.file, to: copy)
            return PickedCopy(url: copy)
        }
    }
}

// ---- file list ---------------------------------------------------------------------------

/// What an entity's file list shows: still loading, failed (never "No files yet."), or its files.
enum FileListState: Equatable {
    case loading
    case failed
    case loaded([AttachmentItem])
}

/// An entity's files (web `FileList`): one row each with its icon, name and size and a menu
/// (Open, Share, Save, Print, Delete when allowed). Loading draws placeholder rows; a failed
/// load says so with Retry; offline shows what is cached under the calm banner.
struct FileListView: View {
    let state: FileListState
    let offline: Bool
    let actions: FileActions
    let onRetry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if offline { OfflineBanner().padding(.bottom, 8) }
            switch state {
            case .loading:
                VStack(spacing: 12) {
                    ForEach(0..<3, id: \.self) { _ in
                        HStack(spacing: 12) {
                            RoundedRectangle(cornerRadius: 6).fill(LiaisonColor.wellBackground).frame(width: 24, height: 24)
                            RoundedRectangle(cornerRadius: 6).fill(LiaisonColor.wellBackground).frame(height: 16)
                            Spacer(minLength: 60)
                        }
                    }
                }
                .padding(16)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text("knowledge.files.loading"))
                .accessibilityIdentifier(SharedTags.listLoading)
            case .failed:
                ErrorState(title: "kernel.filesUi.loadFailed", id: SharedTags.listFailed, retry: onRetry)
            case .loaded(let items):
                if items.isEmpty {
                    Text("kernel.filesUi.noFilesYet")
                        .font(.body)
                        .foregroundStyle(.secondary)
                        .padding(16)
                        .accessibilityIdentifier(SharedTags.listEmpty)
                } else {
                    ForEach(items) { item in
                        FileRow(item: item, actions: actions)
                        if item != items.last { Divider().padding(.leading, 52) }
                    }
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(SharedTags.list)
    }
}

private struct FileRow: View {
    let item: AttachmentItem
    let actions: FileActions
    @State private var confirmDelete = false

    var body: some View {
        HStack(spacing: 12) {
            Button { actions.open(item) } label: {
                HStack(spacing: 12) {
                    Image(systemName: fileSymbol(item.kind))
                        .font(.title3)
                        .foregroundStyle(LiaisonColor.accent)
                        .frame(width: 28)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: item.name).font(.body).foregroundStyle(.primary).multilineTextAlignment(.leading)
                        Text(verbatim: item.sizeText).font(.footnote).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(SharedTags.fileRow(item.id))
            Menu {
                Button { actions.open(item) } label: { Label("native.sharedFiles.open", systemImage: "eye") }
                    .accessibilityIdentifier(SharedTags.fileAction(item.id, "open"))
                Button { actions.share(item) } label: { Label("native.tickets.shareFile", systemImage: "square.and.arrow.up") }
                    .accessibilityIdentifier(SharedTags.fileAction(item.id, "share"))
                Button { actions.save(item) } label: { Label("native.sharedFiles.save", systemImage: "square.and.arrow.down") }
                    .accessibilityIdentifier(SharedTags.fileAction(item.id, "save"))
                Button { actions.print(item) } label: { Label("native.tickets.printFile", systemImage: "printer") }
                    .accessibilityIdentifier(SharedTags.fileAction(item.id, "print"))
                if actions.delete != nil {
                    Button(role: .destructive) { confirmDelete = true } label: { Label("kernel.common.delete", systemImage: "trash") }
                        .accessibilityIdentifier(SharedTags.fileAction(item.id, "delete"))
                }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.body.weight(.semibold))
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(Text(verbatim: SharedText.format("native.sharedFiles.fileActions", item.name)))
            .accessibilityIdentifier(SharedTags.fileAction(item.id, "menu"))
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .confirmationDialog(Text(verbatim: SharedText.format("native.sharedFiles.deleteTitle", item.name)), isPresented: $confirmDelete, titleVisibility: .visible) {
            Button(role: .destructive) { actions.delete?(item) } label: { Text("kernel.common.delete") }
                .accessibilityIdentifier(SharedTags.fileAction(item.id, "confirmDelete"))
            Button(role: .cancel) {} label: { Text("kernel.common.cancel") }
                .accessibilityIdentifier(SharedTags.fileAction(item.id, "cancelDelete"))
        }
    }
}
