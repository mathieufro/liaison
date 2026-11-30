// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.push

import io.ktor.http.HttpStatusCode
import java.util.concurrent.CopyOnWriteArrayList
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.contract.PostNotificationReceiptRequestOutcome
import sh.liaison.mobile.SERVER
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.app.AppPhase
import sh.liaison.mobile.app.AppPush
import sh.liaison.mobile.eventually
import sh.liaison.mobile.json
import sh.liaison.mobile.signin.SignInStep

/** Token registration and unregistration through the real core registrar, against a MockEngine server. */
class PushRegistrationTest {
    private val worlds = mutableListOf<TestWorld>()

    private class FakeTokens(@Volatile var current: String? = "fcm-1") : PushTokenSource {
        override suspend fun token(): String? = current
    }

    /** What the fake server got: "METHOD path body". */
    private val calls = CopyOnWriteArrayList<String>()

    private fun world(tokens: PushTokenSource? = FakeTokens(), allowed: () -> Boolean = { true }): TestWorld =
        TestWorld(push = AppPush(tokens = tokens, notificationsAllowed = allowed)).also { w ->
            worlds += w
            var rows = 0
            w.server.routes["/api/push/tokens"] = { request ->
                calls += "${request.method.value} /api/push/tokens ${w.server.bodyOf(request)}"
                if (request.method.value == "POST") {
                    rows++
                    json("""{"data":{"id":"row$rows","receiptCredential":"lnr_$rows"}}""", HttpStatusCode.Created)
                } else {
                    json("", HttpStatusCode.NoContent)
                }
            }
            w.server.routes["/api/push/unregister"] = { request ->
                calls += "POST /api/push/unregister ${request.headers["Authorization"]}"
                json("", HttpStatusCode.NoContent)
            }
            w.server.routes["/api/auth/logout"] = { request ->
                calls += "POST /api/auth/logout ${w.server.bodyOf(request)}"
                json("""{"data":{"ok":true}}""")
            }
        }

    @After
    fun tearDown() = worlds.forEach { it.close() }

    private fun TestWorld.signIn() {
        val flow = app.signIn.value!!
        onModel { flow.useSelfHosted() }
        onModel { flow.submitAddress("liaison.example.com") }
        eventually(message = "server email step") { flow.state.value.step is SignInStep.ServerEmail }
        onModel { flow.usePassword("ada@example.com") }
        onModel { flow.submitPassword("ada@example.com", "correct horse") }
        eventually(message = "signed in") { app.state.value.phase == AppPhase.Signed(SERVER) }
    }

    private fun registrations() = calls.filter { it.startsWith("POST /api/push/tokens") }

    @Test
    fun aSignInRegistersTheTokenAsTheNativeAndroidApp() {
        val w = world()
        w.signIn()
        eventually(message = "registered") { registrations().isNotEmpty() }
        val body = registrations().first()
        assertTrue(body, body.contains("\"platform\":\"android\""))
        assertTrue(body, body.contains("\"app\":\"native\""))
        assertTrue(body, body.contains("\"token\":\"fcm-1\""))
        assertTrue(body, body.contains("\"multiServer\":false"))
        assertFalse("no APNs environment on Android", body.contains("environment"))
    }

    @Test
    fun aNewTokenIsRegisteredAndTheOldOneDeleted() {
        val w = world()
        w.signIn()
        eventually(message = "registered") { registrations().isNotEmpty() }
        val before = registrations().size
        w.onModel { w.app.onPushToken("fcm-2") }
        eventually(message = "re-registered") { registrations().size > before && registrations().last().contains("fcm-2") }
        eventually(message = "old row deleted") { calls.any { it.startsWith("DELETE /api/push/tokens") && it.contains("fcm-1") } }
    }

    @Test
    fun signingOutDropsThePushRowWithTheSessionThenUnregistersWithTheReceiptCredential() {
        val w = world()
        w.signIn()
        eventually(message = "registered") { registrations().isNotEmpty() }
        eventually(message = "stored") { kotlinx.coroutines.runBlocking { w.app.push.registrar(SERVER).registration() } != null }
        w.onModel { w.app.signOut() }
        eventually(message = "unregistered") { calls.any { it.startsWith("POST /api/push/unregister") } }
        val logout = calls.first { it.startsWith("POST /api/auth/logout") }
        assertTrue(logout, logout.contains("\"deviceId\":\"row"))
        val unregister = calls.first { it.startsWith("POST /api/push/unregister") }
        assertTrue(unregister, unregister.contains("Bearer lnr_"))
        assertEquals(AppPhase.Onboarding, w.app.state.value.phase)
    }

    private fun TestWorld.registered() {
        signIn()
        eventually(message = "stored") { kotlinx.coroutines.runBlocking { app.push.registrar(SERVER).registration() } != null }
    }

    private fun receipts() = calls.filter { it.startsWith("POST /api/notifications/receipts") }

    private fun TestWorld.answerReceipts(status: () -> HttpStatusCode) {
        server.routes["/api/notifications/receipts"] = { request ->
            calls += "POST /api/notifications/receipts ${request.headers["Authorization"]} ${server.bodyOf(request)}"
            val s = status()
            if (s == HttpStatusCode.OK) json("""{"data":{"notificationId":"n1","outcome":"shown"}}""") else json("""{"error":{"message":"x"}}""", s)
        }
    }

    @Test
    fun eachOutcomeReportsTheReceiptTheWebAppSends() {
        assertEquals(PostNotificationReceiptRequestOutcome.SHOWN to null, receiptFor(PushOutcome.SHOWN))
        assertEquals(PostNotificationReceiptRequestOutcome.SUPPRESSED to "on_screen", receiptFor(PushOutcome.SUPPRESSED_ON_SCREEN))
        assertEquals(PostNotificationReceiptRequestOutcome.SUPPRESSED to "notifications_off", receiptFor(PushOutcome.NOTIFICATIONS_OFF))
        assertNull(receiptFor(PushOutcome.NOT_SIGNED_IN))
        assertNull(receiptFor(PushOutcome.IGNORED))
    }

    @Test
    fun aReceiptIsPostedWithTheReceiptCredentialAndAFailedOneOnTheNextForeground() {
        val w = world()
        w.registered()
        var status = HttpStatusCode.ServiceUnavailable
        w.answerReceipts { status }
        val receipts = w.app.receipts
        kotlinx.coroutines.runBlocking { receipts.post(SERVER.origin, "n1", PostNotificationReceiptRequestOutcome.SHOWN, null, "background") }
        assertEquals("a server error keeps it", 1, kotlinx.coroutines.runBlocking { receipts.queued() }.size)
        status = HttpStatusCode.OK
        w.onModel { w.app.onForeground() }
        eventually(message = "sent again") { kotlinx.coroutines.runBlocking { receipts.queued() }.isEmpty() }
        val sent = receipts().last()
        assertTrue(sent, sent.contains("Bearer lnr_"))
        assertTrue(sent, sent.contains("\"notificationId\":\"n1\"") && sent.contains("\"outcome\":\"shown\"") && sent.contains("\"surface\":\"android\""))
        assertTrue(sent, sent.contains("\"appState\":\"background\""))
    }

    @Test
    fun aRefusedReceiptIsDroppedAndAQueuedOneExpiresAfterADay() {
        val w = world()
        w.registered()
        var status = HttpStatusCode.NotFound
        w.answerReceipts { status }
        var now = 1_000_000L
        val receipts = PushReceipts(w.store, { w.app.push.registrar(it) }, nowMs = { now })
        kotlinx.coroutines.runBlocking { receipts.post(SERVER.origin, "n1", PostNotificationReceiptRequestOutcome.SHOWN) }
        assertTrue("no delivery to this device: nothing to retry", kotlinx.coroutines.runBlocking { receipts.queued() }.isEmpty())
        status = HttpStatusCode.ServiceUnavailable
        kotlinx.coroutines.runBlocking { receipts.post(SERVER.origin, "n2", PostNotificationReceiptRequestOutcome.SHOWN) }
        assertEquals(1, kotlinx.coroutines.runBlocking { receipts.queued() }.size)
        now += PushReceipts.MAX_AGE_MS
        val before = receipts().size
        kotlinx.coroutines.runBlocking { receipts.flush() }
        assertEquals("an expired receipt is not sent", before, receipts().size)
        assertTrue(kotlinx.coroutines.runBlocking { receipts.queued() }.isEmpty())
    }

    @Test
    fun theForegroundWithdrawsTheNotificationsTheServerSaysAreRead() {
        val w = world()
        w.registered()
        w.shade[SERVER] = java.util.concurrent.CopyOnWriteArrayList(listOf("message/m1", "message/m2"))
        w.server.routes["/api/notifications/badge"] = { request ->
            calls += "POST /api/notifications/badge ${w.server.bodyOf(request)}"
            json("""{"data":{"count":1,"settled":["message/m1"]}}""")
        }
        w.onModel { w.app.onForeground() }
        eventually(message = "settled") { w.shade[SERVER] == listOf("message/m2") }
        val sync = calls.first { it.startsWith("POST /api/notifications/badge") }
        assertTrue(sync, sync.contains("\"settle\":[\"message/m1\",\"message/m2\"]"))
    }

    @Test
    fun withNotificationsOffOrPushNotBuiltInNothingIsRegistered() {
        val off = world(allowed = { false })
        off.signIn()
        val noFirebase = world(tokens = null)
        noFirebase.signIn()
        Thread.sleep(300)
        assertTrue(registrations().isEmpty())
        assertFalse(noFirebase.app.push.available)
    }

    @Test
    fun theThreadOnScreenIsOnlyOnScreenWhileTheAppIsInFront() {
        val w = world()
        w.signIn()
        w.onModel { w.app.screenShows("t1") }
        assertFalse("in the background nothing is on screen", w.app.isOnScreen(SERVER.origin, listOf("t1")))
        w.onModel { w.app.onForeground() }
        assertTrue(w.app.isOnScreen(SERVER.origin, listOf("t1")))
        assertFalse("another thread", w.app.isOnScreen(SERVER.origin, listOf("t2")))
        assertFalse("the same id on another server", w.app.isOnScreen("https://other.example.com", listOf("t1")))
        w.onModel { w.app.screenShows(null) }
        assertFalse(w.app.isOnScreen(SERVER.origin, listOf("t1")))
    }

    @Test
    fun thePromptComesAtTheCalmMomentAfterTheSignInNotBefore() {
        val w = TestWorld(push = AppPush(tokens = FakeTokens(), notificationsAllowed = { false }, sdk = 33)).also { worlds += it }
        w.onModel { w.app.onForeground() }
        assertEquals(PushPermissionGate.State.AWAITING_SIGN_IN, w.app.pushPermission.state.value)
        w.signIn()
        eventually(timeoutMs = 8_000, message = "prompt due") { w.app.pushPermission.state.value == PushPermissionGate.State.DUE }
        w.onModel { w.app.pushPermissionAnswered(false) }
        assertEquals(PushPermissionGate.State.NOT_NEEDED, w.app.pushPermission.state.value)
    }
}
