// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shared

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/** Test tags of the shared components (attachments, share sheet, editor): stable, used by every host surface's tests. */
object SharedTags {
    // Attachments (ui:attachments)
    const val STRIP = "files.strip"
    const val STAGED = "files.staged"
    const val QUEUED = "files.queued"
    const val ATTACH = "files.attach"
    const val ATTACH_SHEET = "files.attachSheet"
    const val ATTACH_CAMERA = "files.attach.camera"
    const val ATTACH_PHOTOS = "files.attach.photos"
    const val ATTACH_FILES = "files.attach.files"
    const val LIST = "files.list"
    const val LIST_LOADING = "files.list.loading"
    const val LIST_EMPTY = "files.list.empty"
    const val LIST_FAILED = "files.list.failed"
    const val LIGHTBOX = "files.lightbox"
    const val LIGHTBOX_CLOSE = "files.lightbox.close"
    const val LIGHTBOX_SHARE = "files.lightbox.share"
    const val LIGHTBOX_SAVE = "files.lightbox.save"
    const val LIGHTBOX_PRINT = "files.lightbox.print"
    const val FILE_MENU = "files.menu"

    fun attachment(id: String) = "files.attachment.$id"

    fun staged(localId: String) = "files.staged.$localId"

    fun stagedRetry(localId: String) = "files.staged.$localId.retry"

    fun stagedRemove(localId: String) = "files.staged.$localId.remove"

    fun fileRow(id: String) = "files.row.$id"

    fun fileAction(id: String, action: String) = "files.row.$id.$action"

    // Share sheet (ui:share-dialog)
    const val SHARE_SHEET = "share.sheet"
    const val SHARE_LOADING = "share.loading"
    const val SHARE_FAILED = "share.failed"
    const val SHARE_OWNER_ONLY = "share.ownerOnly"
    const val SHARE_SAVE_ERROR = "share.saveError"
    const val SHARE_ADD_PEOPLE = "share.addPeople"
    const val SHARE_ADD_ROLES = "share.addRoles"
    const val SHARE_PICKER = "share.picker"
    const val SHARE_PICKER_SEARCH = "share.picker.search"
    const val SHARE_COPY_LINK = "share.copyLink"
    const val SHARE_DONE = "share.done"
    const val SHARE_CANCEL = "share.cancel"
    const val SHARE_OFFLINE = "share.offline"

    fun sharePerson(userId: String) = "share.person.$userId"

    fun sharePersonRole(userId: String) = "share.person.$userId.role"

    fun sharePersonRemove(userId: String) = "share.person.$userId.remove"

    fun shareDimension(key: String, value: String) = "share.dimension.$key=$value"

    fun shareDimensionRemove(key: String, value: String) = "share.dimension.$key=$value.remove"

    fun shareRole(roleId: String) = "share.role.$roleId"

    fun shareRoleRole(roleId: String) = "share.role.$roleId.role"

    fun shareRoleRemove(roleId: String) = "share.role.$roleId.remove"

    fun shareGeneral(key: String) = "share.general.$key"

    fun sharePick(id: String) = "share.picker.$id"

    // Editor
    const val MARKDOWN = "editor.markdown"
    const val EDITOR = "editor.rich"
    const val SOURCE = "editor.source"
    const val SOURCE_TOGGLE = "editor.sourceToggle"
    const val SUGGEST = "editor.suggest"

    fun block(id: Long) = "editor.block.$id"

    fun segment(blockId: Long, index: Int) = "editor.block.$blockId.$index"

    fun task(blockId: Long, index: Int) = "editor.block.$blockId.$index.task"

    fun locked(blockId: Long) = "editor.block.$blockId.locked"

    fun suggestion(key: String) = "editor.suggest.$key"

    fun chip(kind: String, id: String) = "editor.chip.$kind.$id"
}

/** The shared components' glyphs (Material Icons path data, Apache 2.0). */
object SharedIcons {
    val Share = icon("Share", "M18,16.08c-0.76,0 -1.44,0.3 -1.96,0.77L8.91,12.7c0.05,-0.23 0.09,-0.46 0.09,-0.7s-0.04,-0.47 -0.09,-0.7l7.05,-4.11c0.54,0.5 1.25,0.81 2.04,0.81 1.66,0 3,-1.34 3,-3s-1.34,-3 -3,-3 -3,1.34 -3,3c0,0.24 0.04,0.47 0.09,0.7L8.04,9.81C7.5,9.31 6.79,9 6,9c-1.66,0 -3,1.34 -3,3s1.34,3 3,3c0.79,0 1.5,-0.31 2.04,-0.81l7.12,4.16c-0.05,0.21 -0.08,0.43 -0.08,0.65 0,1.61 1.31,2.92 2.92,2.92 1.61,0 2.92,-1.31 2.92,-2.92s-1.31,-2.92 -2.92,-2.92z")
    val Download = icon("Download", "M19,9h-4V3H9v6H5l7,7 7,-7zM5,18v2h14v-2H5z")
    val Print = icon("Print", "M19,8H5c-1.66,0 -3,1.34 -3,3v6h4v4h12v-4h4v-6c0,-1.66 -1.34,-3 -3,-3zM16,19H8v-5h8v5zM19,12c-0.55,0 -1,-0.45 -1,-1s0.45,-1 1,-1 1,0.45 1,1 -0.45,1 -1,1zM18,3H6v4h12V3z")
    val PersonAdd = icon("PersonAdd", "M15,12c2.21,0 4,-1.79 4,-4s-1.79,-4 -4,-4 -4,1.79 -4,4 1.79,4 4,4zM6,10V7H4v3H1v2h3v3h2v-3h3v-2H6zM15,14c-2.67,0 -8,1.34 -8,4v2h16v-2c0,-2.66 -5.33,-4 -8,-4z")
    val Group = icon("Group", "M16,11c1.66,0 2.99,-1.34 2.99,-3S17.66,5 16,5c-1.66,0 -3,1.34 -3,3s1.34,3 3,3zM8,11c1.66,0 2.99,-1.34 2.99,-3S9.66,5 8,5C6.34,5 5,6.34 5,8s1.34,3 3,3zM8,13c-2.33,0 -7,1.17 -7,3.5V19h14v-2.5c0,-2.33 -4.67,-3.5 -7,-3.5zM16,13c-0.29,0 -0.62,0.02 -0.97,0.05 1.16,0.84 1.97,1.97 1.97,3.45V19h6v-2.5c0,-2.33 -4.67,-3.5 -7,-3.5z")
    val Link = icon("Link", "M3.9,12c0,-1.71 1.39,-3.1 3.1,-3.1h4V7H7c-2.76,0 -5,2.24 -5,5s2.24,5 5,5h4v-1.9H7c-1.71,0 -3.1,-1.39 -3.1,-3.1zM8,13h8v-2H8v2zM17,7h-4v1.9h4c1.71,0 3.1,1.39 3.1,3.1s-1.39,3.1 -3.1,3.1h-4V17h4c2.76,0 5,-2.24 5,-5s-2.24,-5 -5,-5z")
    val Source = icon("Code", "M9.4,16.6L4.8,12l4.6,-4.6L8,6l-6,6 6,6 1.4,-1.4zM14.6,16.6l4.6,-4.6 -4.6,-4.6L16,6l6,6 -6,6 -1.4,-1.4z")
    val Lock = icon("Lock", "M18,8h-1V6c0,-2.76 -2.24,-5 -5,-5S7,3.24 7,6v2H6c-1.1,0 -2,0.9 -2,2v10c0,1.1 0.9,2 2,2h12c1.1,0 2,-0.9 2,-2V10c0,-1.1 -0.9,-2 -2,-2zM12,17c-1.1,0 -2,-0.9 -2,-2s0.9,-2 2,-2 2,0.9 2,2 -0.9,2 -2,2zM15.1,8H8.9V6c0,-1.71 1.39,-3.1 3.1,-3.1 1.71,0 3.1,1.39 3.1,3.1v2z")
    val Page = icon("Article", "M19,3H5c-1.1,0 -2,0.9 -2,2v14c0,1.1 0.9,2 2,2h14c1.1,0 2,-0.9 2,-2V5c0,-1.1 -0.9,-2 -2,-2zM14,17H7v-2h7v2zM17,13H7v-2h10v2zM17,9H7V7h10v2z")
    val Video = icon("Movie", "M18,4l2,4h-3l-2,-4h-2l2,4h-3l-2,-4H8l2,4H7L5,4H4c-1.1,0 -1.99,0.9 -1.99,2L2,18c0,1.1 0.9,2 2,2h16c1.1,0 2,-0.9 2,-2V4h-4z")
    val Audio = icon("AudioFile", "M14,2H6C4.9,2 4,2.9 4,4v16c0,1.1 0.89,2 1.99,2H18c1.1,0 2,-0.9 2,-2V8L14,2zM16,13h-3v3.75c0,1.24 -1.01,2.25 -2.25,2.25S8.5,17.99 8.5,16.75c0,-1.24 1.01,-2.25 2.25,-2.25 0.46,0 0.89,0.14 1.25,0.38V11h4v2zM13,9V3.5L18.5,9H13z")
    val Table = icon("TableChart", "M10,10.02h5V21h-5zM17,21h3c1.1,0 2,-0.9 2,-2v-9h-5v11zM20,3H5c-1.1,0 -2,0.9 -2,2v3h19V5c0,-1.1 -0.9,-2 -2,-2zM3,19c0,1.1 0.9,2 2,2h3V10H3v9z")
    val Archive = icon("FolderZip", "M20,6h-8l-2,-2H4C2.9,4 2.01,4.9 2.01,6L2,18c0,1.1 0.9,2 2,2h16c1.1,0 2,-0.9 2,-2V8c0,-1.1 -0.9,-2 -2,-2zM18,12h-2v2h2v2h-2v2h-2v-2h2v-2h-2v-2h2v-2h-2V8h2v2h2v2z")

    private fun icon(name: String, pathData: String): ImageVector =
        ImageVector.Builder(name = name, defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f)
            .addPath(pathData = addPathNodes(pathData), fill = SolidColor(Color.Black))
            .build()
}
