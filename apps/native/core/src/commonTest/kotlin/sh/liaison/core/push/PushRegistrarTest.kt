// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.push

import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.api.TEST_SERVER
import sh.liaison.core.api.error
import sh.liaison.core.api.json
import sh.liaison.core.api.noContent
import sh.liaison.core.auth.SignOutReason
import sh.liaison.core.contract.PostNotificationReceiptRequestOutcome
import sh.liaison.core.platform.ClientPlatform

class PushRegistrarTest {
    private var registrations = 0
    private var unregisterAnswer: HttpStatusCode = HttpStatusCode.NoContent
    private var receiptAnswer: HttpStatusCode = HttpStatusCode.OK
    /** The server answers `receiptCredential: null` (its voip-token answer). */
    private var answerNoCredential = false
    private lateinit var api: LiaisonApi

    private val server = FakeServer { seen ->
        when (seen.path) {
            "/api/push/tokens" ->
                if (seen.data.method.value == "DELETE") {
                    noContent()
                } else {
                    registrations++
                    val credential = if (answerNoCredential) "null" else "\"lnr_$registrations\""
                    json("""{"data":{"id":"row$registrations","receiptCredential":$credential}}""", HttpStatusCode.Created)
                }
            "/api/notifications/receipts" ->
                if (receiptAnswer == HttpStatusCode.OK) json("""{"data":{"notificationId":"n1","outcome":"shown"}}""") else error(receiptAnswer, "NOT_FOUND")
            "/api/push/unregister" ->
                if (unregisterAnswer == HttpStatusCode.NoContent) noContent() else error(unregisterAnswer, "nope")
            else -> error(HttpStatusCode.NotFound, "not_found")
        }
    }

    private suspend fun TestScope.signedIn(platform: ClientPlatform = ClientPlatform.IOS, environment: PushEnvironment? = PushEnvironment.SANDBOX): PushRegistrar {
        api = server.api(this)
        api.auth.saveSession("A1", "R1")
        return PushRegistrar(api, server.store, platform, environment, server.logger, StandardTestDispatcher(testScheduler))
    }

    @Test
    fun registersTheTokenAsTheNativeAppAndKeepsTheReceiptCredential() = runTest {
        val registrar = signedIn()
        val registration = registrar.register("apns-token-1", multiServer = true)
        assertEquals(PushRegistration("row1", "lnr_1", "apns-token-1"), registration)
        val sent = server.seen("/api/push/tokens").single()
        assertEquals("POST", sent.data.method.value)
        assertEquals("Bearer A1", sent.header("Authorization"))
        assertEquals("ios", sent.bodyString("platform"))
        assertEquals("apns-token-1", sent.bodyString("token"))
        assertEquals("sandbox", sent.bodyString("environment"))
        assertEquals("native", sent.bodyString("app"))
        assertEquals("true", sent.bodyString("multiServer"))
        assertEquals("lnr_1", registrar.receiptCredential())
        assertTrue(server.store.get(PushRegistrar.storageKeyFor(TEST_SERVER))!!.contains("lnr_1"))
    }

    @Test
    fun aNullCredentialKeepsTheOneAlreadyHeld() = runTest {
        val registrar = signedIn()
        registrar.register("apns-token-1", multiServer = false)
        answerNoCredential = true
        val again = registrar.register("apns-token-1", multiServer = false)
        assertEquals(PushRegistration("row2", "lnr_1", "apns-token-1"), again)
        assertEquals("lnr_1", registrar.receiptCredential())
    }

    @Test
    fun aNullCredentialWithNoneHeldFailsAndStoresNothing() = runTest {
        val registrar = signedIn()
        answerNoCredential = true
        assertFailsWith<ApiError.Decode> { registrar.register("apns-token-1", multiServer = false) }
        assertNull(registrar.registration())
    }

    @Test
    fun androidSendsNoEnvironment() = runTest {
        val registrar = signedIn(ClientPlatform.ANDROID, environment = null)
        registrar.register("fcm-1", multiServer = false)
        val sent = server.seen("/api/push/tokens").single()
        assertEquals("android", sent.bodyString("platform"))
        assertNull(sent.json["environment"])
        assertEquals("false", sent.bodyString("multiServer"))
    }

    @Test
    fun aRefreshedTokenRegistersAndDeletesTheReplacedOne() = runTest {
        val registrar = signedIn()
        registrar.register("old", multiServer = false)
        val again = registrar.onTokenRefresh("new", multiServer = false)!!
        assertEquals("lnr_2", again.receiptCredential)
        val calls = server.seen("/api/push/tokens")
        assertEquals(listOf("POST", "POST", "DELETE"), calls.map { it.data.method.value })
        assertEquals("old", calls.last().bodyString("token"))
        assertEquals("ios", calls.last().bodyString("platform"))
        // The same token again: rotates the credential, deletes nothing.
        registrar.register("new", multiServer = false)
        assertEquals(3, server.seen("/api/push/tokens").count { it.data.method.value == "POST" })
        assertEquals(1, server.seen("/api/push/tokens").count { it.data.method.value == "DELETE" })
    }

    @Test
    fun signedOutRegistersNothing() = runTest {
        api = server.api(this)
        val registrar = PushRegistrar(api, server.store, ClientPlatform.IOS, PushEnvironment.PRODUCTION, server.logger, StandardTestDispatcher(testScheduler))
        assertFailsWith<ApiError.SignedOut> { registrar.register("t", multiServer = false) }
        assertNull(registrar.onTokenRefresh("t", multiServer = false))
        assertTrue(server.seen.isEmpty())
    }

    @Test
    fun unregistersWithTheReceiptCredentialAfterALocalSignOut() = runTest {
        val registrar = signedIn()
        registrar.register("t", multiServer = false)
        api.auth.signOutLocally(SignOutReason.USER)
        assertEquals(UnregisterOutcome.UNREGISTERED, registrar.unregisterAfterSignOut())
        val sent = server.seen("/api/push/unregister").single()
        assertEquals("Bearer lnr_1", sent.header("Authorization"))
        assertNull(registrar.registration())
        assertEquals(UnregisterOutcome.NOTHING_REGISTERED, registrar.unregisterAfterSignOut())
        assertEquals(1, server.seen("/api/push/unregister").size)
    }

    @Test
    fun anOfflineUnregisterStaysPendingAndIsRetried() = runTest {
        val registrar = signedIn()
        registrar.register("t", multiServer = false)
        unregisterAnswer = HttpStatusCode.ServiceUnavailable
        api.auth.signOutLocally(SignOutReason.USER)
        assertEquals(UnregisterOutcome.PENDING, registrar.unregisterAfterSignOut())
        assertTrue(registrar.registration()!!.pendingUnregister)
        unregisterAnswer = HttpStatusCode.NoContent
        assertEquals(UnregisterOutcome.UNREGISTERED, registrar.retryPendingUnregister())
        assertNull(registrar.registration())
        assertEquals(UnregisterOutcome.NOTHING_REGISTERED, registrar.retryPendingUnregister())
    }

    @Test
    fun aRefusedCredentialIsNotRetriedButItsTokenIsCleanedUpAtTheNextSignIn() = runTest {
        val registrar = signedIn()
        registrar.register("t", multiServer = false)
        unregisterAnswer = HttpStatusCode.Unauthorized
        api.auth.signOutLocally(SignOutReason.USER)
        assertEquals(UnregisterOutcome.UNREGISTERED, registrar.unregisterAfterSignOut())
        // The server may still hold a row for "t" under a credential this device never got.
        val kept = registrar.registration()!!
        assertTrue(kept.orphaned)
        assertEquals("t", kept.token)
        assertNull(registrar.receiptCredential(), "a refused credential is never handed to the extension")
        assertEquals(UnregisterOutcome.NOTHING_REGISTERED, registrar.retryPendingUnregister())
        assertEquals(UnregisterOutcome.NOTHING_REGISTERED, registrar.unregisterAfterSignOut())
        assertEquals(1, server.seen("/api/push/unregister").size)
        // The next sign-in on a new token deletes the old row by its token.
        api.auth.saveSession("A2", "R2")
        val fresh = registrar.register("t2", multiServer = false)
        assertEquals(false, fresh.orphaned)
        val delete = server.seen("/api/push/tokens").single { it.data.method.value == "DELETE" }
        assertEquals("t", delete.bodyString("token"))
    }

    @Test
    fun aReceiptGoesWithTheStoredCredentialAndThePlatformSurface() = runTest {
        val registrar = signedIn(ClientPlatform.ANDROID, null)
        registrar.register("fcm-1", multiServer = false)
        api.auth.signOutLocally(SignOutReason.USER)
        assertEquals(PostNotificationReceiptRequestOutcome.SHOWN, registrar.postReceipt("n1", PostNotificationReceiptRequestOutcome.SHOWN, appState = "background"))
        val sent = server.seen("/api/notifications/receipts").single()
        assertEquals("Bearer lnr_1", sent.header("Authorization"), "the receipt credential, with no session")
        assertEquals("android", sent.bodyString("surface"))
        assertEquals("shown", sent.bodyString("outcome"))
        assertEquals("background", sent.bodyString("appState"))
    }

    @Test
    fun aReceiptWithoutACredentialOrDeliveryIsNull() = runTest {
        val registrar = signedIn()
        assertNull(registrar.postReceipt("n1", PostNotificationReceiptRequestOutcome.RECEIVED), "nothing registered")
        assertTrue(server.seen("/api/notifications/receipts").isEmpty())
        registrar.register("t", multiServer = false)
        receiptAnswer = HttpStatusCode.NotFound
        assertNull(registrar.postReceipt("n1", PostNotificationReceiptRequestOutcome.RECEIVED), "no delivery to this device")
        receiptAnswer = HttpStatusCode.Forbidden
        assertFailsWith<ApiError.Http> { registrar.postReceipt("n1", PostNotificationReceiptRequestOutcome.RECEIVED) }
    }

    @Test
    fun forgetDropsTheRegistrationWithoutCallingTheServer() = runTest {
        val registrar = signedIn()
        registrar.register("t", multiServer = false)
        val calls = server.seen.size
        registrar.forget()
        assertNull(registrar.registration())
        assertEquals(calls, server.seen.size)
        assertEquals(UnregisterOutcome.NOTHING_REGISTERED, registrar.unregisterAfterSignOut())
    }
}
