// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import SwiftUI
import UIKit
@preconcurrency import LiaisonCore

/// The shared components on stand-in data, for the UI tests and screenshots before a host
/// surface uses them (`-LiaisonStub -LiaisonStubShared <page>`). Debug builds only: never in
/// the shipped app, so its sample data is not catalog copy.
enum SharedGalleryPage: String, CaseIterable {
    case attachments, filelist, filelistFailed, share, shareReadonly, markdown, editor, source

    static var fromLaunch: SharedGalleryPage? {
        let args = ProcessInfo.processInfo.arguments
        guard args.contains("-LiaisonStub"), let i = args.firstIndex(of: "-LiaisonStubShared"), i + 1 < args.count else { return nil }
        return SharedGalleryPage(rawValue: args[i + 1])
    }

    static var offline: Bool { ProcessInfo.processInfo.arguments.contains("-LiaisonStubOffline") }
}

enum SharedSamples {
    static let page = "0b9a3c5e-1d2f-4a6b-8c7d-9e0f1a2b3c4d"
    static let user = "kernel:user:6f1c2a90-3b1d-4c2e-9f00-1a2b3c4d5e6f"

    static let files = [
        AttachmentItem(id: "f1", name: "Returns-policy-2026.pdf", mimeType: "application/pdf", sizeBytes: 482_311),
        AttachmentItem(id: "f2", name: "Carrier rates.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", sizeBytes: 38_204),
        AttachmentItem(id: "f3", name: "Damaged parcel.jpg", mimeType: "image/jpeg", sizeBytes: 1_204_877),
        AttachmentItem(id: "f5", name: "Box label.png", mimeType: "image/png", sizeBytes: 220_004),
        AttachmentItem(id: "f4", name: "label.zip", mimeType: "application/zip", sizeBytes: 9_120),
    ]

    static let members = [
        ShareMember(userId: "u1", name: "Amina Cherif", email: "amina@resonantaudiolabs.example"),
        ShareMember(userId: "u2", name: "Lucas Pereira", email: "lucas@resonantaudiolabs.example"),
        ShareMember(userId: "u3", name: "Tobias Braun", email: "tobias@resonantaudiolabs.example"),
        ShareMember(userId: "me", name: "Elodie Vasseur", email: "admin@test.com"),
    ]

    static let roles = [ShareRoleTarget(roleId: "r1", name: "Support", memberCount: 4), ShareRoleTarget(roleId: "r2", name: "Sales", memberCount: 1)]

    static func sharing(canManage: Bool) -> ShareState {
        ShareState(
            orgAccess: .viewer, variant: nil,
            users: [UserShare(userId: "u1", role: .editor, name: nil), UserShare(userId: "u2", role: .viewer, name: nil)],
            roles: [RoleShare(roleId: "r1", role: .viewer, name: nil)],
            canManage: canManage, ownerName: canManage ? nil : "Margot Dufour", ownerUserId: nil,
            dimensions: []
        )
    }

    static let body = """
    # Return policy

    Customers may return an item within **30 days** of delivery. Ask @[Amina Cherif](\(user)) first, see [](knowledge:document:\(page)).

    - [ ] Check the parcel
    - [x] Refund the order
    1. First step
       - inner note

    > [!NOTE]
    > Damaged goods go to the carrier claim.

    | Plan | Days |
    | --- | --- |
    | Base | 30 |

    ```
    claim --carrier dhl
    ```

    <details>raw</details>
    """

    /// A body the editor cannot tie to blocks (an unclosed fence): it opens as text.
    static let unsupported = "# Notes\n\n```\nunclosed fence\n"

    static func pageTitle(_ id: String) -> String? { id == page ? "Carrier claims" : nil }
}

/// Files from a stand-in server: pictures drawn on the device, other files as text.
@MainActor
final class StubFileFetcher: FileFetching {
    var offline = false

    func fetch(_ item: AttachmentItem, thumbnail: Bool) async -> Result<URL, FileProblem> {
        if offline { return .failure(.offline) }
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("shared-gallery", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let url = dir.appendingPathComponent(item.name)
        if item.isImage {
            let size = CGSize(width: 600, height: 420)
            let image = UIGraphicsImageRenderer(size: size).image { ctx in
                UIColor(red: 0.29, green: 0.33, blue: 0.41, alpha: 1).setFill()
                ctx.fill(CGRect(origin: .zero, size: size))
                UIColor(red: 0.85, green: 0.72, blue: 0.52, alpha: 1).setFill()
                ctx.fill(CGRect(x: 150, y: 110, width: 300, height: 200))
            }
            try? image.pngData()?.write(to: url)
        } else {
            try? Data("Sample file \(item.name)".utf8).write(to: url)
        }
        return .success(url)
    }
}

/// A stand-in sharing service: the fixtures, with `-LiaisonStubShareFails` refusing saves.
@MainActor
final class StubSharingService: SharingService {
    private var stored: ShareState
    private(set) var saves: [ShareState] = []

    init(canManage: Bool) { stored = SharedSamples.sharing(canManage: canManage) }

    func load(_ resource: ShareResource, id: String) async throws -> ShareState { stored }

    func save(_ resource: ShareResource, id: String, state: ShareState) async throws -> ShareState {
        saves.append(state)
        if ProcessInfo.processInfo.arguments.contains("-LiaisonStubShareFails") { throw CoreFailure.server }
        stored = state
        return state
    }

    func members(_ resource: ShareResource) async throws -> [ShareMember] { SharedSamples.members }
    func roles(_ resource: ShareResource) async throws -> [ShareRoleTarget] { SharedSamples.roles }
}

struct SharedGallery: View {
    let page: SharedGalleryPage

    var body: some View {
        NavigationStack {
            Group {
                switch page {
                case .attachments: AttachmentsPage()
                case .filelist: FileListPage(failed: false)
                case .filelistFailed: FileListPage(failed: true)
                case .share: SharePage(canManage: true)
                case .shareReadonly: SharePage(canManage: false)
                case .markdown: MarkdownPage()
                case .editor: EditorPage(body: SharedSamples.body)
                case .source: EditorPage(body: SharedSamples.unsupported)
                }
            }
            .navigationBarTitleDisplayMode(.inline)
        }
        .liaisonTheme()
    }
}

/// The strip, the staged files of a draft on the core's StagedUploads (a stand-in uploader:
/// each file lands after a moment), Attach, and a Send that records what was sent.
private struct AttachmentsPage: View {
    @State private var actions = FileActionsModel(fetcher: StubFileFetcher())
    @State private var staged = StagedUploadsModel(host: StagedUploadsHost(uploader: AttachmentsPage.uploader(), maxBytes: StagedUploads.companion.DEFAULT_MAX_BYTES))
    @State private var sent: String = ""
    @State private var seeded = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                AttachmentStrip(items: SharedSamples.files, images: actions.images, onOpen: { actions.open($0) }, onOpenImage: { actions.openImages($0, at: $1) })
                StagedFilesView(state: staged.state, onRetry: { staged.retry($0) }, onRemove: { staged.remove($0) })
                Text(verbatim: sent).font(.footnote).accessibilityIdentifier("gallery.sent")
            }
            .padding(16)
        }
        .background(LiaisonColor.screenBackground)
        .safeAreaInset(edge: .bottom) {
            HStack {
                AttachButton(
                    offline: SharedGalleryPage.offline,
                    onPicked: { staged.add($0) },
                    onTooLarge: { staged.addTooLarge(name: $0, mimeType: $1, size: $2) },
                    onOffline: { actions.toast = ToastMessage(text: SharedText.text("native.sharedFiles.offlineUpload"), systemImage: "icloud.slash") }
                )
                Spacer()
                Button("Send") { // native-i18n-ignore: debug gallery
                    staged.send(onFailed: { sent = "failed" }, onReady: { ids in sent = "sent:" + ids.joined(separator: ",") }) // native-i18n-ignore: debug gallery
                }
                .buttonStyle(.glassProminent)
                .accessibilityIdentifier("gallery.send")
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
        }
        .fileActionsHost(actions)
        .onAppear {
            guard !seeded else { return }
            seeded = true
            staged.add(PickedAttachment(name: "Invoice-4412.pdf", mimeType: "application/pdf", data: Data(repeating: 1, count: 2_100)))
            staged.add(PickedAttachment(name: "Photo of the box.jpg", mimeType: "image/jpeg", data: Data(repeating: 2, count: 2_400)))
            staged.addTooLarge(name: "Scan.tiff", mimeType: "image/tiff", size: 80_000_000)
            staged.add(PickedAttachment(name: "Notes.txt", mimeType: "text/plain", data: Data(repeating: 3, count: 1_200)))
        }
    }

    /// Stand-in storage: uploads land after 1.5 s at 40 % then done, except "Notes.txt", which
    /// storage refuses (Retry); deletes succeed.
    static func uploader() -> CallbackStagedUploader {
        CallbackStagedUploader(
            uploadFile: { file, ordinal, progress, done in
                _ = progress(KotlinDouble(value: 0.4))
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                    if file.name == "Notes.txt" { _ = done(nil, UploadRefusalStorageDown.shared) } else { _ = done("file-\(file.name.prefix(5))", nil) }
                }
            },
            discardFile: { _, done in _ = done(KotlinBoolean(bool: true)) }
        )
    }
}

private struct FileListPage: View {
    let failed: Bool
    @State private var actions = FileActionsModel(fetcher: StubFileFetcher())
    @State private var items = SharedSamples.files

    var body: some View {
        ScrollView {
            FileListView(
                state: failed ? .failed : .loaded(items),
                offline: SharedGalleryPage.offline,
                actions: actions.actions(delete: { item in items.removeAll { $0.id == item.id } }),
                onRetry: {}
            )
            .background(LiaisonColor.cardBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.card, style: .continuous))
            .padding(16)
        }
        .background(LiaisonColor.screenBackground)
        .fileActionsHost(actions)
    }
}

private struct SharePage: View {
    let canManage: Bool
    @State private var model: ShareSheetModel
    @State private var open = true

    init(canManage: Bool) {
        self.canManage = canManage
        _model = State(initialValue: ShareSheetModel(service: StubSharingService(canManage: canManage), resource: .knowledgeDocument, id: SharedSamples.page))
    }

    var body: some View {
        Button("Share") { open = true } // native-i18n-ignore: debug gallery
            .accessibilityIdentifier("gallery.openShare")
            .shareSheet(isPresented: $open) {
                ShareSheetView(title: "Return policy", model: model, offline: SharedGalleryPage.offline, selfId: "me", copyLink: { UIPasteboard.general.string = "https://example.invalid/knowledge/\(SharedSamples.page)" }) { open = false } // native-i18n-ignore: debug gallery
            }
    }
}

private struct MarkdownPage: View {
    @State private var body_ = SharedSamples.body
    @State private var actions = FileActionsModel(fetcher: StubFileFetcher())

    var body: some View {
        ScrollView {
            MarkdownView(markdown: body_, links: MarkdownLinks(pageTitle: SharedSamples.pageTitle), onToggleTask: { doc, id, index in
                body_ = doc.toggleTask(id: id, index: Int32(index)).markdown()
            })
            .padding(16)
        }
        .background(LiaisonColor.screenBackground)
    }
}

private struct EditorPage: View {
    @State private var state: MarkdownEditorState
    @State private var saved = ""

    init(body: String) { _state = State(initialValue: MarkdownEditorState(body)) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                MarkdownEditor(state: state, links: MarkdownLinks(pageTitle: SharedSamples.pageTitle))
                Text(verbatim: saved).font(.caption.monospaced()).accessibilityIdentifier("gallery.markdown")
            }
            .padding(16)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(LiaisonColor.screenBackground)
        .safeAreaInset(edge: .bottom) {
            SuggestBar(state: state, sources: EditorSources(search: { trigger, query in
                let people = SharedSamples.members.filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) }
                    .map { EditorSuggestion(kind: .person, id: "kernel:user:\($0.userId)", label: $0.name) }
                let pages = [EditorSuggestion(kind: .page, id: SharedSamples.page, label: "Carrier claims")]
                return trigger == .brackets ? pages : people + pages
            }))
        }
        .toolbar {
            Button("Save") { saved = state.markdown() } // native-i18n-ignore: debug gallery
                .accessibilityIdentifier("gallery.save")
        }
    }
}
#endif
