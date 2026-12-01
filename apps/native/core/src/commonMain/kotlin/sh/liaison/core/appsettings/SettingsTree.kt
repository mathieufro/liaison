// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.appsettings

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.put

// A `tree` block (categories, labels) edited as the web does (tree-model.ts, TreeBlock.tsx):
// every change is staged, then ONE reorder call sends the whole tree on the version it was
// loaded at (a conflict asks to reload). On a phone the drag is replaced by Move up / Move
// down / Move to…, with the same depth rule.

/** A node: [id] for a stored one, else a [key] minted here (sent as `tempId`). */
data class TreeNode(val key: String, val id: String?, val name: String, val children: List<TreeNode>)

/** A node as a row: its [depth] (1 = top level) and where it sits. */
data class TreeRow(
    val node: TreeNode,
    val depth: Int,
    val parentKey: String?,
    val index: Int,
    val siblingCount: Int,
    /** What changed since the load: shown as "New" / "Edited". */
    val change: TreeChange,
)

enum class TreeChange { NONE, NEW, EDITED }

/** Where a node may go with Move to…: top level or under [parentKey], labelled by [path]. */
data class TreeMoveTarget(val parentKey: String?, val path: List<String>)

/** The tree's staged state. Immutable: every edit answers a new editor (or null when refused). */
data class TreeEditor(
    val version: JsonElement,
    val roots: List<TreeNode>,
    val archived: List<TreeNode>,
    val maxDepth: Int,
    private val saved: Map<String, SavedPlace>,
    private val nextTemp: Int,
) {
    data class SavedPlace(val name: String, val parentKey: String?, val index: Int)

    /** Every node, depth first, with its depth and change. */
    val rows: List<TreeRow>
        get() {
            val out = ArrayList<TreeRow>()
            fun walk(list: List<TreeNode>, parent: String?, depth: Int) {
                list.forEachIndexed { i, n ->
                    val was = saved[n.key]
                    val change = when {
                        was == null -> TreeChange.NEW
                        was.name != n.name || was.parentKey != parent || was.index != i -> TreeChange.EDITED
                        else -> TreeChange.NONE
                    }
                    out += TreeRow(n, depth, parent, i, list.size, change)
                    walk(n.children, n.key, depth + 1)
                }
            }
            walk(roots, null, 1)
            return out
        }

    /** Staged changes (web `countChanges`): moved, renamed or new nodes, plus stored ones archived. */
    val changeCount: Int
        get() = rows.count { it.change != TreeChange.NONE } + archived.count { it.id != null }

    val isDirty: Boolean get() = changeCount > 0

    /** A new node named [name] under [parentKey] (null = top level); null when too deep or blank. */
    fun add(parentKey: String?, name: String): TreeEditor? {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return null
        val node = TreeNode("new-$nextTemp", null, trimmed, emptyList())
        if (parentKey == null) return copy(roots = roots + node, nextTemp = nextTemp + 1)
        val parentDepth = rows.firstOrNull { it.node.key == parentKey }?.depth ?: return null
        if (parentDepth + 1 > maxDepth) return null
        return copy(roots = mapNode(roots, parentKey) { it.copy(children = it.children + node) }, nextTemp = nextTemp + 1)
    }

    fun rename(key: String, name: String): TreeEditor? {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return null
        return copy(roots = mapNode(roots, key) { it.copy(name = trimmed) })
    }

    /** Moves [key] one place up ([delta] -1) or down (+1) among its siblings. */
    fun shift(key: String, delta: Int): TreeEditor? {
        val row = rows.firstOrNull { it.node.key == key } ?: return null
        val to = row.index + delta
        if (to < 0 || to >= row.siblingCount) return null
        return copy(roots = mapSiblings(roots, row.parentKey) { list -> list.toMutableList().apply { add(to, removeAt(row.index)) } })
    }

    /** Where [key] may move (web `canMove`): never into itself, never deeper than [maxDepth]. */
    fun moveTargets(key: String): List<TreeMoveTarget> {
        val node = find(key) ?: return emptyList()
        val height = heightOf(node)
        val inside = keysOf(node)
        val out = ArrayList<TreeMoveTarget>()
        val current = rows.firstOrNull { it.node.key == key }?.parentKey
        if (current != null && height <= maxDepth) out += TreeMoveTarget(null, emptyList())
        fun walk(list: List<TreeNode>, depth: Int, path: List<String>) {
            for (n in list) {
                val p = path + n.name
                if (n.key !in inside && n.key != current && depth + height <= maxDepth) out += TreeMoveTarget(n.key, p)
                if (n.key !in inside) walk(n.children, depth + 1, p)
            }
        }
        walk(roots, 1, emptyList())
        return out
    }

    /** Moves [key] last under [parentKey] (null = top level); null when not allowed. */
    fun moveTo(key: String, parentKey: String?): TreeEditor? {
        if (moveTargets(key).none { it.parentKey == parentKey }) return null
        val node = find(key) ?: return null
        val without = removeKey(roots, key)
        val next = if (parentKey == null) without + node else mapNode(without, parentKey) { it.copy(children = it.children + node) }
        return copy(roots = next)
    }

    /** Archives [key] and everything under it (stored ones are sent `archived: true`). */
    fun archive(key: String): TreeEditor? {
        val node = find(key) ?: return null
        val removed = ArrayList<TreeNode>()
        fun collect(n: TreeNode) {
            removed += n
            n.children.forEach(::collect)
        }
        collect(node)
        return copy(roots = removeKey(roots, key), archived = archived + removed)
    }

    /** The reorder tool's params (web `reorderPayload`): the whole tree, then the archived. */
    fun reorderParams(): JsonObject = buildJsonObject {
        put("baseVersion", version)
        put(
            "nodes",
            buildJsonArray {
                fun walk(list: List<TreeNode>, parent: TreeNode?) {
                    list.forEachIndexed { i, n ->
                        add(
                            buildJsonObject {
                                if (n.id != null) put("id", n.id) else put("tempId", n.key)
                                when {
                                    parent == null -> put("parentId", JsonNull)
                                    parent.id != null -> put("parentId", parent.id)
                                    else -> put("parentTempId", parent.key)
                                }
                                put("name", n.name)
                                put("sortOrder", i)
                            },
                        )
                        walk(n.children, n)
                    }
                }
                walk(roots, null)
                for (n in archived) {
                    val id = n.id ?: continue
                    val was = saved[n.key]
                    add(
                        buildJsonObject {
                            put("id", id)
                            put("parentId", was?.parentKey?.let(::JsonPrimitive) ?: JsonNull)
                            put("name", was?.name ?: n.name)
                            put("sortOrder", was?.index ?: 0)
                            put("archived", true)
                        },
                    )
                }
            },
        )
    }

    private fun find(key: String): TreeNode? = rows.firstOrNull { it.node.key == key }?.node

    companion object {
        /** The codes a reorder answers when the tree changed since it was loaded. */
        val CONFLICT_CODES: Set<String> = setOf("conflict", "version_conflict", "stale_version", "stale")

        /** The editor of a list tool's answer (web `treeFromRows`): archived rows and orphans dropped. */
        fun load(data: JsonElement?, maxDepth: Int): TreeEditor {
            val version = ((data as? JsonObject)?.get("version")) ?: JsonNull
            val roots = treeFromRows(SettingsValues.rowsOf(data))
            val saved = HashMap<String, SavedPlace>()
            fun index(list: List<TreeNode>, parent: String?) {
                list.forEachIndexed { i, n ->
                    saved[n.key] = SavedPlace(n.name, parent, i)
                    index(n.children, n.key)
                }
            }
            index(roots, null)
            return TreeEditor(version, roots, emptyList(), maxDepth, saved, 1)
        }

        internal fun treeFromRows(rows: List<JsonObject>): List<TreeNode> {
            data class Flat(val id: String, val parentId: String?, val name: String, val order: Double)
            fun str(e: JsonElement?): String? = (e as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull?.takeIf { it.isNotEmpty() }
            val live = rows.mapNotNull { r ->
                val id = str(r["id"]) ?: return@mapNotNull null
                val archived = str(r["archived_at"]) != null || str(r["archivedAt"]) != null ||
                    (r["archived"] as? JsonPrimitive)?.booleanOrNull == true
                if (archived) return@mapNotNull null
                val order = ((r["sortOrder"] ?: r["sort_order"]) as? JsonPrimitive)?.doubleOrNull ?: 0.0
                Flat(id, str(r["parentId"] ?: r["parent_id"]), str(r["name"]) ?: id, order)
            }
            val ids = live.map { it.id }.toSet()
            val byParent = live.filter { it.parentId == null || it.parentId in ids }.groupBy { it.parentId }
            fun build(parent: String?, seen: Set<String>): List<TreeNode> =
                byParent[parent].orEmpty()
                    .sortedWith(compareBy<Flat> { it.order }.thenBy { it.name })
                    .filter { it.id !in seen }
                    .map { TreeNode(it.id, it.id, it.name, build(it.id, seen + it.id)) }
            return build(null, emptySet())
        }

        private fun heightOf(n: TreeNode): Int = 1 + (n.children.maxOfOrNull(::heightOf) ?: 0)

        private fun keysOf(n: TreeNode): Set<String> = setOf(n.key) + n.children.flatMap(::keysOf)

        private fun mapNode(list: List<TreeNode>, key: String, f: (TreeNode) -> TreeNode): List<TreeNode> =
            list.map { n -> if (n.key == key) f(n) else n.copy(children = mapNode(n.children, key, f)) }

        private fun mapSiblings(list: List<TreeNode>, parentKey: String?, f: (List<TreeNode>) -> List<TreeNode>): List<TreeNode> =
            if (parentKey == null) f(list) else mapNode(list, parentKey) { it.copy(children = f(it.children)) }

        private fun removeKey(list: List<TreeNode>, key: String): List<TreeNode> =
            list.filter { it.key != key }.map { it.copy(children = removeKey(it.children, key)) }
    }
}
