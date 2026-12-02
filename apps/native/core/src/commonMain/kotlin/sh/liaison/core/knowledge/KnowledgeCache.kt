// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.knowledge

import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import sh.liaison.core.cache.LiaisonCache
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetKnowledgeDocumentData
import sh.liaison.core.contract.GetKnowledgeFolderPageData
import sh.liaison.core.contract.ListKnowledgeSyncedSourcesDataItem
import sh.liaison.core.server.SessionScope

/** A cached screen and whether it may be out of date (offline, or older than the cache's max age). */
data class CachedCopy<T>(val value: T, val stale: Boolean)

/**
 * Knowledge's offline copies (S17) and the page drafts: snapshots in the core cache per
 * server, org and person, wiped with every other row at sign-out or a server switch. A
 * search's terms are never kept. A page that became unreadable (404/403) is forgotten.
 */
class KnowledgeCache(private val cache: LiaisonCache, private val scope: () -> SessionScope?) {
    fun home(): CachedCopy<KnowledgeHomeSnapshot>? = read(HOME, KnowledgeHomeSnapshot.serializer())

    fun putHome(value: KnowledgeHomeSnapshot) = write(HOME, value, KnowledgeHomeSnapshot.serializer())

    fun document(id: String): CachedCopy<GetKnowledgeDocumentData>? = read(doc(id), GetKnowledgeDocumentData.serializer())

    fun putDocument(value: GetKnowledgeDocumentData) = write(doc(value.id), value, GetKnowledgeDocumentData.serializer())

    fun folder(id: String): CachedCopy<GetKnowledgeFolderPageData>? = read(folder0(id), GetKnowledgeFolderPageData.serializer())

    fun putFolder(value: GetKnowledgeFolderPageData) = write(folder0(value.folder.id), value, GetKnowledgeFolderPageData.serializer())

    fun syncedSources(): CachedCopy<List<ListKnowledgeSyncedSourcesDataItem>>? = read(SOURCES, SOURCES_SERIALIZER)

    fun putSyncedSources(value: List<ListKnowledgeSyncedSourcesDataItem>) = write(SOURCES, value, SOURCES_SERIALIZER)

    fun forgetDocument(id: String) {
        val s = scope() ?: return
        cache.removeSnapshot(s, doc(id))
    }

    fun forgetFolder(id: String) {
        val s = scope() ?: return
        cache.removeSnapshot(s, folder0(id))
    }

    /** The page drafts of this person on this server (survive an app kill, wiped at sign-out). */
    val drafts: PageDrafts = object : PageDrafts {
        override fun get(docId: String): PageDraft? = read(draft(docId), PageDraft.serializer())?.value

        override fun put(draft: PageDraft) = write(draft(draft.docId), draft, PageDraft.serializer())

        override fun remove(docId: String) {
            val s = scope() ?: return
            cache.removeSnapshot(s, draft(docId))
            removeFromIndex(docId)
        }

        override fun all(): List<PageDraft> = index().mapNotNull { get(it) }
    }

    private fun index(): List<String> = read(DRAFT_INDEX, IDS)?.value.orEmpty()

    private fun addToIndex(docId: String) {
        val ids = index()
        if (docId !in ids) write(DRAFT_INDEX, ids + docId, IDS)
    }

    private fun removeFromIndex(docId: String) {
        val ids = index()
        if (docId in ids) write(DRAFT_INDEX, ids - docId, IDS)
    }

    private fun <T> read(key: String, serializer: KSerializer<T>): CachedCopy<T>? {
        val s = scope() ?: return null
        val row = runCatching { cache.snapshot(s, key) }.getOrNull() ?: return null
        val value = runCatching { ContractJson.decodeFromString(serializer, row.value) }.getOrNull() ?: return null
        return CachedCopy(value, row.stale)
    }

    private fun <T> write(key: String, value: T, serializer: KSerializer<T>) {
        val s = scope() ?: return
        runCatching { cache.putSnapshot(s, key, ContractJson.encodeToString(serializer, value)) }
        if (key.startsWith(DRAFT_PREFIX)) addToIndex(key.removePrefix(DRAFT_PREFIX))
    }

    private companion object {
        const val HOME = "knowledge:home"
        const val SOURCES = "knowledge:synced-sources"
        const val DRAFT_PREFIX = "knowledge:draft:"
        const val DRAFT_INDEX = "knowledge:drafts"
        val IDS = ListSerializer(String.serializer())
        val SOURCES_SERIALIZER = ListSerializer(ListKnowledgeSyncedSourcesDataItem.serializer())

        fun doc(id: String) = "knowledge:doc:$id"

        fun folder0(id: String) = "knowledge:folder:$id"

        fun draft(id: String) = "$DRAFT_PREFIX$id"
    }
}
