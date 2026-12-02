// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.knowledge

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetKnowledgeTreeDataItem
import sh.liaison.core.contract.GetKnowledgeTreeDataItemKind

/** What a tree node is: a folder, or one of the server's three virtual buckets of pages. */
enum class FolderKind { FOLDER, PERSONAL_NOTES, UNFILED, SHARED_WITH_ME }

/** A page as the tree lists it (its title as this reader may see it). */
@Serializable
data class TreePage(val id: String, val title: String, val canEdit: Boolean, val synced: Boolean)

/**
 * A node of the knowledge tree (`GET /api/knowledge/collections/tree`): a folder with its
 * folders and pages, or a virtual bucket (personal notes, unfiled, shared with me) holding
 * pages only. [ownerUserId] null: a folder of the organization; else a personal folder.
 */
@Serializable
data class TreeFolder(
    val id: String,
    val kind: FolderKind,
    val name: String,
    val parentId: String?,
    val ownerUserId: String?,
    /** The root folder of a synced source: read-only, never renamed, moved or deleted here. */
    val synced: Boolean,
    /** The folder's own page, when this reader may open it. */
    val indexDocumentId: String?,
    val folders: List<TreeFolder>,
    val pages: List<TreePage>,
) {
    val isVirtual: Boolean get() = kind != FolderKind.FOLDER

    /** Pages in this folder and every folder under it. */
    val pageCount: Int get() = pages.size + folders.sumOf { it.pageCount }
}

/** One row of the tree as a flat, keyed list draws it: a folder (open or closed) or a page, at [depth]. */
sealed interface TreeRow {
    val key: String
    val depth: Int

    data class Folder(val folder: TreeFolder, override val depth: Int, val open: Boolean) : TreeRow {
        override val key: String get() = "f:${folder.id}"
        val hasInside: Boolean get() = folder.folders.isNotEmpty() || folder.pages.isNotEmpty()
    }

    data class Page(val page: TreePage, val folderId: String, override val depth: Int) : TreeRow {
        override val key: String get() = "p:$folderId:${page.id}"
    }
}

/** A folder a page or a folder can move into, with where it is ("Shared with org / Policies"). */
data class MoveTarget(val id: String, val name: String, val path: List<String>, val personal: Boolean)

/**
 * The knowledge tree of one reader (web `KnowledgeCollectionTree` / sidebar): the server's
 * roots split the way the web sidebar splits them, Personal (the reader's own folders and
 * personal notes) and Shared with org (the organization's folders), plus the Shared with me
 * and Unfiled buckets. Rows are flattened for a lazy list: one row per open folder's
 * content, keyed so a refresh does not make the list jump.
 */
class KnowledgeTree(val roots: List<TreeFolder>, private val userId: String?) {
    private val byId: Map<String, TreeFolder> = buildMap { roots.forEach { index(it, this) } }
    private val parents: Map<String, String> = buildMap { roots.forEach { parentsOf(it, this) } }

    /** The reader's own folders, and their personal notes bucket last. */
    val personal: List<TreeFolder> =
        roots.filter { it.kind == FolderKind.FOLDER && it.ownerUserId != null && it.ownerUserId == userId } +
            roots.filter { it.kind == FolderKind.PERSONAL_NOTES }

    /** The organization's top-level folders. */
    val shared: List<TreeFolder> = roots.filter { it.kind == FolderKind.FOLDER && it.ownerUserId == null }

    val sharedWithMe: TreeFolder? = roots.firstOrNull { it.kind == FolderKind.SHARED_WITH_ME }
    val unfiled: TreeFolder? = roots.firstOrNull { it.kind == FolderKind.UNFILED }

    val isEmpty: Boolean get() = roots.isEmpty()

    fun folder(id: String): TreeFolder? = byId[id]

    /** The folders from the top down to [id] (included); empty when the tree does not hold it. */
    fun path(id: String): List<TreeFolder> {
        val out = ArrayList<TreeFolder>()
        var at: String? = id
        val seen = HashSet<String>()
        while (at != null && seen.add(at)) {
            val f = byId[at] ?: break
            out.add(f)
            at = parents[at]
        }
        return out.asReversed()
    }

    /** Every real folder holding page [pageId] (a page may sit in several). */
    fun placesOf(pageId: String): List<TreeFolder> =
        byId.values.filter { it.kind == FolderKind.FOLDER && it.pages.any { p -> p.id == pageId } }

    /** A page's title as the tree has it (null: not in this reader's tree). */
    fun pageTitle(pageId: String): String? {
        for (f in byId.values) f.pages.firstOrNull { it.id == pageId }?.let { return it.title }
        return null
    }

    /** [folders] flattened: each folder, then (when it is in [open]) its folders and pages one level deeper. */
    fun rows(folders: List<TreeFolder>, open: Set<String>, depth: Int = 0): List<TreeRow> {
        val out = ArrayList<TreeRow>()
        fun walk(f: TreeFolder, d: Int) {
            val isOpen = f.id in open
            out.add(TreeRow.Folder(f, d, isOpen))
            if (!isOpen) return
            f.folders.forEach { walk(it, d + 1) }
            f.pages.forEach { out.add(TreeRow.Page(it, f.id, d + 1)) }
        }
        folders.forEach { walk(it, depth) }
        return out
    }

    /**
     * The folders a move may go to, matching [query] (any part of the name, case-insensitive),
     * leaving out [excluding] and everything under it (a folder cannot go inside itself) and
     * synced folders (they mirror another app). Shared folders first, then personal ones.
     */
    fun moveTargets(query: String = "", excluding: String? = null): List<MoveTarget> {
        val blocked = HashSet<String>()
        excluding?.let { id -> byId[id]?.let { collect(it, blocked) } }
        val q = query.trim().lowercase()
        val out = ArrayList<MoveTarget>()
        fun walk(f: TreeFolder, trail: List<String>, personal: Boolean) {
            if (f.kind != FolderKind.FOLDER || f.id in blocked || f.synced) return
            val here = trail + f.name
            if (q.isEmpty() || f.name.lowercase().contains(q)) out.add(MoveTarget(f.id, f.name, trail, personal))
            f.folders.forEach { walk(it, here, personal) }
        }
        shared.forEach { walk(it, emptyList(), false) }
        personal.forEach { walk(it, emptyList(), true) }
        return out
    }

    private fun index(f: TreeFolder, into: MutableMap<String, TreeFolder>) {
        into[f.id] = f
        f.folders.forEach { index(it, into) }
    }

    private fun parentsOf(f: TreeFolder, into: MutableMap<String, String>) {
        f.folders.forEach {
            into[it.id] = f.id
            parentsOf(it, into)
        }
    }

    private fun collect(f: TreeFolder, into: MutableSet<String>) {
        into.add(f.id)
        f.folders.forEach { collect(it, into) }
    }

    companion object {
        /** The tree from the route's answer; a child the app cannot read is left out, never fatal. */
        fun of(items: List<GetKnowledgeTreeDataItem>, userId: String?): KnowledgeTree =
            KnowledgeTree(items.map(::node), userId)

        fun node(item: GetKnowledgeTreeDataItem): TreeFolder = TreeFolder(
            id = item.id,
            kind = when (item.kind) {
                GetKnowledgeTreeDataItemKind.PERSONAL_NOTES -> FolderKind.PERSONAL_NOTES
                GetKnowledgeTreeDataItemKind.UNFILED -> FolderKind.UNFILED
                GetKnowledgeTreeDataItemKind.SHARED_WITH_ME -> FolderKind.SHARED_WITH_ME
                else -> FolderKind.FOLDER
            },
            name = item.name,
            parentId = item.parentId,
            ownerUserId = item.ownerUserId,
            synced = item.syncedSourceId != null,
            indexDocumentId = item.indexDocumentId,
            folders = item.children.mapNotNull { child ->
                runCatching { ContractJson.decodeFromJsonElement(GetKnowledgeTreeDataItem.serializer(), JsonObject(child)) }
                    .getOrNull()?.let(::node)
            },
            pages = item.documents.map { TreePage(it.id, it.title, it.canEdit, it.syncedSourceId != null) },
        )
    }
}
