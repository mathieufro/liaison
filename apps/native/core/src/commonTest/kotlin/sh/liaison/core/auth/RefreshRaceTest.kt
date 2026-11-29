// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.auth

import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.PROFILE
import sh.liaison.core.api.error
import sh.liaison.core.api.json
import sh.liaison.core.api.tokens

/**
 * A11 (P1C-1), P1C-2, P1C-3: a refresh race is never a sign-out, a started rotation always
 * lands in the store, and logout presents the live token.
 */
class RefreshRaceTest {
    private val me = "/api/users/me"
    private val refresh = "/api/auth/refresh"
    private val race = """{"error":{"code":"REFRESH_RACE","message":"retry"}}"""

    private fun server(good: String, onRefresh: suspend (presented: String?, n: Int) -> Pair<HttpStatusCode, String>): FakeServer {
        var n = 0
        return FakeServer { seen ->
            when (seen.path) {
                me -> if (seen.header(HttpHeaders.Authorization) == "Bearer $good") json(PROFILE) else error(HttpStatusCode.Unauthorized, null, "expired")
                refresh -> onRefresh(seen.bodyString("refreshToken"), ++n).let { (status, body) -> json(body, status) }
                "/api/auth/logout" -> json("""{"data":{"message":"ok"}}""")
                else -> error(HttpStatusCode.NotFound, null)
            }
        }
    }

    private fun presented(server: FakeServer) = server.seen(refresh).map { it.bodyString("refreshToken") }

    /** Waits in real time (the engine answers on its own threads) until [done]. */
    private suspend fun TestScope.eventually(what: String, done: suspend () -> Boolean) {
        repeat(400) {
            runCurrent()
            if (done()) return
            withContext(Dispatchers.Default) { delay(5) }
        }
        error("timed out waiting for $what")
    }

    @Test
    fun aLostRefreshAnswerThenARaceThenTheReissueStaysSignedIn() = runTest {
        val server = server("A1") { presented, n ->
            check(presented == "R0")
            when (n) {
                1 -> throw IllegalStateException("connection reset: the server rotated, the answer was lost")
                2, 3 -> HttpStatusCode.Conflict to race
                else -> HttpStatusCode.OK to tokens("A1", "R1")
            }
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        assertFailsWith<ApiError.Offline> { api.getOwnProfile() }
        assertEquals(AuthState.SignedIn, api.auth.state.value)
        val started = currentTime
        assertEquals("u1", api.getOwnProfile().id)
        assertEquals(listOf("R0", "R0", "R0", "R0"), presented(server), "the same stored token each time")
        assertEquals(3_000, currentTime - started, "waited 1 s then 2 s")
        assertEquals(AuthState.SignedIn, api.auth.state.value)
        assertEquals("R1", api.auth.storedRefreshToken())
    }

    @Test
    fun aRaceThatNeverSettlesFailsTheCallButKeepsTheSession() = runTest {
        val server = server("A1") { _, _ -> HttpStatusCode.Conflict to race }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val started = currentTime
        val e = assertFailsWith<ApiError.Http> { api.getOwnProfile() }
        assertEquals(409, e.status)
        assertEquals("REFRESH_RACE", e.code)
        assertEquals(35_000, currentTime - started, "at most 35 s in all")
        assertEquals(AuthStore.RACE_BACKOFF_MS.size + 1, presented(server).size)
        assertEquals(AuthState.SignedIn, api.auth.state.value)
        assertEquals("R0", api.auth.storedRefreshToken())
    }

    @Test
    fun a401ThatNamesTheRaceIsARaceNotASignOut() = runTest {
        val server = server("A1") { _, n ->
            if (n == 1) HttpStatusCode.Unauthorized to race else HttpStatusCode.OK to tokens("A1", "R1")
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        assertEquals("u1", api.getOwnProfile().id)
        assertEquals("R1", api.auth.storedRefreshToken())
    }

    @Test
    fun a401OutsideARaceStillSignsTheServerOut() = runTest {
        val server = server("A1") { _, n ->
            if (n == 1) HttpStatusCode.Conflict to race else HttpStatusCode.Unauthorized to """{"error":{"message":"Invalid session"}}"""
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        assertFailsWith<ApiError.SignedOut> { api.getOwnProfile() }
        assertEquals(AuthState.SignedOut(SignOutReason.SESSION_ENDED), api.auth.state.value)
    }

    @Test
    fun aCancelledCallerStillStoresTheRotatedToken() = runTest {
        val release = CompletableDeferred<Unit>()
        val server = server("A1") { _, _ ->
            release.await()
            HttpStatusCode.OK to tokens("A1", "R1")
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val caller = launch { runCatching { api.getOwnProfile() } }
        eventually("the refresh to reach the server") { server.seen(refresh).isNotEmpty() }
        // The screen went away after the server rotated R0.
        caller.cancel()
        release.complete(Unit)
        eventually("the rotated token to be stored") { api.auth.storedRefreshToken() == "R1" }
        assertEquals(AuthState.SignedIn, api.auth.state.value)
    }

    @Test
    fun logoutWaitsForARefreshInFlightAndPresentsItsSuccessor() = runTest {
        val release = CompletableDeferred<Unit>()
        val server = server("A1") { _, _ ->
            release.await()
            HttpStatusCode.OK to tokens("A1", "R1")
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val call = launch { runCatching { api.getOwnProfile() } }
        eventually("the refresh to start") { server.seen(refresh).isNotEmpty() }
        val logout = launch { SignIn(api, api.auth).logout() }
        runCurrent()
        assertTrue(server.seen("/api/auth/logout").isEmpty(), "logout waits for the refresh")
        release.complete(Unit)
        eventually("logout") { server.seen("/api/auth/logout").isNotEmpty() && logout.isCompleted }
        call.join()
        assertEquals("R1", server.seen("/api/auth/logout").single().bodyString("refreshToken"))
        assertEquals(AuthState.SignedOut(SignOutReason.USER), api.auth.state.value)
        assertEquals(null, api.auth.storedRefreshToken())
    }
}
