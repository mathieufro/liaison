// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.cache

import app.cash.sqldelight.db.SqlDriver
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import sh.liaison.core.cache.db.LiaisonDb
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetOwnProfileData
import sh.liaison.core.contract.ListApprovalsDataItem
import sh.liaison.core.contract.ListAttentionItemsDataItemsItem
import sh.liaison.core.contract.ListThreadMessagesDataItem
import sh.liaison.core.contract.ListThreadsDataItem
import sh.liaison.core.realtime.CursorStore
import sh.liaison.core.server.ServerOrigin
import sh.liaison.core.server.SessionScope
import kotlin.time.Clock
import kotlin.time.ExperimentalTime

/**
 * A cached read (S17): the rows the device holds, and whether they may be out of date.
 * [stale] is true when the app is offline, when the collection was never fetched whole,
 * when an event (or a `sync` frame) said it changed since, or when it is older than the
 * cache's max age. A stale read still renders; the app shows its calm offline/refreshing
 * indicator and refetches when it can.
 */
data class Cached<T>(val value: T, val stale: Boolean, val fetchedAtMillis: Long?)

/** Where a thread's next older page starts ([LiaisonCache.messagePage]). */
data class MessagePage(val olderCursor: String?, val hasOlder: Boolean)

/** One cached collection of one server + org: what [LiaisonCache.invalidate] marks. */
sealed interface CacheCollection {
    val key: String

    data object Threads : CacheCollection {
        override val key: String = "threads"
    }

    data class ThreadMessages(val threadId: String) : CacheCollection {
        override val key: String get() = "thread_messages:$threadId"
    }

    data object Attention : CacheCollection {
        override val key: String = "attention"
    }

    data object Approvals : CacheCollection {
        override val key: String = "approvals"
    }

    data object Profile : CacheCollection {
        override val key: String = "profile"
    }

    /** One list of P4 entity rows ([kind] `contact`, `company`, ...; [listKey] a search or a filter, '' the plain list). */
    data class Entities(val kind: String, val listKey: String = "") : CacheCollection {
        override val key: String get() = "entities:$kind:$listKey"
    }
}

/**
 * The offline cache (spec S17): servers, orgs, minimal user profiles, thread list rows,
 * per-thread messages with their paging cursor, attention items, approvals and the realtime
 * resume cursor, every row keyed by [SessionScope] (server origin + orgId + the signed-in
 * user, P1C-6). Writes come from REST reads (`put*`, which also mark
 * the collection fetched) and from realtime events ([CacheInvalidator]).
 *
 * Writes made offline are never queued here: the cache only mirrors what the server said.
 *
 * Synchronous SQLite calls: the app calls the cache off the main thread.
 */
@OptIn(ExperimentalTime::class)
class LiaisonCache(
    driver: SqlDriver,
    /** Wall clock in epoch milliseconds (tests pass a fake). */
    private val now: () -> Long = { Clock.System.now().toEpochMilliseconds() },
    /** A fetched collection older than this reads as stale even with no event. */
    private val maxAgeMillis: Long = DEFAULT_MAX_AGE_MILLIS,
) {
    /** For Swift and Android: the default clock and max age. */
    constructor(driver: SqlDriver) : this(driver, { Clock.System.now().toEpochMilliseconds() }, DEFAULT_MAX_AGE_MILLIS)

    private val db = LiaisonDb(driver)
    private val q = db.cacheQueries

    private val _online = MutableStateFlow(true)

    /** Whether the device can reach its servers (the app sets it from its network monitor). */
    val online: StateFlow<Boolean> = _online.asStateFlow()

    private val _revision = MutableStateFlow(0L)

    /** Bumps on every write: a screen re-reads what it shows when this changes. */
    val revision: StateFlow<Long> = _revision.asStateFlow()

    fun setOnline(value: Boolean) {
        _online.value = value
    }

    // ---- servers, orgs, profiles -------------------------------------------------------

    fun putServer(server: ServerOrigin, label: String?) = write {
        q.upsertServer(server.origin, label, now())
    }

    fun servers(): List<String> = q.servers().executeAsList().map { it.origin }

    fun putOrg(server: ServerOrigin, orgId: String, name: String?) = write {
        q.upsertOrg(server.origin, orgId, name, now())
    }

    fun orgs(server: ServerOrigin): List<CachedOrg> =
        q.orgs(server.origin).executeAsList().map { CachedOrg(it.org_id, it.name) }

    /** The signed-in user's own profile: its scope is (server, its org, itself). */
    fun putProfile(server: ServerOrigin, profile: GetOwnProfileData) = write {
        q.upsertUser(server.origin, profile.orgId, profile.id, profile.id, profile.name, profile.email, profile.avatarUrl, now())
        q.markFetched(server.origin, profile.orgId, profile.id, CacheCollection.Profile.key, now())
    }

    fun putUser(scope: SessionScope, user: CachedUser) = write {
        q.upsertUser(scope.server.origin, scope.orgId, scope.userId, user.id, user.name, user.email, user.avatarUrl, now())
    }

    fun user(scope: SessionScope, userId: String): CachedUser? =
        q.user(scope.server.origin, scope.orgId, scope.userId, userId).executeAsOneOrNull()?.let { CachedUser(it.user_id, it.name, it.email, it.avatar_url) }

    // ---- threads ---------------------------------------------------------------------------

    /** The first page of the thread list, fetched whole: replaces every cached row. */
    fun putThreads(scope: SessionScope, threads: List<ListThreadsDataItem>) = write {
        q.deleteThreads(scope.server.origin, scope.orgId, scope.userId)
        threads.forEach { upsertThreadRow(scope, it) }
        q.markFetched(scope.server.origin, scope.orgId, scope.userId, CacheCollection.Threads.key, now())
    }

    /** One thread row (a later page, or a patch from an event); freshness unchanged. */
    fun putThread(scope: SessionScope, thread: ListThreadsDataItem) = write {
        upsertThreadRow(scope, thread)
    }

    fun threads(scope: SessionScope): Cached<List<ListThreadsDataItem>> =
        cached(scope, CacheCollection.Threads) {
            q.threads(scope.server.origin, scope.orgId, scope.userId).executeAsList().mapNotNull { decode(ListThreadsDataItem.serializer(), it) }
        }

    fun thread(scope: SessionScope, threadId: String): ListThreadsDataItem? =
        q.thread(scope.server.origin, scope.orgId, scope.userId, threadId).executeAsOneOrNull()?.let { decode(ListThreadsDataItem.serializer(), it) }

    /** A thread the user left or lost: its row, messages and paging go. */
    fun removeThread(scope: SessionScope, threadId: String) = write {
        q.deleteThread(scope.server.origin, scope.orgId, scope.userId, threadId)
        q.deleteThreadMessages(scope.server.origin, scope.orgId, scope.userId, threadId)
        q.deleteMessagePage(scope.server.origin, scope.orgId, scope.userId, threadId)
        q.deleteFreshness(scope.server.origin, scope.orgId, scope.userId, CacheCollection.ThreadMessages(threadId).key)
    }

    private fun upsertThreadRow(scope: SessionScope, thread: ListThreadsDataItem) {
        val sortAt = thread.lastMessage?.createdAt ?: thread.updatedAt
        val pinned = if (thread.isPinned || thread.isPinnedByUser) 1L else 0L
        q.upsertThread(scope.server.origin, scope.orgId, scope.userId, thread.id, pinned, sortAt, encode(ListThreadsDataItem.serializer(), thread))
    }

    // ---- messages --------------------------------------------------------------------------

    /**
     * A page of one thread's messages. [newest] = the latest page (opening the thread, or a
     * refetch): the thread's cached messages are replaced and the collection is fetched.
     * Otherwise an older page (scrolling back): rows are added, freshness unchanged.
     * [olderCursor]/[hasOlder] say where the next older page starts.
     */
    fun putMessages(
        scope: SessionScope,
        threadId: String,
        messages: List<ListThreadMessagesDataItem>,
        olderCursor: String?,
        hasOlder: Boolean,
        newest: Boolean,
    ) = write {
        if (newest) q.deleteThreadMessages(scope.server.origin, scope.orgId, scope.userId, threadId)
        messages.forEach { upsertMessageRow(scope, it) }
        if (newest || olderCursor != null || !hasOlder) {
            q.upsertMessagePage(scope.server.origin, scope.orgId, scope.userId, threadId, olderCursor, if (hasOlder) 1L else 0L)
        }
        if (newest) q.markFetched(scope.server.origin, scope.orgId, scope.userId, CacheCollection.ThreadMessages(threadId).key, now())
    }

    /** One message (from an event); freshness unchanged. */
    fun putMessage(scope: SessionScope, message: ListThreadMessagesDataItem) = write {
        upsertMessageRow(scope, message)
    }

    fun message(scope: SessionScope, messageId: String): ListThreadMessagesDataItem? =
        q.message(scope.server.origin, scope.orgId, scope.userId, messageId).executeAsOneOrNull()?.let { decode(ListThreadMessagesDataItem.serializer(), it) }

    fun deleteMessage(scope: SessionScope, messageId: String) = write {
        q.deleteMessage(scope.server.origin, scope.orgId, scope.userId, messageId)
    }

    /** The channel view of a thread, oldest first: top-level messages and replies also posted there. */
    fun messages(scope: SessionScope, threadId: String): Cached<List<ListThreadMessagesDataItem>> =
        cached(scope, CacheCollection.ThreadMessages(threadId)) {
            q.channelMessages(scope.server.origin, scope.orgId, scope.userId, threadId).executeAsList()
                .mapNotNull { decode(ListThreadMessagesDataItem.serializer(), it) }
        }

    /** The replies under [replyRootId], oldest first (the reply panel). */
    fun replies(scope: SessionScope, threadId: String, replyRootId: String): Cached<List<ListThreadMessagesDataItem>> =
        cached(scope, CacheCollection.ThreadMessages(threadId)) {
            q.replyMessages(scope.server.origin, scope.orgId, scope.userId, threadId, replyRootId).executeAsList()
                .mapNotNull { decode(ListThreadMessagesDataItem.serializer(), it) }
        }

    fun messagePage(scope: SessionScope, threadId: String): MessagePage? =
        q.messagePage(scope.server.origin, scope.orgId, scope.userId, threadId).executeAsOneOrNull()?.let { MessagePage(it.older_cursor, it.has_older != 0L) }

    private fun upsertMessageRow(scope: SessionScope, message: ListThreadMessagesDataItem) {
        val inChannel = if (message.replyRootId == null || message.alsoInChannel) 1L else 0L
        q.upsertMessage(
            scope.server.origin,
            scope.orgId,
            scope.userId,
            message.threadId,
            message.id,
            message.createdAt,
            message.replyRootId,
            inChannel,
            encode(ListThreadMessagesDataItem.serializer(), message),
        )
    }

    // ---- attention, approvals --------------------------------------------------------------

    /** Home's attention feed, fetched whole: replaces every cached item. */
    fun putAttentionItems(scope: SessionScope, items: List<ListAttentionItemsDataItemsItem>) = write {
        q.deleteAttentionItems(scope.server.origin, scope.orgId, scope.userId)
        items.forEach {
            q.upsertAttentionItem(
                scope.server.origin, scope.orgId, scope.userId, it.id, it.urgency, it.occurredAt,
                encode(ListAttentionItemsDataItemsItem.serializer(), it),
            )
        }
        q.markFetched(scope.server.origin, scope.orgId, scope.userId, CacheCollection.Attention.key, now())
    }

    fun attentionItems(scope: SessionScope): Cached<List<ListAttentionItemsDataItemsItem>> =
        cached(scope, CacheCollection.Attention) {
            q.attentionItems(scope.server.origin, scope.orgId, scope.userId).executeAsList()
                .mapNotNull { decode(ListAttentionItemsDataItemsItem.serializer(), it) }
        }

    /** The approvals list, fetched whole: replaces every cached approval. */
    fun putApprovals(scope: SessionScope, approvals: List<ListApprovalsDataItem>) = write {
        q.deleteApprovals(scope.server.origin, scope.orgId, scope.userId)
        approvals.forEach { upsertApprovalRow(scope, it) }
        q.markFetched(scope.server.origin, scope.orgId, scope.userId, CacheCollection.Approvals.key, now())
    }

    /** One approval (opened, or decided); freshness unchanged. */
    fun putApproval(scope: SessionScope, approval: ListApprovalsDataItem) = write {
        upsertApprovalRow(scope, approval)
    }

    fun approvals(scope: SessionScope): Cached<List<ListApprovalsDataItem>> =
        cached(scope, CacheCollection.Approvals) {
            q.approvals(scope.server.origin, scope.orgId, scope.userId).executeAsList().mapNotNull { decode(ListApprovalsDataItem.serializer(), it) }
        }

    fun approval(scope: SessionScope, approvalId: String): ListApprovalsDataItem? =
        q.approval(scope.server.origin, scope.orgId, scope.userId, approvalId).executeAsOneOrNull()?.let { decode(ListApprovalsDataItem.serializer(), it) }

    private fun upsertApprovalRow(scope: SessionScope, approval: ListApprovalsDataItem) {
        q.upsertApproval(
            scope.server.origin, scope.orgId, scope.userId, approval.id, approval.status.wire, approval.createdAt,
            encode(ListApprovalsDataItem.serializer(), approval),
        )
    }

    // ---- P4 entity rows (contacts, companies, ...) -------------------------------------------

    /** A list of [kind] rows fetched whole ([listKey] its search or filter): replaces that list. */
    fun <T> putEntityList(scope: SessionScope, kind: String, listKey: String, rows: List<T>, serializer: KSerializer<T>, id: (T) -> String) = write {
        val o = scope.server.origin
        q.deleteEntityList(o, scope.orgId, scope.userId, kind, listKey)
        rows.forEachIndexed { i, row -> q.upsertEntityRow(o, scope.orgId, scope.userId, kind, listKey, id(row), i.toLong(), encode(serializer, row)) }
        q.markFetched(o, scope.orgId, scope.userId, CacheCollection.Entities(kind, listKey).key, now())
    }

    fun <T> entityList(scope: SessionScope, kind: String, listKey: String, serializer: KSerializer<T>): Cached<List<T>> =
        cached(scope, CacheCollection.Entities(kind, listKey)) {
            q.entityRows(scope.server.origin, scope.orgId, scope.userId, kind, listKey).executeAsList().mapNotNull { decode(serializer, it) }
        }

    /** One entity read alone (a detail screen). */
    fun <T> putEntity(scope: SessionScope, kind: String, id: String, value: T, serializer: KSerializer<T>) = write {
        q.upsertEntityRow(scope.server.origin, scope.orgId, scope.userId, kind, "", id, 0, encode(serializer, value))
    }

    fun <T> entity(scope: SessionScope, kind: String, id: String, serializer: KSerializer<T>): T? =
        q.entityRow(scope.server.origin, scope.orgId, scope.userId, kind, id).executeAsOneOrNull()?.let { decode(serializer, it) }

    /** The entity is gone (deleted, merged away): from its detail and every list. */
    fun removeEntity(scope: SessionScope, kind: String, id: String) = write {
        q.deleteEntity(scope.server.origin, scope.orgId, scope.userId, kind, id)
    }

    // ---- freshness -------------------------------------------------------------------------

    // ---- screen snapshots (P4) --------------------------------------------------------------

    /** Keeps [json], a screen's last answer as the app encodes it, under [key] for [scope]. */
    fun putSnapshot(scope: SessionScope, key: String, json: String) = write {
        q.upsertSnapshot(scope.server.origin, scope.orgId, scope.userId, key, now(), json)
    }

    /** The screen's last answer under [key], stale offline or once older than the cache's max age. */
    fun snapshot(scope: SessionScope, key: String): Cached<String>? {
        val row = q.snapshotRow(scope.server.origin, scope.orgId, scope.userId, key).executeAsOneOrNull() ?: return null
        val stale = !_online.value || now() - row.fetched_at > maxAgeMillis
        return Cached(row.json, stale, row.fetched_at)
    }

    /** The entity is gone (deleted, merged away, access ended): its snapshot goes too. */
    fun removeSnapshot(scope: SessionScope, key: String) = write {
        q.deleteSnapshot(scope.server.origin, scope.orgId, scope.userId, key)
    }

    /** An event says [collection] changed: its rows stay and read as stale until refetched. */
    fun invalidate(scope: SessionScope, collection: CacheCollection) = write {
        q.invalidate(scope.server.origin, scope.orgId, scope.userId, collection.key)
    }

    /** `sync` (ResyncRequired): every collection of this server + org reads as stale. */
    fun invalidateAll(scope: SessionScope) = write {
        q.invalidateOrg(scope.server.origin, scope.orgId, scope.userId)
    }

    /** Whether [collection] would read as stale now. */
    fun isStale(scope: SessionScope, collection: CacheCollection): Boolean =
        freshnessOf(scope, collection).second

    /**
     * The session on [server] ended (logout, refresh refused, reuse revoked): every row a
     * user saw there goes, with the resume cursors. The server and org lists stay (they
     * are the device's, as the saved servers are).
     */
    fun clearSessions(server: ServerOrigin) = write {
        val o = server.origin
        q.clearServerFreshness(o)
        q.clearServerThreads(o)
        q.clearServerMessages(o)
        q.clearServerMessagePages(o)
        q.clearServerAttention(o)
        q.clearServerApprovals(o)
        q.clearServerEntityRows(o)
        q.clearServerUsers(o)
        q.clearServerSnapshots(o)
        q.clearServerCursors(o)
    }

    /** [scope]'s user is the one signed in on its server now: any other account's rows there go. */
    fun keepOnly(scope: SessionScope) = write {
        val o = scope.server.origin
        val v = scope.userId
        q.clearOtherFreshness(o, v)
        q.clearOtherThreads(o, v)
        q.clearOtherMessages(o, v)
        q.clearOtherMessagePages(o, v)
        q.clearOtherAttention(o, v)
        q.clearOtherApprovals(o, v)
        q.clearOtherEntityRows(o, v)
        q.clearOtherUsers(o, v)
        q.clearOtherSnapshots(o, v)
        q.clearOtherCursors(o, v)
    }

    /** The realtime resume cursors (P1C-5), kept with the rows they are the cursor of. */
    val cursors: CursorStore = object : CursorStore {
        override fun load(scope: SessionScope): Long =
            q.cursor(scope.server.origin, scope.orgId, scope.userId).executeAsOneOrNull() ?: 0L

        override fun save(scope: SessionScope, eventId: Long) {
            q.upsertCursor(scope.server.origin, scope.orgId, scope.userId, eventId)
        }

        override fun clear(scope: SessionScope) {
            q.deleteCursor(scope.server.origin, scope.orgId, scope.userId)
        }
    }

    /** A removed server: every row it left on the device goes. */
    fun clearServer(server: ServerOrigin) = write {
        val o = server.origin
        q.clearServerCursors(o)
        q.clearServerFreshness(o)
        q.clearServerThreads(o)
        q.clearServerMessages(o)
        q.clearServerMessagePages(o)
        q.clearServerAttention(o)
        q.clearServerApprovals(o)
        q.clearServerUsers(o)
        q.clearServerSnapshots(o)
        q.clearServerOrgs(o)
        q.deleteServer(o)
    }

    // ---- internals -------------------------------------------------------------------------

    private fun <T> cached(scope: SessionScope, collection: CacheCollection, read: () -> T): Cached<T> {
        val (fetchedAt, stale) = freshnessOf(scope, collection)
        return Cached(read(), stale, fetchedAt)
    }

    private fun freshnessOf(scope: SessionScope, collection: CacheCollection): Pair<Long?, Boolean> {
        val row = q.freshness(scope.server.origin, scope.orgId, scope.userId, collection.key).executeAsOneOrNull()
        val stale = !_online.value || row == null || row.valid == 0L || now() - row.fetched_at > maxAgeMillis
        return row?.fetched_at to stale
    }

    private fun write(block: () -> Unit) {
        db.transaction { block() }
        _revision.update { it + 1 }
    }

    private fun <T> encode(serializer: KSerializer<T>, value: T): String = ContractJson.encodeToString(serializer, value)

    /** A row this build cannot read (written by another version) is skipped, never a crash. */
    private fun <T> decode(serializer: KSerializer<T>, json: String): T? =
        try {
            ContractJson.decodeFromString(serializer, json)
        } catch (_: SerializationException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        }

    companion object {
        /** A day: past it a list reads as stale even when no event said so. */
        const val DEFAULT_MAX_AGE_MILLIS: Long = 24L * 60 * 60 * 1000
    }
}

data class CachedOrg(val orgId: String, val name: String?)

data class CachedUser(val id: String, val name: String?, val email: String?, val avatarUrl: String?)
