// SPDX-License-Identifier: FSL-1.1-ALv2
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// The conversation's composer, pinned above the keyboard on system glass: attach
/// (camera, photo library, files), a growing field, emoji and Send; above it the "@"
/// picker, the files being uploaded (progress, retry, remove), and an edit bar when a
/// message is being edited in place.
struct ChatComposer: View {
    @Bindable var composer: ComposerModel
    var placeholder: LocalizedStringKey = "kernel.writeAMessage"
    var editing: ChatMessage?
    let onSend: () -> Void
    let onSaveEdit: () -> Void
    let onCancelEdit: () -> Void
    var focus: FocusState<Bool>.Binding
    /// Dictation and the magic wand (nil: none in this composer).
    var assist: ComposerAssist? = nil

    @State private var fieldSelection: TextSelection?
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var showPhotos = false
    @State private var showFiles = false
    @State private var showCamera = false
    @State private var showEmoji = false
    @ScaledMetric(relativeTo: .body) private var control: CGFloat = 44
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(spacing: 8) {
            if !composer.mentionCandidates.isEmpty { mentionPicker }
            if !composer.attachments.isEmpty { attachmentStrip }
            if editing != nil { editBar }
            if let assist, assist.wandFailed {
                Text("kernel.magicWandFailed")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 8)
                    .accessibilityIdentifier("composer.wandFailed")
            }
            GlassEffectContainer(spacing: 8) {
                if let assist, assist.dictation.state != .idle {
                    RecorderLine(assist: assist, size: control)
                } else if typeSize.isAccessibilitySize {
                    VStack(spacing: 8) {
                        field
                        // At the largest sizes four buttons are wider than a phone: the
                        // microphone and Send take a second row rather than widen the screen.
                        ViewThatFits(in: .horizontal) {
                            HStack {
                                if editing == nil { attachMenu }
                                emojiButton
                                Spacer(minLength: 8)
                                micButton
                                sendButton
                            }
                            VStack(spacing: 8) {
                                HStack {
                                    if editing == nil { attachMenu }
                                    emojiButton
                                    Spacer(minLength: 0)
                                }
                                HStack {
                                    Spacer(minLength: 0)
                                    micButton
                                    sendButton
                                }
                            }
                        }
                    }
                } else {
                    HStack(alignment: .bottom, spacing: 8) {
                        if editing == nil { attachMenu }
                        field
                        micButton
                        sendButton
                    }
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .photosPicker(isPresented: $showPhotos, selection: $photoItems, maxSelectionCount: 10, matching: .any(of: [.images, .videos]))
        .onChange(of: photoItems) { _, items in
            guard !items.isEmpty else { return }
            photoItems = []
            Task { await attachPhotos(items) }
        }
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            guard case .success(let urls) = result else { return }
            for url in urls { attachFile(url) }
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker { image in
                if let data = image.jpegData(compressionQuality: 0.85) {
                    composer.attach(data: data, filename: "photo-\(Int(Date().timeIntervalSince1970)).jpg", mimeType: "image/jpeg")
                }
            }
            .ignoresSafeArea()
        }
        .sheet(isPresented: $showEmoji) {
            EmojiPickerSheet { composer.insertEmoji($0) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("composer")
    }

    private var field: some View {
        HStack(alignment: .bottom, spacing: 4) {
            textField
                .font(.body)
                .lineLimit(1...6)
                .focused(focus)
                .padding(.vertical, 11)
                .accessibilityLabel(Text(placeholder))
                .accessibilityIdentifier("composer.field")
                .padding(.leading, 16)
                .overlay { if !focus.wrappedValue { focusTarget } }
            // At accessibility sizes it moves to the button row, so the field keeps its width.
            if !typeSize.isAccessibilitySize { emojiButton }
        }
            .padding(.trailing, 4)
            .frame(maxWidth: .infinity, minHeight: control, alignment: .leading)
            .glassEffect(.regular.interactive(), in: RoundedRectangle(cornerRadius: min(control / 2, 28), style: .continuous))
    }

    /// The text view is only the pill's middle line (22 pt of a 44 pt pill), and it ignores a
    /// touch near its edges: until the field has the focus, a touch anywhere on the field's part
    /// of the pill (its margins included) gives it, as does VoiceOver's activation, which touches
    /// the field's centre. Once focused it steps aside, so the caret and selection are the text
    /// view's own.
    private var focusTarget: some View {
        Color.clear
            .contentShape(Rectangle())
            .onTapGesture { focus.wrappedValue = true }
            .accessibilityHidden(true)
    }

    /// With an assist, the field reports its selection (the wand's region, the take's caret).
    @ViewBuilder
    private var textField: some View {
        if let assist {
            TextField(placeholder, text: $composer.text, selection: $fieldSelection, axis: .vertical)
                .onChange(of: fieldSelection) { _, new in
                    let offsets = new?.offsets(in: composer.text)
                    if offsets != assist.selection { assist.selection = offsets }
                }
                .onChange(of: assist.selection) { _, new in
                    guard let new, new != fieldSelection?.offsets(in: composer.text) else { return }
                    fieldSelection = TextSelection.at(new, in: composer.text)
                }
        } else {
            TextField(placeholder, text: $composer.text, axis: .vertical)
        }
    }

    @ViewBuilder
    private var micButton: some View {
        if let assist, assist.dictationAvailable, editing == nil {
            MicButton(assist: assist, size: control)
        }
    }

    private var attachMenu: some View {
        Menu {
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Button { showCamera = true } label: { Label("native.conversation.camera", systemImage: "camera") }
                    .accessibilityIdentifier("composer.attach.camera")
            }
            Button { showPhotos = true } label: { Label("native.conversation.photos", systemImage: "photo.on.rectangle") }
                .accessibilityIdentifier("composer.attach.photos")
            Button { showFiles = true } label: { Label("native.chat.attachFiles", systemImage: "folder") }
                .accessibilityIdentifier("composer.attach.files")
            if let assist {
                Divider()
                Button { Task { await assist.proofread() } } label: { Label("kernel.magicWand", systemImage: "wand.and.stars") }
                    .disabled(composer.trimmed.isEmpty || assist.proofreading)
                    .accessibilityIdentifier("composer.wand")
            }
        } label: {
            Image(systemName: "plus")
                .font(.body.weight(.semibold))
                .frame(width: control, height: control)
        }
        .buttonStyle(.glass)
        .buttonBorderShape(.circle)
        .accessibilityLabel(Text("native.kit.attach"))
        .accessibilityIdentifier("composer.attach")
    }

    private var emojiButton: some View {
        Button { showEmoji = true } label: {
            Image(systemName: "face.smiling")
                .font(.body.weight(.regular))
                .foregroundStyle(.secondary)
                .frame(width: control, height: control)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        // The whole control is the target, not the glyph (a 17 pt hit region otherwise).
        .frame(width: control, height: control)
        .contentShape(Rectangle())
        .accessibilityLabel(Text("kernel.composeEmoji"))
        .accessibilityIdentifier("composer.emoji")
    }

    private var sendButton: some View {
        let isEdit = editing != nil
        let queued = composer.sendQueued
        return Button(action: isEdit ? onSaveEdit : onSend) {
            Image(systemName: isEdit ? "checkmark" : queued ? "clock" : "arrow.up")
                .font(.body.weight(.bold))
                .foregroundStyle(LiaisonColor.onAccent)
                .frame(width: control, height: control)
        }
        .buttonStyle(.glassProminent)
        .buttonBorderShape(.circle)
        .tint(LiaisonColor.accent)
        .disabled(isEdit ? composer.trimmed.isEmpty : !(composer.canSend || composer.isUploading))
        .accessibilityLabel(Text(sendLabel(isEdit: isEdit)))
        .accessibilityIdentifier(isEdit ? "composer.save" : "composer.send")
    }

    private func sendLabel(isEdit: Bool) -> LocalizedStringKey {
        if isEdit { return "kernel.common.save" }
        return composer.isUploading ? "kernel.filesUi.sendWhenUploaded" : "native.kit.send"
    }

    private var editBar: some View {
        HStack {
            Label("kernel.editor.editMessage", systemImage: "pencil")
                .font(.subheadline.weight(.medium))
                .foregroundStyle(.secondary)
            Spacer(minLength: 8)
            Button("kernel.common.cancel", action: onCancelEdit)
                .font(.subheadline.weight(.medium))
                .accessibilityIdentifier("composer.cancelEdit")
        }
        .padding(.horizontal, 8)
    }

    private var mentionPicker: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(composer.mentionCandidates) { candidate in
                Button { composer.pickMention(candidate) } label: {
                    HStack(spacing: 10) {
                        Avatar(name: DisplayName.of(candidate.label), isAgent: candidate.kind == .agent, baseSize: 28)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(verbatim: DisplayName.of(candidate.label)).font(.subheadline.weight(.medium)).foregroundStyle(.primary)
                            if let secondary = candidate.secondaryLabel {
                                Text(verbatim: secondary).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("mention-\(candidate.id)")
            }
        }
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("mention-picker")
    }

    private var attachmentStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(composer.attachments) { file in
                    PendingAttachmentChip(file: file, retry: { composer.retry(file.id) }, remove: { composer.remove(file.id) })
                }
            }
            .padding(.horizontal, 4)
        }
        .accessibilityIdentifier("composer.attachments")
    }

    /// Photos and videos arrive as files (never whole in memory first): the size is
    /// checked before the bytes are read.
    private func attachPhotos(_ items: [PhotosPickerItem]) async {
        for (index, item) in items.enumerated() {
            let type = item.supportedContentTypes.first
            let ext = type?.preferredFilenameExtension ?? "jpg"
            let name = "photo-\(Int(Date().timeIntervalSince1970))-\(index).\(ext)"
            guard let picked = try? await item.loadTransferable(type: PickedFile.self) else { continue }
            attach(picked.url, filename: name, mimeType: type?.preferredMIMEType)
            try? FileManager.default.removeItem(at: picked.url)
        }
    }

    private func attachFile(_ url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        attach(url, filename: url.lastPathComponent, mimeType: nil)
    }

    private func attach(_ url: URL, filename: String, mimeType: String?) {
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize).map { Int64($0) } ?? 0
        guard size <= composer.maxFileBytes else {
            composer.attachTooLarge(filename: filename, mimeType: mimeType)
            return
        }
        guard let data = try? Data(contentsOf: url) else { return }
        composer.attach(data: data, filename: filename, mimeType: mimeType)
    }
}

/// A picked photo or video, copied by the system to a temporary file.
private struct PickedFile: Transferable {
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .item) { received in
            let copy = FileManager.default.temporaryDirectory
                .appendingPathComponent(UUID().uuidString)
                .appendingPathExtension(received.file.pathExtension)
            try FileManager.default.copyItem(at: received.file, to: copy)
            return PickedFile(url: copy)
        }
    }
}

/// A file in the composer: its name, the upload's progress, and on failure the reason with
/// retry and remove.
struct PendingAttachmentChip: View {
    let file: PendingAttachment
    let retry: () -> Void
    let remove: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: file.isImage ? "photo" : "doc")
                .foregroundStyle(LiaisonColor.accent)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: file.filename)
                    .font(.caption.weight(.medium))
                    .lineLimit(1)
                switch file.state {
                case .uploading(let fraction):
                    ProgressView(value: fraction)
                        .frame(width: 90)
                        .accessibilityIdentifier("upload-progress-\(file.filename)")
                case .done:
                    Text("native.chat.uploaded").font(.caption2).foregroundStyle(.secondary)
                case .failed(let reason):
                    Text(String(format: String(localized: "kernel.filesUi.attachmentFailed"), reason))
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("upload-failed-\(file.filename)")
                }
            }
            if case .failed = file.state {
                Button(action: retry) { Image(systemName: "arrow.clockwise") }
                    .accessibilityLabel(Text("native.kit.retry"))
                    .accessibilityIdentifier("upload-retry-\(file.filename)")
            }
            Button(action: remove) { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("kernel.common.remove"))
                .accessibilityIdentifier("upload-remove-\(file.filename)")
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("pending-attachment-\(file.filename)")
    }
}

/// The system camera (UIImagePickerController): one photo, handed back as an image.
struct CameraPicker: UIViewControllerRepresentable {
    let onImage: (UIImage) -> Void
    @Environment(\.dismiss) private var dismiss

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let parent: CameraPicker
        init(_ parent: CameraPicker) { self.parent = parent }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let image = info[.originalImage] as? UIImage { parent.onImage(image) }
            parent.dismiss()
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { parent.dismiss() }
    }
}
