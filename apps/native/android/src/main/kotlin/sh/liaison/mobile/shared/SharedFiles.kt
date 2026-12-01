// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shared

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import sh.liaison.core.contract.ListFilesDataItem
import sh.liaison.core.files.FileKind
import sh.liaison.core.files.StagedFile
import sh.liaison.core.files.StagedState
import sh.liaison.core.files.StagedUploadsState
import sh.liaison.core.files.UploadRefusal
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import sh.liaison.mobile.designsystem.LiaisonFullScreenDialog
import sh.liaison.mobile.designsystem.LiaisonIcons
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.threads.AttachmentImages
import sh.liaison.mobile.threads.ThreadIcons
import sh.liaison.mobile.threads.fileSize

/** A file as every surface shows it: a message's, a ticket's, a page's (web `AttachmentCard` props). */
data class AttachmentItem(val id: String, val name: String, val mimeType: String, val sizeBytes: Double) {
    val kind: FileKind get() = FileKind.of(name, mimeType)
    val isImage: Boolean get() = kind == FileKind.IMAGE

    companion object {
        fun of(f: ListFilesDataItem) = AttachmentItem(f.id, f.filename, f.mimeType, f.sizeBytes)
    }
}

/**
 * What a person may do with a saved file (charter ui:attachments "Actions"): open in the
 * system viewer, share out, save to the device, print, and delete when the host allows
 * it ([delete] null: no Delete offered). Each fetches a fresh download URL ([FileOpener]).
 */
class FileActions(
    val open: (AttachmentItem) -> Unit,
    val share: (AttachmentItem) -> Unit,
    val save: (AttachmentItem) -> Unit,
    val print: (AttachmentItem) -> Unit,
    val delete: ((AttachmentItem) -> Unit)? = null,
)

/** The glyph of a file kind (web `file-icons.ts`). */
fun fileIcon(kind: FileKind): ImageVector = when (kind) {
    FileKind.IMAGE -> ThreadIcons.Image
    FileKind.VIDEO -> SharedIcons.Video
    FileKind.AUDIO -> SharedIcons.Audio
    FileKind.SPREADSHEET -> SharedIcons.Table
    FileKind.ARCHIVE -> SharedIcons.Archive
    FileKind.CODE -> SharedIcons.Source
    else -> ThreadIcons.File
}

/** Why a file was not added, in the person's words (web `uploadRefusal`, `kernel.filesUi.attachmentFailed`). */
@Composable
fun refusalText(name: String, refusal: UploadRefusal?): String = when (refusal) {
    is UploadRefusal.TooLarge -> refusal.limitMb?.let { stringResource(R.string.knowledge_files_tooLargeLimit, name, it) } ?: stringResource(R.string.knowledge_files_tooLarge, name)
    is UploadRefusal.StorageFull -> stringResource(R.string.knowledge_files_storageFull, name)
    UploadRefusal.StorageDown -> stringResource(R.string.knowledge_files_storageDown, name)
    UploadRefusal.NotAllowed -> stringResource(R.string.knowledge_files_notAllowed, name)
    UploadRefusal.Offline -> stringResource(R.string.native_sharedFiles_offlineUpload)
    is UploadRefusal.Failed -> refusal.reason?.let { stringResource(R.string.kernel_filesUi_attachmentFailed, it) } ?: stringResource(R.string.kernel_filesUi_attachmentFailedGeneric)
    null -> stringResource(R.string.kernel_filesUi_attachmentFailedGeneric)
}

// ---- strip and cards -----------------------------------------------------------------

/**
 * The files under a message or a page section: images as thumbs, any other file as a card
 * with its icon, name and size (web `AttachmentStrip`). [onOpenImage] opens the lightbox
 * at that image among the strip's images; [onOpen] opens any other file.
 */
@Composable
fun AttachmentStrip(
    items: List<AttachmentItem>,
    images: AttachmentImages?,
    onOpen: (AttachmentItem) -> Unit,
    onOpenImage: (List<AttachmentItem>, Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (items.isEmpty()) return
    val pictures = items.filter { it.isImage }
    Row(
        modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).testTag(SharedTags.STRIP),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        for (item in items) {
            if (item.isImage && images != null) {
                ImageThumb(item, images, Modifier.width(112.dp).heightIn(min = 96.dp)) { onOpenImage(pictures, pictures.indexOf(item)) }
            } else {
                AttachmentCard(item) { onOpen(item) }
            }
        }
    }
}

/** A file as a card: type icon, name, size (web `AttachmentCard`). */
@Composable
fun AttachmentCard(item: AttachmentItem, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = modifier.widthIn(min = 160.dp, max = 280.dp).testTag(SharedTags.attachment(item.id)),
    ) {
        Row(Modifier.padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Icon(fileIcon(item.kind), contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
            Column(Modifier.weight(1f, fill = false)) {
                Text(item.name, style = MaterialTheme.typography.bodyMedium)
                Text(fileSize(item.sizeBytes), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

/** An image thumb from the cache-backed loader; "Image not available" when it cannot be read. */
@Composable
fun ImageThumb(item: AttachmentItem, images: AttachmentImages, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val image by produceState<ImageResult>(ImageResult.Loading, item.id) { value = images.load(item.id)?.let { ImageResult.Ready(it) } ?: ImageResult.Missing }
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = modifier.testTag(SharedTags.attachment(item.id)).semantics { contentDescription = item.name },
    ) {
        when (val r = image) {
            is ImageResult.Ready -> Image(r.bitmap, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxWidth().height(96.dp))
            ImageResult.Missing -> Box(Modifier.fillMaxWidth().heightIn(min = 96.dp).padding(8.dp), contentAlignment = Alignment.Center) {
                Text(stringResource(R.string.knowledge_files_unavailable), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            ImageResult.Loading -> Box(Modifier.fillMaxWidth().height(96.dp))
        }
    }
}

sealed interface ImageResult {
    data object Loading : ImageResult

    data object Missing : ImageResult

    data class Ready(val bitmap: ImageBitmap) : ImageResult
}

// ---- staged files --------------------------------------------------------------------

/**
 * The files staged on a draft (web `StagedAttachmentChips`): progress while uploading, the
 * reason with Retry when one failed, Remove on each, and "Queued" while a send waits.
 */
@Composable
fun StagedFiles(state: StagedUploadsState, onRetry: (String) -> Unit, onRemove: (String) -> Unit, modifier: Modifier = Modifier) {
    if (state.files.isEmpty()) return
    Column(modifier.fillMaxWidth().testTag(SharedTags.STAGED)) {
        for (f in state.files) StagedRow(f, onRetry, onRemove)
        if (state.sendQueued) {
            Text(
                stringResource(R.string.kernel_filesUi_sendQueuedUntilUploaded),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp).testTag(SharedTags.QUEUED).semantics { liveRegion = LiveRegionMode.Polite },
            )
        }
    }
}

@Composable
private fun StagedRow(f: StagedFile, onRetry: (String) -> Unit, onRemove: (String) -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp).testTag(SharedTags.staged(f.localId)),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(fileIcon(f.kind), contentDescription = null, modifier = Modifier.size(20.dp))
        Column(Modifier.weight(1f)) {
            Text(f.name, style = MaterialTheme.typography.bodyMedium)
            when (f.state) {
                StagedState.FAILED -> Text(
                    refusalText(f.name, f.refusal),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
                StagedState.UPLOADING -> {
                    val label = stringResource(R.string.kernel_filesUi_uploadingEllipsis)
                    Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    LinearProgressIndicator(progress = { f.progress.toFloat() }, modifier = Modifier.fillMaxWidth().padding(top = 4.dp).semantics { contentDescription = label })
                }
                StagedState.UPLOADED -> Text(fileSize(f.sizeBytes.toDouble()), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (f.canRetry) {
            TextButton(onClick = { onRetry(f.localId) }, modifier = Modifier.testTag(SharedTags.stagedRetry(f.localId))) { Text(stringResource(R.string.kernel_common_retry2)) }
        }
        IconButton(onClick = { onRemove(f.localId) }, modifier = Modifier.testTag(SharedTags.stagedRemove(f.localId))) {
            Icon(LiaisonIcons.Close, contentDescription = stringResource(R.string.kernel_filesUi_removeFile, f.name))
        }
    }
}

/** Where a picked file comes from (S19: each has its usage description). */
enum class AttachSource { CAMERA, PHOTOS, FILES }

/**
 * "Attach" (web `AttachmentUploadButton`): a sheet with Camera, Photos and Files. Offline it
 * refuses with the offline message instead ([onOffline]); nothing is queued.
 */
@Composable
fun AttachButton(offline: Boolean, onPick: (AttachSource) -> Unit, onOffline: () -> Unit, modifier: Modifier = Modifier) {
    var open by remember { mutableStateOf(false) }
    IconButton(onClick = { if (offline) onOffline() else open = true }, modifier = modifier.testTag(SharedTags.ATTACH)) {
        Icon(ThreadIcons.Attach, contentDescription = stringResource(R.string.kernel_filesUi_attach))
    }
    if (open) {
        LiaisonBottomSheet(onDismissRequest = { open = false }, modifier = Modifier.testTag(SharedTags.ATTACH_SHEET)) {
            SheetRow(R.string.native_conversation_camera, ThreadIcons.Camera, SharedTags.ATTACH_CAMERA) { open = false; onPick(AttachSource.CAMERA) }
            SheetRow(R.string.native_conversation_photos, ThreadIcons.Image, SharedTags.ATTACH_PHOTOS) { open = false; onPick(AttachSource.PHOTOS) }
            SheetRow(R.string.native_conversation_files, ThreadIcons.File, SharedTags.ATTACH_FILES) { open = false; onPick(AttachSource.FILES) }
            Spacer(Modifier.height(16.dp))
        }
    }
}

@Composable
private fun SheetRow(label: Int, icon: ImageVector, tag: String, onClick: () -> Unit) {
    Surface(onClick = onClick, color = Color.Transparent, modifier = Modifier.fillMaxWidth().testTag(tag)) {
        Row(Modifier.padding(horizontal = 24.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            Icon(icon, contentDescription = null)
            Text(stringResource(label), style = MaterialTheme.typography.bodyLarge)
        }
    }
}

// ---- file list -----------------------------------------------------------------------

/** What an entity's file list shows: still loading, failed (never "No files yet."), or its files. */
sealed interface FileListState {
    data object Loading : FileListState

    data object Failed : FileListState

    data class Loaded(val items: List<AttachmentItem>) : FileListState
}

/**
 * An entity's files (web `FileList`): one row each with its icon, name and size and a menu
 * (Open, Share, Save, Print, Delete when allowed). Loading draws skeleton rows; a failed load
 * says so with Retry; offline shows what is cached with the calm banner.
 */
@Composable
fun FileList(state: FileListState, offline: Boolean, actions: FileActions, onRetry: () -> Unit, modifier: Modifier = Modifier) {
    Column(modifier.fillMaxWidth().testTag(SharedTags.LIST)) {
        if (offline) OfflineBanner()
        when (state) {
            FileListState.Loading -> Column(Modifier.testTag(SharedTags.LIST_LOADING)) {
                repeat(3) {
                    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Box(Modifier.size(24.dp).clip(RoundedCornerShape(6.dp)).background(MaterialTheme.colorScheme.surfaceContainerHigh))
                        Box(Modifier.height(16.dp).fillMaxWidth(0.6f).clip(RoundedCornerShape(6.dp)).background(MaterialTheme.colorScheme.surfaceContainerHigh))
                    }
                }
            }
            FileListState.Failed -> ErrorState(stringResource(R.string.kernel_filesUi_loadFailed), onRetry = onRetry, testTag = SharedTags.LIST_FAILED)
            is FileListState.Loaded -> if (state.items.isEmpty()) {
                Text(
                    stringResource(R.string.kernel_filesUi_noFilesYet),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(16.dp).testTag(SharedTags.LIST_EMPTY),
                )
            } else {
                for (item in state.items) FileRow(item, actions)
            }
        }
    }
}

@Composable
private fun FileRow(item: AttachmentItem, actions: FileActions) {
    var menu by remember { mutableStateOf(false) }
    var confirm by remember { mutableStateOf(false) }
    ListItem(
        headlineContent = { Text(item.name) },
        supportingContent = { Text(fileSize(item.sizeBytes)) },
        leadingContent = { Icon(fileIcon(item.kind), contentDescription = null) },
        trailingContent = {
            Box {
                IconButton(onClick = { menu = true }, modifier = Modifier.testTag(SharedTags.fileAction(item.id, "menu"))) {
                    Icon(ThreadIcons.MoreVert, contentDescription = stringResource(R.string.native_sharedFiles_fileActions, item.name))
                }
                LiaisonDropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    MenuRow(R.string.native_sharedFiles_open, item, "open") { menu = false; actions.open(item) }
                    MenuRow(R.string.native_tickets_shareFile, item, "share") { menu = false; actions.share(item) }
                    MenuRow(R.string.native_sharedFiles_save, item, "save") { menu = false; actions.save(item) }
                    MenuRow(R.string.native_tickets_printFile, item, "print") { menu = false; actions.print(item) }
                    if (actions.delete != null) MenuRow(R.string.kernel_common_delete, item, "delete") { menu = false; confirm = true }
                }
            }
        },
        modifier = Modifier.fillMaxWidth().testTag(SharedTags.fileRow(item.id)),
    )
    val delete = actions.delete
    if (confirm && delete != null) {
        LiaisonAlertDialog(
            onDismissRequest = { confirm = false },
            title = { Text(stringResource(R.string.native_sharedFiles_deleteTitle, item.name)) },
            confirmButton = {
                TextButton(onClick = { confirm = false; delete(item) }, modifier = Modifier.testTag(SharedTags.fileAction(item.id, "confirmDelete"))) {
                    Text(stringResource(R.string.kernel_common_delete))
                }
            },
            dismissButton = { TextButton(onClick = { confirm = false }, modifier = Modifier.testTag(SharedTags.fileAction(item.id, "cancelDelete"))) { Text(stringResource(R.string.kernel_common_cancel)) } },
        )
    }
}

@Composable
private fun MenuRow(label: Int, item: AttachmentItem, action: String, onClick: () -> Unit) {
    androidx.compose.material3.DropdownMenuItem(text = { Text(stringResource(label)) }, onClick = onClick, modifier = Modifier.testTag(SharedTags.fileAction(item.id, action)))
}

// ---- lightbox ------------------------------------------------------------------------

/**
 * Images full screen (web `ImageLightbox`): swipe between them, pinch or double-tap to
 * zoom, Share, Save and Print from the bar; Close or back dismisses.
 */
@Composable
fun ImageLightbox(images: List<AttachmentItem>, start: Int, loader: AttachmentImages, actions: FileActions, onDismiss: () -> Unit) {
    if (images.isEmpty()) return
    LiaisonFullScreenDialog(onDismissRequest = onDismiss) {
        val pager = rememberPagerState(initialPage = start.coerceIn(0, images.size - 1)) { images.size }
        Box(Modifier.fillMaxSize().background(Color.Black).testTag(SharedTags.LIGHTBOX)) {
            HorizontalPager(pager, modifier = Modifier.fillMaxSize()) { page -> ZoomableImage(images[page], loader) }
            val current = images[pager.currentPage]
            Row(Modifier.fillMaxWidth().safeDrawingPadding().padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onDismiss, modifier = Modifier.testTag(SharedTags.LIGHTBOX_CLOSE)) {
                    Icon(LiaisonIcons.Close, contentDescription = stringResource(R.string.kernel_close), tint = Color.White)
                }
                Text(
                    if (images.size > 1) stringResource(R.string.native_sharedFiles_imageOf, (pager.currentPage + 1).toString(), images.size.toString()) else current.name,
                    color = Color.White,
                    style = MaterialTheme.typography.titleSmall,
                    modifier = Modifier.weight(1f),
                )
            }
            Row(
                Modifier.align(Alignment.BottomCenter).fillMaxWidth().safeDrawingPadding().padding(8.dp),
                horizontalArrangement = Arrangement.SpaceEvenly,
            ) {
                IconButton(onClick = { actions.share(current) }, modifier = Modifier.testTag(SharedTags.LIGHTBOX_SHARE)) {
                    Icon(SharedIcons.Share, contentDescription = stringResource(R.string.native_tickets_shareFile), tint = Color.White)
                }
                IconButton(onClick = { actions.save(current) }, modifier = Modifier.testTag(SharedTags.LIGHTBOX_SAVE)) {
                    Icon(SharedIcons.Download, contentDescription = stringResource(R.string.native_sharedFiles_save), tint = Color.White)
                }
                IconButton(onClick = { actions.print(current) }, modifier = Modifier.testTag(SharedTags.LIGHTBOX_PRINT)) {
                    Icon(SharedIcons.Print, contentDescription = stringResource(R.string.native_tickets_printFile), tint = Color.White)
                }
            }
        }
    }
}

@Composable
private fun ZoomableImage(item: AttachmentItem, loader: AttachmentImages) {
    val image by produceState<ImageResult>(ImageResult.Loading, item.id) { value = loader.load(item.id)?.let { ImageResult.Ready(it) } ?: ImageResult.Missing }
    var scale by remember { mutableFloatStateOf(1f) }
    var dx by remember { mutableFloatStateOf(0f) }
    var dy by remember { mutableFloatStateOf(0f) }
    val zoom = rememberTransformableState { change, pan, _ ->
        scale = (scale * change).coerceIn(1f, 5f)
        if (scale > 1f) {
            dx += pan.x
            dy += pan.y
        } else {
            dx = 0f
            dy = 0f
        }
    }
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        when (val r = image) {
            is ImageResult.Ready -> Image(
                r.bitmap,
                contentDescription = item.name,
                contentScale = ContentScale.Fit,
                modifier = Modifier.fillMaxSize()
                    // Panning only while zoomed in: at 1x a swipe goes to the pager.
                    .transformable(zoom, canPan = { scale > 1f })
                    .pointerInput(item.id) {
                        detectTapGestures(onDoubleTap = {
                            scale = if (scale > 1f) 1f else 2.5f
                            dx = 0f
                            dy = 0f
                        })
                    }
                    .graphicsLayer(scaleX = scale, scaleY = scale, translationX = dx, translationY = dy),
            )
            ImageResult.Missing -> Text(stringResource(R.string.knowledge_files_unavailable), color = Color.White)
            ImageResult.Loading -> Text(stringResource(R.string.knowledge_files_loading), color = Color.White.copy(alpha = 0.7f), modifier = Modifier.width(240.dp))
        }
    }
}
