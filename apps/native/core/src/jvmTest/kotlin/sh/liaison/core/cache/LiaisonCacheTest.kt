// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.cache

import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.runTest
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetOwnProfileData
import sh.liaison.core.contract.ListApprovalsDataItem
import sh.liaison.core.contract.ListAttentionItemsDataItemsItem
import sh.liaison.core.contract.ListThreadMessagesDataItem
import sh.liaison.core.contract.ListThreadsDataItem
import sh.liaison.core.contract.WsServerFrameEventPayload
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.core.server.ServerOrigin
import sh.liaison.core.server.SessionScope

/** The cache on the JVM SQLite driver: event-driven writes, offline stale reads, resync, keying. */
class LiaisonCacheTest {
    private val driver = JvmCacheDriverFactory().create()
    private var clock = 1_000_000L
    private val cache = LiaisonCache(driver, now = { clock }, maxAgeMillis = 60_000)

    private val a = ServerOrigin.parse("https://acme.liaison.sh")!!
    private val b = ServerOrigin.parse("https://liaison.example.com")!!
    private val org = "o1"
    private val sa = SessionScope(a, org, "u1")
    private val sb = SessionScope(b, org, "u1")
    private val sa2 = SessionScope(a, "o2", "u1")
    private val invalidator = CacheInvalidator(cache, sa)

    @AfterTest
    fun close() = driver.close()

    private fun threadRow(id: String, updatedAt: String = "2026-11-01T10:00:00Z", pinned: Boolean = false) =
        ContractJson.decodeFromString(
            ListThreadsDataItem.serializer(),
            """{"createdAt":"2026-11-01T00:00:00Z","discoverable":false,"handle":"h-$id","id":"$id","isMuted":false,
               "isPinned":$pinned,"isPinnedByUser":false,"notifyAllPosts":false,"participants":[],"tainted":false,
               "type":"thread","unreadCount":0,"updatedAt":"$updatedAt","title":"T $id"}""",
        )

    private fun messageRow(id: String, threadId: String = "th1", createdAt: String, content: String = "hi $id", replyRootId: String? = null) =
        ContractJson.decodeFromString(
            ListThreadMessagesDataItem.serializer(),
            """{"alsoInChannel":false,"attachments":[],"authorId":"u2","authorType":"user","content":"$content",
               "createdAt":"$createdAt","id":"$id","reactions":[],"replyAuthors":[],"replyCount":0,"threadId":"$threadId"
               ${replyRootId?.let { ",\"replyRootId\":\"$it\"" } ?: ""}}""",
        )

    private fun event(entity: String, action: String, data: String, app: String = "kernel", orgId: String? = org) =
        RealtimeEvent.Event(
            1,
            WsServerFrameEventPayload(
                action = action,
                app = app,
                data = ContractJson.parseToJsonElement(data),
                entity = entity,
                orgId = orgId,
            ),
        )

    @Test
    fun aFetchedListReadsFreshAndOfflineReadsTheSameRowsAsStale() {
        val never = cache.threads(sa)
        assertEquals(emptyList(), never.value)
        assertTrue(never.stale, "never fetched")

        cache.putThreads(sa, listOf(threadRow("t1", "2026-11-01T10:00:00Z"), threadRow("t2", "2026-11-02T10:00:00Z"), threadRow("t3", pinned = true)))
        val fresh = cache.threads(sa)
        assertFalse(fresh.stale)
        assertEquals(clock, fresh.fetchedAtMillis)
        assertEquals(listOf("t3", "t2", "t1"), fresh.value.map { it.id }, "pinned first, then newest")

        cache.setOnline(false)
        val offline = cache.threads(sa)
        assertTrue(offline.stale)
        assertEquals(listOf("t3", "t2", "t1"), offline.value.map { it.id })
        cache.setOnline(true)

        clock += 60_001
        assertTrue(cache.threads(sa).stale, "older than the max age")
    }

    @Test
    fun rowsAreKeyedByServerAndOrg() {
        cache.putThreads(sa, listOf(threadRow("t1")))
        cache.putThreads(sb, listOf(threadRow("t9")))
        cache.putThreads(sa2, listOf(threadRow("t5")))
        assertEquals(listOf("t1"), cache.threads(sa).value.map { it.id })
        assertEquals(listOf("t9"), cache.threads(sb).value.map { it.id })
        assertEquals(listOf("t5"), cache.threads(sa2).value.map { it.id })
        // Refetching replaces only that server + org's rows.
        cache.putThreads(sa, listOf(threadRow("t2")))
        assertEquals(listOf("t2"), cache.threads(sa).value.map { it.id })
        assertEquals(listOf("t9"), cache.threads(sb).value.map { it.id })
    }

    @Test
    fun messagesKeepTheirOrderAndPagingCursor() {
        cache.putMessages(sa, "th1", listOf(messageRow("m3", createdAt = "2026-11-01T10:03:00Z"), messageRow("m2", createdAt = "2026-11-01T10:02:00Z")), olderCursor = "m2", hasOlder = true, newest = true)
        assertEquals(MessagePage("m2", true), cache.messagePage(sa, "th1"))
        cache.putMessages(sa, "th1", listOf(messageRow("m1", createdAt = "2026-11-01T10:01:00Z")), olderCursor = null, hasOlder = false, newest = false)
        assertEquals(MessagePage(null, false), cache.messagePage(sa, "th1"))
        val read = cache.messages(sa, "th1")
        assertEquals(listOf("m1", "m2", "m3"), read.value.map { it.id })
        assertFalse(read.stale)
    }

    @Test
    fun aCreatedMessageArrivesFromItsEventAndMarksTheListAndAttentionStale() {
        cache.putThreads(sa, listOf(threadRow("th1")))
        cache.putAttentionItems(sa, emptyList())
        cache.putMessages(sa, "th1", emptyList(), null, hasOlder = false, newest = true)
        invalidator.apply(
            event(
                "message", "create",
                """{"id":"m1","threadId":"th1","authorId":"u2","authorName":"Ada","authorType":"user","authorAgentId":null,
                   "parentMessageId":null,"replyRootId":null,"alsoInChannel":false,"content":"hello","preview":"hello",
                   "participantIds":["u1","u2"],"mentions":null,"createdAt":"2026-11-01T10:00:00Z","threadType":"thread"}""",
            ),
        )
        val messages = cache.messages(sa, "th1")
        assertEquals(listOf("hello"), messages.value.map { it.content })
        assertEquals("Ada", messages.value.single().authorName)
        assertFalse(messages.stale, "the row came with the event")
        assertTrue(cache.threads(sa).stale)
        assertTrue(cache.attentionItems(sa).stale)
    }

    @Test
    fun aReplyLivesInItsReplyThreadNotTheChannel() {
        cache.putMessages(sa, "th1", listOf(messageRow("root", createdAt = "2026-11-01T10:00:00Z")), null, false, newest = true)
        invalidator.apply(event("message", "create", """{"id":"r1","threadId":"th1","authorId":"u2","authorType":"user","content":"re","replyRootId":"root","alsoInChannel":false,"createdAt":"2026-11-01T10:01:00Z"}"""))
        invalidator.apply(event("message", "create", """{"id":"r2","threadId":"th1","authorId":"u2","authorType":"user","content":"re2","replyRootId":"root","alsoInChannel":true,"createdAt":"2026-11-01T10:02:00Z"}"""))
        assertEquals(listOf("root", "r2"), cache.messages(sa, "th1").value.map { it.id })
        assertEquals(listOf("r1", "r2"), cache.replies(sa, "th1", "root").value.map { it.id })
    }

    @Test
    fun aCreateFrameWithoutWhatARowNeedsMarksTheThreadStaleInstead() {
        cache.putMessages(sa, "th1", emptyList(), null, false, newest = true)
        invalidator.apply(event("message", "create", """{"id":"m1","threadId":"th1","content":"no time"}"""))
        val read = cache.messages(sa, "th1")
        assertEquals(emptyList(), read.value)
        assertTrue(read.stale)
    }

    @Test
    fun anEditPatchesTheCachedMessageAndADeleteRemovesIt() {
        cache.putMessages(sa, "th1", listOf(messageRow("m1", createdAt = "2026-11-01T10:00:00Z", content = "before")), null, false, newest = true)
        invalidator.apply(event("message", "update", """{"id":"m1","threadId":"th1","content":"after","mentions":null,"editedAt":"2026-11-01T11:00:00Z","replyRootId":null}"""))
        val edited = cache.message(sa, "m1")!!
        assertEquals("after", edited.content)
        assertEquals("2026-11-01T11:00:00Z", edited.editedAt)
        assertEquals("u2", edited.authorId, "the rest of the row is kept")
        assertFalse(cache.messages(sa, "th1").stale)

        // An update for a message the device never saw: the thread refetches.
        invalidator.apply(event("message", "update", """{"id":"m9","threadId":"th1","content":"x"}"""))
        assertTrue(cache.messages(sa, "th1").stale)

        invalidator.apply(event("message", "delete", """{"id":"m1","threadId":"th1","replyRootId":null}"""))
        assertNull(cache.message(sa, "m1"))
    }

    @Test
    fun threadAndParticipantEvents() {
        cache.putThreads(sa, listOf(threadRow("t1"), threadRow("t2"), threadRow("t3")))
        cache.putMessages(sa, "t2", listOf(messageRow("m1", threadId = "t2", createdAt = "2026-11-01T10:00:00Z")), null, false, newest = true)

        invalidator.apply(event("thread", "update", """{"id":"t1","title":"renamed"}"""))
        assertTrue(cache.threads(sa).stale)
        assertEquals(3, cache.threads(sa).value.size)

        invalidator.apply(event("thread", "update", """{"id":"t3","isArchived":true}"""))
        assertNull(cache.thread(sa, "t3"))

        // Someone else leaving keeps the thread; this user being removed drops it and its messages.
        invalidator.apply(event("participant", "remove", """{"threadId":"t2","userId":"u7"}"""))
        assertEquals(setOf("t1", "t2"), cache.threads(sa).value.map { it.id }.toSet())
        invalidator.apply(event("participant", "remove", """{"threadId":"t2","userId":"u1"}"""))
        assertNull(cache.thread(sa, "t2"))
        assertNull(cache.message(sa, "m1"))
    }

    @Test
    fun approvalEventsMarkApprovalsAndAttentionStale() {
        cache.putApprovals(sa, listOf(approval("ap1")))
        cache.putAttentionItems(sa, listOf(attention("i1")))
        assertFalse(cache.approvals(sa).stale)
        invalidator.apply(event("approval_request", "update", """{"id":"ap1","status":"approved"}"""))
        assertTrue(cache.approvals(sa).stale)
        assertTrue(cache.attentionItems(sa).stale)
        assertEquals(listOf("ap1"), cache.approvals(sa).value.map { it.id }, "rows kept for offline reads")
        assertEquals("ap1", cache.approval(sa, "ap1")!!.id)
        assertEquals(listOf("i1"), cache.attentionItems(sa).value.map { it.id })
    }

    @Test
    fun anotherAppsAttentionEventMarksAttentionStale() {
        cache.putAttentionItems(sa, listOf(attention("i1")))
        invalidator.apply(event("thing", "update", """{}""", app = "projects"))
        assertFalse(cache.attentionItems(sa).stale)
        invalidator.apply(event("attention_item", "create", """{}""", app = "projects"))
        assertTrue(cache.attentionItems(sa).stale)
    }

    @Test
    fun aFrameForAnotherOrgIsIgnored() {
        cache.putMessages(sa, "th1", emptyList(), null, false, newest = true)
        invalidator.apply(event("message", "create", """{"id":"m1","threadId":"th1","authorId":"u2","authorType":"user","content":"x","createdAt":"2026-11-01T10:00:00Z"}""", orgId = "o2"))
        assertEquals(emptyList(), cache.messages(sa, "th1").value)
    }

    @Test
    fun resyncRequiredMarksEveryCollectionOfThatServerAndOrgStaleAndKeepsTheRows() = runTest {
        cache.putThreads(sa, listOf(threadRow("t1")))
        cache.putMessages(sa, "t1", listOf(messageRow("m1", threadId = "t1", createdAt = "2026-11-01T10:00:00Z")), null, false, newest = true)
        cache.putApprovals(sa, emptyList())
        cache.putAttentionItems(sa, emptyList())
        cache.putThreads(sb, listOf(threadRow("t9")))
        cache.putThreads(sa2, listOf(threadRow("t5")))

        invalidator.consume(flowOf(RealtimeEvent.ResyncRequired))

        for (read in listOf(cache.threads(sa), cache.messages(sa, "t1"), cache.approvals(sa), cache.attentionItems(sa))) {
            assertTrue(read.stale)
        }
        assertEquals(listOf("t1"), cache.threads(sa).value.map { it.id })
        assertEquals(listOf("m1"), cache.messages(sa, "t1").value.map { it.id })
        assertFalse(cache.threads(sb).stale, "another server is untouched")
        assertFalse(cache.threads(sa2).stale, "another org is untouched")

        // A refetch makes it fresh again.
        cache.putThreads(sa, listOf(threadRow("t1")))
        assertFalse(cache.threads(sa).stale)
    }

    @Test
    fun visibilityInvalidateMarksTheNamedThreads() {
        cache.putThreads(sa, listOf(threadRow("t1")))
        cache.putMessages(sa, "t1", emptyList(), null, false, newest = true)
        cache.putMessages(sa, "t2", emptyList(), null, false, newest = true)
        invalidator.apply(RealtimeEvent.VisibilityInvalidate(listOf("t1")))
        assertTrue(cache.messages(sa, "t1").stale)
        assertFalse(cache.messages(sa, "t2").stale)
        assertTrue(cache.threads(sa).stale)
    }

    @Test
    fun clearServerRemovesEverythingThatServerLeft() {
        cache.putServer(a, "Acme")
        cache.putServer(b, "Self")
        cache.putOrg(a, org, "Acme")
        cache.putProfile(a, profile())
        cache.putThreads(sa, listOf(threadRow("t1")))
        cache.putMessages(sa, "t1", listOf(messageRow("m1", threadId = "t1", createdAt = "2026-11-01T10:00:00Z")), "c", true, newest = true)
        cache.putApprovals(sa, listOf(approval("ap1")))
        cache.putAttentionItems(sa, listOf(attention("i1")))
        cache.putThreads(sb, listOf(threadRow("t9")))
        assertEquals("Ada", cache.user(sa, "u1")!!.name)
        assertEquals(listOf(CachedOrg(org, "Acme")), cache.orgs(a))

        val before = cache.revision.value
        cache.clearServer(a)
        assertTrue(cache.revision.value > before)

        assertEquals(listOf(b.origin), cache.servers())
        assertEquals(emptyList(), cache.orgs(a))
        assertNull(cache.user(sa, "u1"))
        assertEquals(emptyList(), cache.threads(sa).value)
        assertEquals(emptyList(), cache.messages(sa, "t1").value)
        assertNull(cache.messagePage(sa, "t1"))
        assertEquals(emptyList(), cache.approvals(sa).value)
        assertEquals(emptyList(), cache.attentionItems(sa).value)
        assertEquals(listOf("t9"), cache.threads(sb).value.map { it.id })
    }

    @Test
    fun aRowThisBuildCannotReadIsSkipped() {
        cache.putThreads(sa, listOf(threadRow("t1")))
        driver.execute(null, "INSERT INTO thread(server, org_id, viewer, thread_id, pinned, sort_at, json) VALUES ('${a.origin}', '$org', 'u1', 'bad', 0, 'z', '{\"nope\":1}')", 0)
        assertEquals(listOf("t1"), cache.threads(sa).value.map { it.id })
    }

    @Test
    fun anotherAccountOnTheSameServerAndOrgReadsNoneOfTheFirstOnesRows() {
        val other = SessionScope(a, org, "u2")
        cache.putThreads(sa, listOf(threadRow("t1")))
        cache.putMessages(sa, "t1", listOf(messageRow("m1", threadId = "t1", createdAt = "2026-11-01T10:00:00Z")), null, false, newest = true)
        cache.putApprovals(sa, listOf(approval("ap1")))
        cache.putAttentionItems(sa, listOf(attention("i1")))
        cache.cursors.save(sa, 41)
        assertEquals(emptyList(), cache.threads(other).value)
        assertTrue(cache.threads(other).stale)
        assertEquals(emptyList(), cache.messages(other, "t1").value)
        assertNull(cache.message(other, "m1"))
        assertEquals(emptyList(), cache.approvals(other).value)
        assertEquals(emptyList(), cache.attentionItems(other).value)
        assertEquals(0, cache.cursors.load(other))
        assertEquals(41, cache.cursors.load(sa))
    }

    @Test
    fun keepOnlyDropsEveryOtherAccountOnThatServer() {
        val other = SessionScope(a, org, "u2")
        cache.putThreads(sa, listOf(threadRow("t1")))
        cache.cursors.save(sa, 7)
        cache.putThreads(other, listOf(threadRow("t2")))
        cache.putThreads(SessionScope(b, org, "u9"), listOf(threadRow("t9")))
        cache.keepOnly(other)
        assertEquals(emptyList(), cache.threads(sa).value)
        assertEquals(0, cache.cursors.load(sa))
        assertEquals(listOf("t2"), cache.threads(other).value.map { it.id })
        assertEquals(listOf("t9"), cache.threads(SessionScope(b, org, "u9")).value.map { it.id }, "another server is untouched")
    }

    @Test
    fun clearSessionsRemovesEveryUsersRowsAndCursorsButKeepsTheServerAndOrgLists() {
        cache.putServer(a, "Acme")
        cache.putOrg(a, org, "Acme")
        cache.putProfile(a, profile())
        cache.putThreads(sa, listOf(threadRow("t1")))
        cache.putMessages(sa, "t1", listOf(messageRow("m1", threadId = "t1", createdAt = "2026-11-01T10:00:00Z")), "c", true, newest = true)
        cache.cursors.save(sa, 12)
        cache.putThreads(sb, listOf(threadRow("t9")))
        cache.clearSessions(a)
        assertEquals(emptyList(), cache.threads(sa).value)
        assertEquals(emptyList(), cache.messages(sa, "t1").value)
        assertNull(cache.messagePage(sa, "t1"))
        assertNull(cache.user(sa, "u1"))
        assertEquals(0, cache.cursors.load(sa))
        assertEquals(listOf(a.origin, b.origin).filter { it == a.origin }, cache.servers())
        assertEquals(listOf(CachedOrg(org, "Acme")), cache.orgs(a))
        assertEquals(listOf("t9"), cache.threads(sb).value.map { it.id })
    }

    private fun profile() =
        ContractJson.decodeFromString(
            GetOwnProfileData.serializer(),
            """{"id":"u1","orgId":"$org","email":"a@example.com","name":"Ada","status":"active","totpEnabled":false,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"}""",
        )

    private fun attention(id: String) =
        ContractJson.decodeFromString(
            ListAttentionItemsDataItemsItem.serializer(),
            """{"action":{"type":"open_entity","entityId":"t1","tabType":"task"},"app":"projects","entity":"task","entityId":"t1",
               "id":"$id","kind":"assigned","occurredAt":"2026-11-01T10:00:00Z","summary":"Do it","urgency":0.5}""",
        )

    private fun approval(id: String): ListApprovalsDataItem {
        // Built from the decode samples' approval shape: every required field.
        val text = """{"createdAt":"2026-11-01T10:00:00Z","currentPayload":{},"editableFields":[],"expiresAt":"2026-11-08T10:00:00Z",
            "handle":"AP-1","id":"$id","notifyUserIds":[],"originatingThreadId":"th1","payloadHash":"h",
            "requestedBy":{"id":"ag1"},"requester":{"kind":"agent","id":"ag1","name":"Bot"},
            "status":"pending","summary":{"kind":"mail","lines":["Send"],"title":"Send"},"threadId":"th1","toolName":"mail__compose"}"""
        return ContractJson.decodeFromString(ListApprovalsDataItem.serializer(), text)
    }
}
