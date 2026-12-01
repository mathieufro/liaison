// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// Accessibility identifiers of the shared components (attachments, share sheet, editor):
/// stable, the same strings as the Android test tags, used by every host surface's tests.
enum SharedTags {
    // Attachments (ui:attachments)
    static let strip = "files.strip"
    static let staged = "files.staged"
    static let queued = "files.queued"
    static let attach = "files.attach"
    static let attachCamera = "files.attach.camera"
    static let attachPhotos = "files.attach.photos"
    static let attachFiles = "files.attach.files"
    static let list = "files.list"
    static let listLoading = "files.list.loading"
    static let listEmpty = "files.list.empty"
    static let listFailed = "files.list.failed"
    static let lightbox = "files.lightbox"
    static let lightboxClose = "files.lightbox.close"
    static let lightboxShare = "files.lightbox.share"
    static let lightboxSave = "files.lightbox.save"
    static let lightboxPrint = "files.lightbox.print"

    static func attachment(_ id: String) -> String { "files.attachment.\(id)" }
    static func staged(_ localId: String) -> String { "files.staged.\(localId)" }
    static func stagedRetry(_ localId: String) -> String { "files.staged.\(localId).retry" }
    static func stagedRemove(_ localId: String) -> String { "files.staged.\(localId).remove" }
    static func fileRow(_ id: String) -> String { "files.row.\(id)" }
    static func fileAction(_ id: String, _ action: String) -> String { "files.row.\(id).\(action)" }

    // Share sheet (ui:share-dialog)
    static let shareSheet = "share.sheet"
    static let shareLoading = "share.loading"
    static let shareFailed = "share.failed"
    static let shareOwnerOnly = "share.ownerOnly"
    static let shareSaveError = "share.saveError"
    static let shareAddPeople = "share.addPeople"
    static let shareAddRoles = "share.addRoles"
    static let sharePicker = "share.picker"
    static let sharePickerSearch = "share.picker.search"
    static let shareCopyLink = "share.copyLink"
    static let shareDone = "share.done"
    static let shareCancel = "share.cancel"

    static func sharePerson(_ userId: String) -> String { "share.person.\(userId)" }
    static func sharePersonRole(_ userId: String) -> String { "share.person.\(userId).role" }
    static func sharePersonRemove(_ userId: String) -> String { "share.person.\(userId).remove" }
    static func shareRole(_ roleId: String) -> String { "share.role.\(roleId)" }
    static func shareRoleRole(_ roleId: String) -> String { "share.role.\(roleId).role" }
    static func shareRoleRemove(_ roleId: String) -> String { "share.role.\(roleId).remove" }
    static func shareGeneral(_ key: String) -> String { "share.general.\(key)" }
    static func sharePick(_ id: String) -> String { "share.picker.\(id)" }

    // Editor
    static let markdown = "editor.markdown"
    static let editor = "editor.rich"
    static let source = "editor.source"
    static let sourceToggle = "editor.sourceToggle"
    static let suggest = "editor.suggest"

    static func block(_ id: Int64) -> String { "editor.block.\(id)" }
    static func segment(_ blockId: Int64, _ index: Int) -> String { "editor.block.\(blockId).\(index)" }
    static func task(_ blockId: Int64, _ index: Int) -> String { "editor.block.\(blockId).\(index).task" }
    static func locked(_ blockId: Int64) -> String { "editor.block.\(blockId).locked" }
    static func suggestion(_ key: String) -> String { "editor.suggest.\(key)" }
}
