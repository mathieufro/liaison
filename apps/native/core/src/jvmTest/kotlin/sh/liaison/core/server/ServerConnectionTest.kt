// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.server

import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.TEST_CLIENT
import sh.liaison.core.api.TEST_SERVER
import sh.liaison.core.api.error
import sh.liaison.core.api.json
import sh.liaison.core.cache.JvmCacheDriverFactory
import sh.liaison.core.cache.LiaisonCache
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.ListThreadsDataItem

/** Whose data a connection keeps, and when it goes (P1C-6). */
class ServerConnectionTest {
    private val cache = LiaisonCache(JvmCacheDriverFactory().create())
    private var userId = "u1"

    private val server = FakeServer { seen ->
        when (seen.path) {
            "/api/users/me" ->
                if (seen.header(HttpHeaders.Authorization) == "Bearer A0") {
                    json("""{"data":{"id":"$userId","orgId":"o1","email":"a@example.com","name":"Ada","status":"active","totpEnabled":false,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"}}""")
                } else {
                    error(HttpStatusCode.Unauthorized, null, "expired")
                }
            "/api/auth/refresh" -> error(HttpStatusCode.Unauthorized, null, "Invalid session")
            else -> error(HttpStatusCode.NotFound, null)
        }
    }

    private fun connection() =
        ServerConnection(TEST_SERVER, TEST_CLIENT, server.store, server.logger, server.engine, cache = cache, cacheDispatcher = Dispatchers.Unconfined)

    private fun thread(id: String) =
        ContractJson.decodeFromString(
            ListThreadsDataItem.serializer(),
            """{"createdAt":"2026-11-01T00:00:00Z","discoverable":false,"handle":"h-$id","id":"$id","isMuted":false,
               "isPinned":false,"isPinnedByUser":false,"notifyAllPosts":false,"participants":[],"tainted":false,
               "type":"thread","unreadCount":0,"updatedAt":"2026-11-01T10:00:00Z","title":"T $id"}""",
        )

    @Test
    fun aSessionTheServerEndsWipesThatUsersRowsAndCursor() = runBlocking {
        val c = connection()
        c.auth.saveSession("A0", "R0")
        c.loadProfile()
        val me = SessionScope(TEST_SERVER, "o1", "u1")
        cache.putThreads(me, listOf(thread("t1")))
        cache.cursors.save(me, 9)
        // The access token expires and the refresh is refused (revoked elsewhere).
        c.auth.saveSession("stale", "R0")
        assertFailsWith<ApiError.SignedOut> { c.api.getOwnProfile() }
        assertNull(c.sessionScope.value)
        assertEquals(emptyList(), cache.threads(me).value)
        assertEquals(0, cache.cursors.load(me))
        assertFailsWith<ApiError.SignedOut> { c.openRealtime(object : sh.liaison.core.realtime.Connectivity {
            override val online = kotlinx.coroutines.flow.MutableStateFlow(true)
        }, kotlinx.coroutines.CoroutineScope(Dispatchers.Unconfined)) }
        Unit
    }

    @Test
    fun anotherAccountOnThisServerDropsTheFirstOnesRowsEvenAcrossLaunches() = runBlocking {
        val first = connection()
        first.auth.saveSession("A0", "R0")
        first.loadProfile()
        val u1 = SessionScope(TEST_SERVER, "o1", "u1")
        cache.putThreads(u1, listOf(thread("t1")))
        cache.cursors.save(u1, 4)
        // A new launch (nothing bound in memory) signs in as someone else.
        userId = "u2"
        val second = connection()
        second.auth.saveSession("A0", "R9")
        second.loadProfile()
        val u2 = SessionScope(TEST_SERVER, "o1", "u2")
        assertEquals(u2, second.sessionScope.value)
        assertEquals(emptyList(), cache.threads(u1).value)
        assertEquals(0, cache.cursors.load(u1))
        assertEquals(emptyList(), cache.threads(u2).value)
    }
}
