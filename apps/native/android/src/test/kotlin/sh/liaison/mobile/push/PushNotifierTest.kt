// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.push

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import androidx.core.app.NotificationCompat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.RouteResult
import sh.liaison.core.routing.Router
import sh.liaison.core.routing.RouterContext
import sh.liaison.mobile.R
import sh.liaison.mobile.SERVER

/** A data-only push to the notification the app posts (S18, contract NativePushFcmData). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class PushNotifierTest {
    private lateinit var app: Application
    private lateinit var system: NotificationManager
    private lateinit var notifier: PushNotifier

    private fun data(kind: String, vararg extra: Pair<String, String>): Map<String, String> =
        mapOf(
            "type" to kind,
            "deepLink" to "liaison://thread/t1",
            "server" to SERVER.origin,
            "badgeCount" to "3",
            "group" to "thread:t1",
            "tag" to "thread:t1",
            "threadId" to "t1",
            "notificationId" to "8d0f4f5e-1d2c-4a8b-9c3e-0a1b2c3d4e5f",
        ) + extra

    private fun posted(): List<Notification> = system.activeNotifications.map { it.notification }

    private fun child(): Notification = system.activeNotifications.single { !it.tag.startsWith(PushNotifier.SUMMARY_TAG_PREFIX) }.notification

    @Before
    fun setUp() {
        app = RuntimeEnvironment.getApplication()
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        system = app.getSystemService(NotificationManager::class.java)
        system.cancelAll()
        notifier = PushNotifier(app)
    }

    @Test
    fun theFourChannelsExistWithTheirImportance() {
        notifier.ensureChannels()
        val channels = system.notificationChannels.associateBy { it.id }
        assertEquals(setOf("messages", "mentions", "approvals", "other"), channels.keys)
        assertEquals(NotificationManager.IMPORTANCE_HIGH, channels.getValue("messages").importance)
        assertEquals(NotificationManager.IMPORTANCE_HIGH, channels.getValue("mentions").importance)
        assertEquals(NotificationManager.IMPORTANCE_HIGH, channels.getValue("approvals").importance)
        assertEquals(NotificationManager.IMPORTANCE_DEFAULT, channels.getValue("other").importance)
        assertEquals(app.getString(R.string.native_push_android_channelApprovals), channels.getValue("approvals").name)
    }

    @Test
    fun eachKindGoesToItsChannelGroup() {
        val expected = mapOf("dm" to "messages", "mention" to "mentions", "approval" to "approvals", "attention" to "other", "node_session" to "other")
        for ((kind, channel) in expected) {
            val payload = PushPayload.parse(data(kind))!!
            assertEquals(kind, channel, notifier.build(payload).channelId)
        }
    }

    @Test
    fun aPushWithTextShowsItsTitleAndBody() {
        assertTrue(notifier.show(PushPayload.parse(data("dm", "title" to "Claire", "body" to "The parcel left", "serverLabel" to "Acme"))!!))
        val n = child()
        assertEquals("Claire", n.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertEquals("The parcel left", n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
        assertEquals("Acme", n.extras.getCharSequence(Notification.EXTRA_SUB_TEXT).toString())
        assertEquals(3, n.number)
        assertEquals(Notification.VISIBILITY_PRIVATE, n.visibility)
        assertEquals("the lock screen shows the kind only", app.getString(R.string.native_push_android_redactedDm), n.publicVersion.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
    }

    @Test
    fun aRedactedPushShowsOnlyTheGenericCopyOfItsKind() {
        val generic = mapOf(
            "dm" to R.string.native_push_android_redactedDm,
            "mention" to R.string.native_push_android_redactedMention,
            "approval" to R.string.native_push_android_redactedApproval,
            "attention" to R.string.native_push_android_redactedAttention,
            "node_session" to R.string.native_push_android_redactedSession,
        )
        for ((kind, copy) in generic) {
            val n = notifier.build(PushPayload.parse(data(kind))!!)
            assertEquals(kind, app.getString(copy), n.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
            assertNull("$kind has no text", n.extras.getCharSequence(Notification.EXTRA_TEXT))
        }
    }

    @Test
    fun aSilentPushAlertsNobodyAndANormalOneDoes() {
        val silent = notifier.build(PushPayload.parse(data("attention", "silent" to "1"))!!)
        @Suppress("DEPRECATION")
        assertEquals(Notification.PRIORITY_LOW, silent.priority)
        assertEquals("a silent child never alerts", NotificationCompat.GROUP_ALERT_SUMMARY, silent.groupAlertBehavior)
        val loud = notifier.build(PushPayload.parse(data("mention", "title" to "T", "body" to "B"))!!)
        @Suppress("DEPRECATION")
        assertEquals(Notification.PRIORITY_HIGH, loud.priority)
        assertEquals(NotificationCompat.GROUP_ALERT_CHILDREN, loud.groupAlertBehavior)
    }

    @Test
    fun aNewerPushWithTheSameTagReplacesTheOlderAndAGroupBundlesUnderOneSummary() {
        notifier.show(PushPayload.parse(data("dm", "title" to "Claire", "body" to "one"))!!)
        notifier.show(PushPayload.parse(data("dm", "title" to "Claire", "body" to "two"))!!)
        assertEquals("one child, one summary", 2, system.activeNotifications.size)
        assertEquals("two", child().extras.getCharSequence(Notification.EXTRA_TEXT).toString())
        notifier.show(PushPayload.parse(data("dm", "tag" to "message:m2", "title" to "Claire", "body" to "three"))!!)
        val active = system.activeNotifications
        assertEquals("two children, still one summary", 3, active.size)
        assertTrue(active.all { it.notification.group == "${SERVER.origin}|thread:t1" })
        assertEquals(1, active.count { it.notification.flags and Notification.FLAG_GROUP_SUMMARY != 0 })
    }

    @Test
    fun twoServersNeverShareATagOrAGroup() {
        notifier.show(PushPayload.parse(data("dm"))!!)
        notifier.show(PushPayload.parse(data("dm", "server" to "https://other.example.com"))!!)
        assertEquals(4, posted().size)
    }

    @Test
    fun theTapOpensTheNonExportedTrampolineWithTheRoutingKeysOnly() {
        val payload = PushPayload.parse(data("dm", "title" to "Claire", "body" to "secret text", "replyRootId" to "r1", "messageId" to "m1"))!!
        val intent = shadowOf(notifier.tapIntent(payload)).savedIntent
        assertEquals(PushTapActivity::class.java.name, intent.component!!.className)
        val extras = PushTaps.payloadOf(intent)!!
        assertFalse("the text stays out of the intent", extras.containsKey("title") || extras.containsKey("body"))
        val routed = Router.routePush(extras, RouterContext(SERVER, setOf(SERVER), false)) as RouteResult.Open
        assertEquals(Destination.Thread("t1", replyRootId = "r1", focusMessageId = "m1"), routed.destination)
        assertEquals("back returns to the thread list", listOf(Destination.ThreadsList, routed.destination), routed.backStack)
    }

    @Test
    fun anApprovalTapOpensTheApprovalOverHome() {
        val payload = PushPayload.parse(data("approval", "deepLink" to "liaison://attention/kernel/approval_request/ap1"))!!
        val extras = PushTaps.payloadOf(shadowOf(notifier.tapIntent(payload)).savedIntent)!!
        val routed = Router.routePush(extras, RouterContext(SERVER, setOf(SERVER), false)) as RouteResult.Open
        assertEquals(listOf(Destination.Home, Destination.Approval("ap1")), routed.backStack)
    }

    @Test
    fun theForegroundRuleSuppressesTheConversationOnScreenOnly() {
        val handler = PushHandler(notifier, { true }) { server, ids -> server == SERVER.origin && "t1" in ids }
        assertEquals(PushOutcome.SUPPRESSED_ON_SCREEN, handler.handle(data("dm", "title" to "C", "body" to "B")))
        assertTrue(posted().isEmpty())
        assertEquals(PushOutcome.SHOWN, handler.handle(data("dm", "threadId" to "t2", "deepLink" to "liaison://thread/t2")))
        assertNotNull(system.activeNotifications.firstOrNull())
    }

    @Test
    fun notALiaisonPushOrNotificationsOffPostsNothing() {
        val handler = PushHandler(notifier, { true }) { _, _ -> false }
        assertEquals(PushOutcome.IGNORED, handler.handle(mapOf("type" to "dm")))
        assertEquals(PushOutcome.IGNORED, handler.handle(data("newsletter")))
        shadowOf(system).setNotificationsEnabled(false)
        assertEquals(PushOutcome.NOTIFICATIONS_OFF, handler.handle(data("dm")))
        assertTrue(posted().isEmpty())
    }

    @Test
    fun aPushForAServerThisDeviceIsSignedOutOfShowsNothing() {
        val handler = PushHandler(notifier, { it == SERVER.origin }) { _, _ -> false }
        val other = data("dm", "server" to "https://previous.example.com", "title" to "Claire", "body" to "the previous user's text")
        assertEquals(PushOutcome.NOT_SIGNED_IN, handler.handle(other))
        assertTrue(posted().isEmpty())
        assertEquals(PushOutcome.SHOWN, handler.handle(data("dm")))
    }

    @Test
    fun signingOutClearsThatServersNotificationsOnly() {
        notifier.show(PushPayload.parse(data("dm", "title" to "C", "body" to "B"))!!)
        notifier.show(PushPayload.parse(data("dm", "server" to "https://other.example.com"))!!)
        PushTaps.offer(mapOf("deepLink" to "liaison://thread/t1", "server" to SERVER.origin))
        AndroidPushNotices(app).clear(SERVER)
        val left = system.activeNotifications.map { PushNotifier.serverOfTag(it.tag) }
        assertEquals(listOf("https://other.example.com", "https://other.example.com"), left)
        assertNull("the waiting tap went with the session", PushTaps.take())
    }

    @Test
    fun theTrampolineIsNotExportedAndTheExportedActivityReadsNoPushExtras() {
        val pm = app.packageManager
        val info = pm.getActivityInfo(android.content.ComponentName(app, PushTapActivity::class.java), 0)
        assertFalse(info.exported)
        val source = java.io.File("src/main/kotlin/sh/liaison/mobile/MainActivity.kt").readText()
        assertFalse("MainActivity never reads a push from extras", source.contains("extras") || source.contains("getStringExtra"))
    }

    @Test
    fun aTapGoesThroughTheTrampolineInMemoryAndMainActivityIsStartedBare() {
        PushTaps.take()
        val payload = PushPayload.parse(data("dm", "title" to "C", "body" to "B"))!!
        val tap = shadowOf(notifier.tapIntent(payload)).savedIntent
        val controller = org.robolectric.Robolectric.buildActivity(PushTapActivity::class.java, tap).create()
        val next = shadowOf(controller.get()).nextStartedActivity
        assertEquals(sh.liaison.mobile.MainActivity::class.java.name, next.component!!.className)
        assertNull("nothing of the push rides on the exported activity's intent", next.extras)
        assertEquals("liaison://thread/t1", PushTaps.take()!!["deepLink"])
        assertTrue(controller.get().isFinishing)
    }
}
