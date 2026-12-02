// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
@preconcurrency import LiaisonCore

enum ImportStep: Int { case upload, preview, run, report }

/// Import from Notion (web `KnowledgeImportView`): Upload (the zip checked on the device,
/// then presigned parts, resumable), Preview (nothing created; the visibility choice
/// re-previews), Import (a keyed start: a retry never starts twice; progress read from the
/// run, which keeps going when the screen is left), Report (what did not come across, Undo).
@MainActor
@Observable
final class ImportModel {
    static let pollMillis = 2_000
    /// Uploads that stopped, per server, file name and size: choosing the same file continues it.
    private static var uploads: [String: String] = [:]
    /// The run the person moved on from, per server (web: dismissed in local storage).
    private static var dismissed: [String: String] = [:]

    private let session: KnowledgeSession
    var permissions = KnowledgePermissions.companion.NONE
    var ready = false
    var step = ImportStep.upload
    var fileName: String?
    var fileSize: Int64 = 0
    /// Upload progress 0..1 while uploading; nil otherwise.
    var progress: Double?
    /// The upload is done, the server reads the export (the preview is being made).
    var reading = false
    var refusal: NotionRefusal?
    /// The upload stopped: choosing the same file again continues it.
    var uploadFailed = false
    var preview: NotionPreview?
    var access = ImportAccess.`private`
    var checking = false
    var starting = false
    var startFailed = false
    var run: ImportRunView?
    var undoing = false
    var undoFailed = false
    var undone: UndoImportData?
    @ObservationIgnored private let keys = RequestKeys()
    @ObservationIgnored private var fileId: String?
    @ObservationIgnored nonisolated(unsafe) private var poll: Task<Void, Never>?

    init(session: KnowledgeSession) { self.session = session }

    deinit { poll?.cancel() }

    private var importer: NotionImporting { session.service.importer }

    func start() async {
        permissions = await session.service.permissions()
        // A run of this person still going or finished: back to its progress or report.
        var resumable: ImportRunView?
        if let me = session.service.userId, permissions.importRun {
            resumable = await importer.resumable(userId: me, dismissed: Self.dismissed[session.service.origin])
        }
        ready = true
        if let resumable { show(resumable) }
    }

    private func reset() {
        step = .upload
        fileName = nil
        fileSize = 0
        progress = nil
        reading = false
        refusal = nil
        uploadFailed = false
        preview = nil
        access = .`private`
        checking = false
        starting = false
        startFailed = false
        run = nil
        undoing = false
        undoFailed = false
        undone = nil
    }

    func choose(_ file: ImportFile) {
        if session.isOffline { return session.notify(.offline) }
        guard progress == nil else { return }
        reset()
        fileName = file.name
        fileSize = file.size
        progress = 0
        let origin = session.service.origin
        Task {
            if let r = await importer.precheck(file) {
                progress = nil
                refusal = r
                return
            }
            let resumeKey = "\(origin)|\(file.name)|\(file.size)"
            importer.upload(
                file, resumeId: Self.uploads[resumeKey],
                onUpload: { id in MainActor.assumeIsolated { Self.uploads[resumeKey] = id } },
                onProgress: { [weak self] p in MainActor.assumeIsolated { if self?.progress != nil { self?.progress = p } } },
                done: { [weak self] id, refusal, resumable in
                    MainActor.assumeIsolated {
                        guard let self else { return }
                        self.progress = nil
                        if let id {
                            Self.uploads[resumeKey] = nil
                            self.fileId = id
                            self.reading = true
                            Task { await self.makePreview() }
                        } else {
                            self.uploadFailed = resumable
                            self.refusal = refusal == .other ? nil : refusal
                        }
                    }
                })
        }
    }

    private func makePreview() async {
        guard let id = fileId else { return }
        do {
            let p = try await importer.preview(fileId: id, access: access)
            reading = false
            checking = false
            preview = p
            refusal = p.refusal
            step = p.refusal == nil ? .preview : .upload
        } catch {
            reading = false
            checking = false
            refusal = NotionImport.companion.refusalOf(e: kotlinError(error))
        }
    }

    /// Who can see the pages: the preview is made again for this choice ("Checking again…").
    func setAccess(_ a: ImportAccess) {
        guard access != a, !checking else { return }
        access = a
        checking = true
        Task { await makePreview() }
    }

    func chooseAnother() {
        fileId = nil
        reset()
    }

    /// Import: keyed on the preview, so a resend after a lost answer starts one run.
    func startImport() {
        guard let p = preview else { return }
        if session.isOffline { return session.notify(.offline) }
        guard !starting, !p.nothingNew, !p.tooManyRefused else { return }
        let action = "start:\(p.previewId)"
        let key = keys.key(action: action, payload: "")
        starting = true
        startFailed = false
        Task {
            defer { starting = false }
            do {
                let runId = try await importer.start(previewId: p.previewId, key: key)
                keys.answered(action: action)
                show(try await importer.run(runId))
            } catch {
                keys.failed(action, error: error)
                startFailed = true
            }
        }
    }

    private func show(_ r: ImportRunView) {
        run = r
        step = r.finished ? .report : .run
        if r.active { follow(r.id) }
    }

    private func follow(_ id: String) {
        poll?.cancel()
        poll = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(Self.pollMillis))
                guard let self, !Task.isCancelled else { return }
                guard let r = try? await self.importer.run(id) else { continue }
                self.run = r
                self.step = r.finished ? .report : .run
                if !r.active { return }
            }
        }
    }

    /// Undo the import (the confirm first): what it made goes, changed items are kept.
    func undo() {
        guard let r = run, permissions.importUndo else { return }
        if session.isOffline { return session.notify(.offline) }
        guard !undoing else { return }
        undoing = true
        undoFailed = false
        Task {
            defer { undoing = false }
            do {
                undone = try await importer.undo(r.id)
                run = SwiftKnowledge.shared.undone(run: r)
            } catch {
                undoFailed = true
            }
        }
    }

    /// "Import another export": this run is not offered again when the screen opens.
    func another() {
        if let r = run { Self.dismissed[session.service.origin] = r.id }
        poll?.cancel()
        chooseAnother()
    }

    /// Stops following the run (the screen left; the run itself goes on on the server).
    func stop() { poll?.cancel() }
}
