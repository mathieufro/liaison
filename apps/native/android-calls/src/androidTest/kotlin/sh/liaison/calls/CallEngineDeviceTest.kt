// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import android.app.NotificationManager
import android.os.ParcelFileDescriptor
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.BeforeClass
import org.junit.Test
import org.junit.runner.RunWith
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

/**
 * The engine on a device or emulator (S18), with an in-process API: a ring
 * from the FCM handoff shows as a call notification (full screen, or heads-up
 * when the full-screen intent is denied), the ring poll and the deadline stop
 * it, decline and answer reach the API, a failed join leaves with finalSeq -1.
 * One engine per process, so the tests share it and run one after another.
 */
@RunWith(AndroidJUnit4::class)
class CallEngineDeviceTest {
    companion object {
        val host = FakeHost()
        private val inst = InstrumentationRegistry.getInstrumentation()
        private val ctx = inst.targetContext

        fun shell(cmd: String): String {
            val pfd: ParcelFileDescriptor = inst.uiAutomation.executeShellCommand(cmd)
            return ParcelFileDescriptor.AutoCloseInputStream(pfd).bufferedReader().readText()
        }

        @BeforeClass @JvmStatic fun install() {
            shell("pm grant ${ctx.packageName} android.permission.POST_NOTIFICATIONS")
            shell("pm grant ${ctx.packageName} android.permission.RECORD_AUDIO")
            inst.runOnMainSync { CallEngine.install(ctx, host) }
        }
    }

    private fun iso(msFromNow: Long): String = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
        .apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(System.currentTimeMillis() + msFromNow))

    private fun push(callId: String, expiresInMs: Long = 40_000, server: String = "https://liaison.test"): Boolean {
        var handled = false
        inst.runOnMainSync {
            handled = CallEngine.handlePush(
                mapOf(
                    "type" to "call_ring", "callId" to callId, "threadId" to UUID.randomUUID().toString(),
                    "callerName" to "Ada Lovelace", "expiresAt" to iso(expiresInMs), "server" to server,
                ),
            )
        }
        return handled
    }

    private fun waitFor(timeoutMs: Long, what: String, cond: () -> Boolean) {
        val until = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < until) {
            if (cond()) return
            Thread.sleep(100)
        }
        throw AssertionError("timed out: $what (state ${CallEngine.state.value})")
    }

    private fun ringNotification() = ctx.getSystemService(NotificationManager::class.java)
        .activeNotifications.firstOrNull { it.id == RingNotifier.ID_RING }

    private fun settle() {
        // Leave the engine idle-ish for the next test.
        inst.runOnMainSync { CallEngine.leave() }
        Thread.sleep(300)
    }

    @Test fun aRingNamingAnotherServerIsRefused() {
        assertTrue(push(UUID.randomUUID().toString(), server = "https://elsewhere.test"))
        Thread.sleep(300)
        assertTrue(CallEngine.state.value.phase != "ringing")
        assertTrue(!CallEngine.handlePush(mapOf("type" to "message")))
    }

    @Test fun ringsAsACallNotificationThenStopsWhenAnsweredElsewhere() {
        host.api.ring = ApiResult.Ok(RingPoll("ringing", "ringing"))
        val id = UUID.randomUUID().toString()
        assertTrue(push(id))
        waitFor(3_000, "ringing") { CallEngine.state.value.phase == "ringing" && CallEngine.state.value.callId == id }
        waitFor(3_000, "notification") { ringNotification() != null }
        val n = ringNotification()!!.notification
        assertEquals(android.app.Notification.CATEGORY_CALL, n.category)
        assertEquals(RingPresentation.FULL_SCREEN, CallEngine.notifier().presentation())
        assertNotNull("full-screen intent", n.fullScreenIntent)
        assertEquals("Ada Lovelace", CallEngine.state.value.callerName)
        // Another device answers: the poll says so within its 2 s period.
        host.api.ring = ApiResult.Ok(RingPoll("answered", "active"))
        waitFor(5_000, "answered elsewhere") { CallEngine.state.value.endReason == EndReason.ANSWERED_ELSEWHERE }
        waitFor(2_000, "notification gone") { ringNotification() == null }
        assertTrue(host.api.calls.any { it == "ring $id" })
    }

    @Test fun aRingTheServerForgotStops() {
        host.api.ring = ApiResult.Failure(404, "ring_not_found", "You were not rung")
        val id = UUID.randomUUID().toString()
        push(id)
        waitFor(5_000, "remote ended") { CallEngine.state.value.callId == id && CallEngine.state.value.endReason == EndReason.REMOTE_ENDED }
    }

    @Test fun declineReachesTheServer() {
        host.api.ring = ApiResult.Ok(RingPoll("ringing", "ringing"))
        val id = UUID.randomUUID().toString()
        push(id)
        waitFor(3_000, "ringing") { CallEngine.state.value.phase == "ringing" }
        inst.runOnMainSync { CallEngine.decline(id) }
        waitFor(3_000, "decline sent") { host.api.calls.contains("decline $id") }
        assertEquals(EndReason.DECLINED, CallEngine.state.value.endReason)
    }

    @Test fun anUnansweredRingRunsOut() {
        host.api.ring = ApiResult.Ok(RingPoll("ringing", "ringing"))
        val id = UUID.randomUUID().toString()
        push(id, expiresInMs = 2_000)
        waitFor(8_000, "expired") { CallEngine.state.value.callId == id && CallEngine.state.value.endReason == EndReason.EXPIRED }
    }

    @Test fun answerJoinsAndAFailedJoinEndsTheCall() {
        host.api.ring = ApiResult.Ok(RingPoll("ringing", "ringing"))
        host.api.grant = ApiResult.Failure(0, null, "offline")
        val id = UUID.randomUUID().toString()
        push(id)
        waitFor(3_000, "ringing") { CallEngine.state.value.phase == "ringing" }
        inst.runOnMainSync { CallEngine.answer(id) }
        waitFor(5_000, "join sent") { host.api.calls.contains("join $id android-devicetest") }
        waitFor(5_000, "failed") { CallEngine.state.value.endReason == EndReason.FAILED }
        assertEquals("No connection", CallEngine.state.value.error)
        settle()
    }

    @Test fun aGrantedJoinThatCannotReachTheMediaServerLeavesWithFinalSeq() {
        host.api.grant = ApiResult.Ok(
            JoinGrant(UUID.randomUUID().toString(), "t1", "active", true, "bad-token", "ws://127.0.0.1:9", "u1:android", System.currentTimeMillis()),
        )
        inst.runOnMainSync { CallEngine.start("t1", listOf("u2")) }
        waitFor(3_000, "start sent") { host.api.calls.any { it.startsWith("start t1 android-devicetest [u2]") } }
        waitFor(30_000, "failed") { CallEngine.state.value.endReason == EndReason.FAILED }
        waitFor(10_000, "leave -1") { host.api.calls.any { it.startsWith("leave ") && it.endsWith(" android-devicetest -1") } }
    }

    @Test fun headsUpWhenTheFullScreenIntentIsDenied() {
        shell("appops set ${ctx.packageName} USE_FULL_SCREEN_INTENT deny")
        try {
            val denied = !ctx.getSystemService(NotificationManager::class.java).canUseFullScreenIntent()
            org.junit.Assume.assumeTrue("this image ignores the appop", denied)
            host.api.ring = ApiResult.Ok(RingPoll("ringing", "ringing"))
            val id = UUID.randomUUID().toString()
            push(id)
            waitFor(3_000, "notification") { ringNotification() != null }
            assertEquals(RingPresentation.HEADS_UP, CallEngine.notifier().presentation())
            val n = ringNotification()!!.notification
            assertNull(n.fullScreenIntent)
            assertEquals(listOf("Decline", "Answer"), n.actions.map { it.title.toString() })
            inst.runOnMainSync { CallEngine.decline(id) }
        } finally {
            shell("appops set ${ctx.packageName} USE_FULL_SCREEN_INTENT allow")
        }
    }
}
