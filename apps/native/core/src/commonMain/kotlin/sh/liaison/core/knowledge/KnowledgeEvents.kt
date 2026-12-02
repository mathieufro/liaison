// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.knowledge

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.realtime.RealtimeEvent

/**
 * What a realtime frame means for the knowledge screens (the manifest's `views.wsHandlers`:
 * `document`, `collection`, `collection_membership`, `synced_source`). Each screen refetches
 * what it shows when a change names it; the tree and lists stay keyed so nothing jumps.
 */
sealed interface KnowledgeChange {
    /** A page changed (saved, renamed, verified, trashed, restored, shared). */
    data class Document(val id: String?, val action: String) : KnowledgeChange

    /** A folder or what is in it changed: the tree and that folder refetch. */
    data class Folder(val id: String?) : KnowledgeChange

    data object SyncedSource : KnowledgeChange

    /** The socket resumed without the events it missed: every screen refetches. */
    data object Resync : KnowledgeChange

    /** Whether the home (lists and tree) refetches. */
    val concernsHome: Boolean get() = this !is SyncedSource

    fun concernsDocument(docId: String): Boolean = when (this) {
        Resync -> true
        is Document -> id == null || id == docId
        else -> false
    }

    fun concernsFolder(folderId: String): Boolean = when (this) {
        Resync, is Document -> true
        is Folder -> id == null || id == folderId
        SyncedSource -> false
    }

    companion object {
        const val APP: String = "knowledge"

        fun of(event: RealtimeEvent): KnowledgeChange? {
            if (event is RealtimeEvent.ResyncRequired) return Resync
            if (event !is RealtimeEvent.Event) return null
            val p = event.payload
            if (p.app != APP) return null
            val data = p.data as? JsonObject
            fun str(key: String) = (data?.get(key) as? JsonPrimitive)?.contentOrNull
            return when (p.entity) {
                "document" -> Document(p.entityId ?: str("id"), p.action)
                "collection" -> Folder(p.entityId ?: str("id"))
                "collection_membership" -> Folder(str("collectionId") ?: str("collection_id"))
                "synced_source" -> SyncedSource
                else -> null
            }
        }
    }
}
