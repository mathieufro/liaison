// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.auth

import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import kotlin.concurrent.atomics.AtomicInt
import kotlin.concurrent.atomics.incrementAndFetch
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.PROFILE
import sh.liaison.core.api.TEST_SERVER
import sh.liaison.core.api.error
import sh.liaison.core.api.json
import sh.liaison.core.api.tokens

class RefreshTest {
    private val me = "/api/users/me"
    private val refresh = "/api/auth/refresh"

    /** /users/me accepts only [good]; refresh answers [onRefresh]. */
    private fun server(good: String, onRefresh: suspend (presented: String?) -> Pair<HttpStatusCode, String>) =
        FakeServer { seen ->
            when (seen.path) {
                me -> if (seen.header(HttpHeaders.Authorization) == "Bearer $good") json(PROFILE) else error(HttpStatusCode.Unauthorized, null, "expired")
                refresh -> onRefresh(seen.bodyString("refreshToken")).let { (status, body) -> json(body, status) }
                else -> error(HttpStatusCode.NotFound, null)
            }
        }

    private fun presented(server: FakeServer) = server.seen(refresh).map { it.bodyString("refreshToken") }

    @Test
    fun a401RefreshesOnceAndRetriesWithTheNewToken() = runTest {
        val server = server("A1") { HttpStatusCode.OK to tokens("A1", "R1") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        assertEquals("u1", api.getOwnProfile().id)
        assertEquals(listOf("R0"), presented(server))
        assertEquals(listOf("Bearer A0", "Bearer A1"), server.seen(me).map { it.header(HttpHeaders.Authorization) })
        assertEquals("R1", api.auth.storedRefreshToken(), "the rotated token is stored")
    }

    @Test
    fun theRefreshTokenTravelsInTheBodyInNativeModeWithoutCookies() = runTest {
        val server = server("A1") { HttpStatusCode.OK to tokens("A1", "R1") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        api.getOwnProfile()
        val call = server.seen(refresh).single()
        assertEquals("1", call.header("X-Liaison-Native"))
        assertNull(call.header(HttpHeaders.Cookie))
        assertNull(call.header(HttpHeaders.Authorization))
    }

    @Test
    fun withNoAccessTokenInMemoryTheFirstCallRefreshesFirst() = runTest {
        val server = server("A1") { HttpStatusCode.OK to tokens("A1", "R1") }
        // Another launch stored the refresh token; this process has no access token yet.
        AuthStore(TEST_SERVER, server.store).saveSession("old", "R0")
        val api = server.api(this)
        api.getOwnProfile()
        assertEquals(listOf("R0"), presented(server))
        assertEquals(listOf("Bearer A1"), server.seen(me).map { it.header(HttpHeaders.Authorization) })
    }

    @Test
    fun tenConcurrent401sRunOneRefresh() = runTest {
        val refreshes = AtomicInt(0)
        val server = server("A1") {
            refreshes.incrementAndFetch()
            delay(50)
            HttpStatusCode.OK to tokens("A1", "R1")
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val profiles = List(10) { async { api.getOwnProfile() } }.awaitAll()
        assertEquals(10, profiles.size)
        assertEquals(1, refreshes.load(), "single flight")
        assertEquals(listOf("R0"), presented(server))
    }

    @Test
    fun aRefusedRefreshWithAnUnchangedStoreSignsThatServerOut() = runTest {
        val server = server("A1") { HttpStatusCode.Unauthorized to """{"error":{"message":"Invalid session"}}""" }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        assertFailsWith<ApiError.SignedOut> { api.getOwnProfile() }
        assertEquals(listOf("R0"), presented(server), "no retry when nothing changed")
        assertEquals(AuthState.SignedOut(SignOutReason.SESSION_ENDED), api.auth.state.value)
        assertNull(server.store.get(api.auth.storageKey))
    }

    @Test
    fun aRefusedRefreshRetriesOnceWithTheTokenAnotherWriterStored() = runTest {
        lateinit var other: AuthStore
        val server = server("A2") { presented ->
            if (presented == "R0") {
                // Another writer rotated R0 meanwhile and stored its successor.
                other.saveSession("A-other", "R2")
                HttpStatusCode.Unauthorized to """{"error":{"message":"Invalid session"}}"""
            } else {
                HttpStatusCode.OK to tokens("A2", "R3")
            }
        }
        other = AuthStore(TEST_SERVER, server.store)
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        assertEquals("u1", api.getOwnProfile().id)
        assertEquals(listOf("R0", "R2"), presented(server))
        assertEquals("R3", api.auth.storedRefreshToken())
        assertEquals(AuthState.SignedIn, api.auth.state.value)
    }

    @Test
    fun theReplacementIsTriedOnlyOnceThenTheServerIsSignedOut() = runTest {
        lateinit var other: AuthStore
        val server = server("never") { presented ->
            if (presented == "R0") other.saveSession("A-other", "R2")
            HttpStatusCode.Unauthorized to """{"error":{"message":"Invalid session"}}"""
        }
        other = AuthStore(TEST_SERVER, server.store)
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        assertFailsWith<ApiError.SignedOut> { api.getOwnProfile() }
        assertEquals(listOf("R0", "R2"), presented(server))
        assertEquals(AuthState.SignedOut(SignOutReason.SESSION_ENDED), api.auth.state.value)
    }

    @Test
    fun aTokenTheStoreAlreadyReplacedIsNeverPresented() = runTest {
        val server = server("A3") { HttpStatusCode.OK to tokens("A3", "R3") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        // Another writer replaced R0 before this process refreshed.
        AuthStore(TEST_SERVER, server.store).saveSession("A2", "R2")
        api.getOwnProfile()
        assertEquals(listOf("R2"), presented(server))
    }

    @Test
    fun aRefreshThatFailsOtherwiseKeepsTheSession() = runTest {
        val server = server("A1") { HttpStatusCode.ServiceUnavailable to """{"error":{"message":"down"}}""" }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val e = assertFailsWith<ApiError.Http> { api.getOwnProfile() }
        assertEquals(503, e.status)
        assertEquals(AuthState.SignedIn, api.auth.state.value)
        assertEquals("R0", api.auth.storedRefreshToken())
    }

    @Test
    fun aRotationWithoutABodyTokenMeansTheServerLacksNativeMode() = runTest {
        val server = server("A1") { HttpStatusCode.OK to """{"data":{"accessToken":"A1"}}""" }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        assertFailsWith<ApiError.ServerUpdateRequired> { api.getOwnProfile() }
    }

    /**
     * A call still in flight when the server ended the session finds no refresh token and
     * clears again; that must not replace SESSION_ENDED with NOT_SIGNED_IN, or a watcher that
     * reads the state a moment late never learns the server ended it (and never cleans up).
     */
    @Test
    fun aCallAfterTheServerEndedTheSessionKeepsTheReason() = runTest {
        val server = server("A1") { HttpStatusCode.Unauthorized to """{"error":{"message":"Invalid session"}}""" }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        assertFailsWith<ApiError.SignedOut> { api.getOwnProfile() }
        assertEquals(AuthState.SignedOut(SignOutReason.SESSION_ENDED), api.auth.state.value)
        assertFailsWith<ApiError.SignedOut> { api.getOwnProfile() }
        assertEquals(AuthState.SignedOut(SignOutReason.SESSION_ENDED), api.auth.state.value, "a later call keeps the reason")
        api.auth.signOutLocally(SignOutReason.NOT_SIGNED_IN)
        assertEquals(AuthState.SignedOut(SignOutReason.SESSION_ENDED), api.auth.state.value, "a clear with no session keeps it too")
    }

    @Test
    fun withoutAStoredSessionABearerCallIsSignedOutWithoutARequest() = runTest {
        val server = server("A1") { HttpStatusCode.OK to tokens("A1", "R1") }
        val api = server.api(this)
        assertEquals(AuthState.SignedOut(SignOutReason.NOT_SIGNED_IN), api.auth.state.value)
        assertFailsWith<ApiError.SignedOut> { api.getOwnProfile() }
        assertEquals(0, server.seen.size)
    }

    @Test
    fun aSecond401AfterTheRefreshIsNotRetriedAgain() = runTest {
        val server = server("nobody") { HttpStatusCode.OK to tokens("A1", "R1") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val e = assertFailsWith<ApiError.Http> { api.getOwnProfile() }
        assertEquals(401, e.status)
        assertEquals(2, server.seen(me).size)
        assertEquals(1, server.seen(refresh).size)
    }

    @Test
    fun serversKeepSeparateSessions() = runTest {
        val server = server("A1") { HttpStatusCode.OK to tokens("A1", "R1") }
        val other = sh.liaison.core.server.ServerOrigin.parse("https://other.example.com")!!
        AuthStore(TEST_SERVER, server.store).saveSession("A", "R-here")
        AuthStore(other, server.store).saveSession("B", "R-there")
        assertEquals(setOf(AuthStore.storageKeyFor(TEST_SERVER), AuthStore.storageKeyFor(other)), server.store.keys())
        AuthStore(TEST_SERVER, server.store).signOutLocally(SignOutReason.USER)
        assertEquals("R-there", AuthStore(other, server.store).storedRefreshToken())
    }
}
