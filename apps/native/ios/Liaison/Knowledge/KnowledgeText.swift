// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// Catalog copy of the knowledge screens by key.
typealias KT = SharedText

/// A notice's words.
func noticeText(_ n: KnowledgeNotice) -> String {
    switch n {
    case .offline: KT.text("native.share.offline")
    case .linkCopied: KT.text("knowledge.linkCopied")
    case .verified: KT.text("knowledge.autosave.reviewVerified")
    case .verifyFailed: KT.text("knowledge.verifyFailed")
    case .createFailed: KT.text("knowledge.couldNotCreatePage")
    case .folderFailed: KT.text("knowledge.couldNotChangeFolder")
    case .refused(let r): refusalText(r)
    case .trashed(let t, _): KT.format("knowledge.trash.movedToast", t)
    case .restored(let t): KT.format("knowledge.trash.restoredToast", t)
    case .deleted(let t): KT.format("knowledge.trash.deletedToast", t)
    case .trashFailed: KT.text("knowledge.trash.failed")
    case .onlyAdmins: KT.text("knowledge.trash.onlyAdmins")
    case .merged: KT.text("knowledge.autosave.mergedToast")
    case .keptMine: KT.text("knowledge.autosave.keptMineToast")
    case .tookTheirs: KT.text("knowledge.autosave.tookTheirsToast")
    case .notStored: KT.text("native.knowledge.notStored")
    case .restoredDraft: KT.text("knowledge.autosave.restoredDraft")
    case .versionRestored: KT.text("knowledge.autosave.restoredToast")
    case .versionRestoreFailed: KT.text("knowledge.autosave.restoreFailed")
    case .moved: KT.text("native.knowledge.moved")
    case .syncEnqueued: KT.text("knowledge.syncEnqueued")
    case .syncFailed: KT.text("knowledge.syncFailed")
    case .sourceRemoved: KT.text("knowledge.syncedSourceRemoved")
    case .removeFailed: KT.text("knowledge.failedToRemove")
    case .sourceCreated: KT.text("knowledge.syncedSourceCreated")
    }
}

/// A folder or move refusal (web `refusal.ts`), or the trash's "save first" refusal.
func refusalText(_ reason: String) -> String {
    switch reason {
    case "folder_scope": KT.text("knowledge.refusalFolderScope")
    case "synced_folder": KT.text("knowledge.refusalSyncedFolder")
    case "holds_synced_folder": KT.text("knowledge.refusalHoldsSyncedFolder")
    case "synced_marker": KT.text("knowledge.refusalSyncedMarker")
    case "not_your_folder": KT.text("knowledge.refusalNotYourFolder")
    case "subfolder_section": KT.text("knowledge.refusalSubfolderSection")
    case "holds_others": KT.text("knowledge.refusalHoldsOthers")
    case "folder_cycle": KT.text("knowledge.refusalFolderCycle")
    case "name_required": KT.text("knowledge.refusalNameRequired")
    case "page_not_in_folder": KT.text("knowledge.refusalPageNotInFolder")
    case "unsaved": KT.text("knowledge.trash.unsavedRefused")
    default: KT.text("knowledge.cannotDoThisOnPage")
    }
}

/// The autosave status line (web `SaveStatus`): Saving… / Saved / Not saved: {reason}.
func statusText(_ s: SaverStatus) -> String? {
    switch s.state {
    case .idle: return nil
    case .dirty, .saving: return KT.text("knowledge.saving")
    case .saved: return KT.text("knowledge.autosave.saved")
    default: return KT.format("knowledge.autosave.notSaved", reasonText(s))
    }
}

private func reasonText(_ s: SaverStatus) -> String {
    let size = s.size?.intValue ?? 0
    switch s.state {
    case .offline: return KT.text("native.knowledge.reasonOffline")
    case .error: return KT.text("knowledge.autosave.reasonError")
    case .tooLarge: return KT.format("knowledge.autosave.reasonTooLarge", size.formatted(.number))
    case .titleTooLong: return KT.format("knowledge.autosave.reasonTitleTooLong", String(size))
    case .noAccess: return KT.text("knowledge.autosave.reasonNoAccess")
    case .conflict: return KT.text("knowledge.autosave.reasonConflict")
    case .rejected:
        if let m = s.message, !m.trimmingCharacters(in: .whitespaces).isEmpty { return KT.format("knowledge.autosave.reasonRejected", m) }
        return KT.text("knowledge.autosave.reasonRejectedPlain")
    default: return ""
    }
}

/// A load failure that is not "no access" (a failure is never an empty screen).
func loadProblemText(_ p: KProblem?, failed: String) -> String {
    p == .offline ? KT.text("native.knowledge.offlineNothingSaved") : KT.text(failed)
}

func syncStatusText(_ s: SyncStatus) -> String {
    switch s {
    case .waiting: KT.text("knowledge.settingsPage.syncedSources.statusValue.idle")
    case .syncing: KT.text("knowledge.settingsPage.syncedSources.statusValue.running")
    case .upToDate: KT.text("knowledge.settingsPage.syncedSources.statusValue.ok")
    case .failed: KT.text("knowledge.settingsPage.syncedSources.statusValue.error")
    }
}

func sourceAppText(_ app: String) -> String {
    switch app {
    case "google-drive": KT.text("knowledge.settingsPage.syncedSources.app.googleDrive")
    case "gitlab": KT.text("knowledge.settingsPage.syncedSources.app.gitlab")
    case "database": KT.text("knowledge.settingsPage.syncedSources.app.database")
    default: app
    }
}

func reviewText(_ status: String) -> String? {
    switch status {
    case "verified": KT.text("knowledge.autosave.reviewVerified")
    case "needs_review": KT.text("knowledge.autosave.reviewNeedsReview")
    case "stale": KT.text("knowledge.autosave.reviewStale")
    default: nil
    }
}

func folderName(_ f: TreeFolder) -> String {
    switch f.kind {
    case .personalNotes: KT.text("knowledge.personalNotes")
    case .unfiled: KT.text("knowledge.unfiled")
    case .sharedWithMe: KT.text("knowledge.sharedWithMe")
    case .folder: f.name
    }
}

/// "3 hours ago" for a server time (ISO 8601); the text itself when it cannot be read.
func relativeTime(_ iso: String) -> String {
    let full = ISO8601DateFormatter()
    full.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let plain = ISO8601DateFormatter()
    guard let date = full.date(from: iso) ?? plain.date(from: iso) else { return iso }
    return date.formatted(.relative(presentation: .named))
}

func untitled(_ t: String) -> String {
    t.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? KT.text("knowledge.untitled") : t
}

func formatBytes(_ n: Int64) -> String { ByteCountFormatter.string(fromByteCount: n, countStyle: .file) }

/// The knowledge screens' chrome: the message on screen at the bottom, with Undo when it has one.
struct KnowledgeNoticeOverlay: ViewModifier {
    let session: KnowledgeSession

    func body(content: Content) -> some View {
        content.overlay(alignment: .bottom) {
            if let notice = session.notice {
                NoticeToast(text: noticeText(notice.value), undo: notice.value.undo) {
                    if session.notice?.id == notice.id { session.notice = nil }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 12)
                .transition(.move(edge: .bottom).combined(with: .opacity))
                .task(id: notice.id) {
                    AccessibilityNotification.Announcement(noticeText(notice.value)).post()
                    // A screen leaving cancels its copy of the toast: the next screen's copy times it.
                    do { try await Task.sleep(for: .seconds(notice.value.undo == nil ? 4 : 8)) } catch { return }
                    if session.notice?.id == notice.id { withAnimation(.snappy) { session.notice = nil } }
                }
            }
        }
        .animation(.snappy, value: session.notice?.id)
    }
}

private struct NoticeToast: View {
    let text: String
    let undo: (() -> Void)?
    let dismiss: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(spacing: 10) {
            Text(verbatim: text)
                .font(.subheadline.weight(.medium))
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("knowledge.notice.text")
            if let undo {
                Button("knowledge.trash.undo") {
                    dismiss()
                    undo()
                }
                .font(.subheadline.weight(.semibold))
                .accessibilityIdentifier("knowledge.notice.undo")
            }
            Button(action: dismiss) {
                Image(systemName: "xmark").font(.caption.weight(.semibold)).foregroundStyle(.secondary).frame(minWidth: 28, minHeight: 28)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("native.kit.dismiss"))
        }
        .padding(.leading, 16)
        .padding(.trailing, 8)
        .padding(.vertical, 8)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: typeSize.isAccessibilitySize ? 20 : 100, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("knowledge.notice")
    }
}

extension View {
    /// The knowledge chrome: notices at the bottom, the offline note on a stale copy.
    func knowledgeChrome(_ session: KnowledgeSession, stale: Bool = false) -> some View {
        modifier(KnowledgeNoticeOverlay(session: session))
            .safeAreaInset(edge: .top, spacing: 0) {
                if stale && !session.isOffline {
                    OfflineBanner(id: "knowledge.stale").padding(.horizontal, 16).padding(.vertical, 6)
                }
            }
    }
}

/// Skeleton rows in the final layout while a list loads (never a spinner page).
struct SkeletonRows: View {
    let id: String
    var rows = 6

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(0..<rows, id: \.self) { i in
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .fill(Color.secondary.opacity(0.15))
                    .frame(height: 18)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.trailing, i % 3 == 2 ? 120 : 40)
            }
        }
        .padding(16)
        .frame(maxHeight: .infinity, alignment: .top)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("native.knowledge.loading"))
        .accessibilityIdentifier(id)
    }
}

/// A whole screen that cannot be opened (404 / 403): what happened, and Close.
struct KnowledgeNoAccess: View {
    var title: LocalizedStringKey = "knowledge.noAccess.title"
    var message: LocalizedStringKey? = "knowledge.noAccess.body"
    var systemImage = "lock"
    let id: String
    let close: () -> Void

    var body: some View {
        EmptyState(title: title, systemImage: systemImage, message: message, actionTitle: "knowledge.noAccess.close", action: close, id: id)
    }
}

/// A name for a new folder or a rename: a sheet with one field (a create, never a popup).
struct NameSheet: View {
    let title: LocalizedStringKey
    let submit: LocalizedStringKey
    @State var name: String
    let onSubmit: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            Form {
                TextField("knowledge.name", text: $name)
                    .focused($focused)
                    .submitLabel(.done)
                    .onSubmit(done)
                    .accessibilityIdentifier("knowledge.nameSheet.field")
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("kernel.common.cancel") { dismiss() }.accessibilityIdentifier("knowledge.nameSheet.cancel")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(submit, action: done)
                        .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
                        .accessibilityIdentifier("knowledge.nameSheet.submit")
                }
            }
            .onAppear { focused = true }
        }
        .presentationDetents([.medium, .large])
        .accessibilityIdentifier("knowledge.nameSheet")
    }

    private func done() {
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return }
        dismiss()
        onSubmit(trimmed)
    }
}

/// A piece of text a person can paste elsewhere.
@MainActor
func copyToPasteboard(_ text: String) { UIPasteboard.general.string = text }

extension View {
    /// A knowledge screen's test id on a container, so the ids of what it shows (a failure, a
    /// skeleton, a row) stay their own.
    func knowledgeScreen(_ id: String) -> some View {
        accessibilityElement(children: .contain).accessibilityIdentifier(id)
    }
}
