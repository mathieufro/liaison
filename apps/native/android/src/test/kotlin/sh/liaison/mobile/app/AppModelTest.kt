// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.app

import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.approvals.DecisionBody
import sh.liaison.core.approvals.DecisionKind
import sh.liaison.core.approvals.DecisionLabel
import sh.liaison.core.approvals.DecisionOwner
import sh.liaison.core.approvals.DecisionQueue
import sh.liaison.core.auth.SignOutReason
import sh.liaison.core.realtime.RealtimeStatus
import sh.liaison.core.routing.Destination
import sh.liaison.core.server.ServerOrigin
import sh.liaison.mobile.ATTENTION_JSON
import sh.liaison.mobile.SERVER
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.eventually
import sh.liaison.mobile.signInWithPassword
import sh.liaison.mobile.shell.AppTab
import sh.liaison.mobile.shell.Routes
import sh.liaison.mobile.shell.ThreadRoute
import sh.liaison.mobile.shell.ThreadsRoute
import sh.liaison.mobile.signin.SignInStep

/** The app model's transitions, against the real core and a MockEngine server. */
class AppModelTest {
    private val worlds = mutableListOf<TestWorld>()

    private fun world(build: () -> TestWorld = { TestWorld() }) = build().also { worlds += it }

    @After
    fun tearDown() = worlds.forEach { it.close() }

    @Test
    fun withNoSavedServerTheAppOpensOnTheCloudEmailScreen() {
        val w = world()
        assertEquals(AppPhase.Onboarding, w.app.state.value.phase)
        assertEquals(SignInStep.CloudEmail, w.app.signIn.value!!.state.value.step)
    }

    @Test
    fun aPasswordSignInSavesTheServerAndOpensTheTabsWithTheProfile() {
        val w = world()
        w.signInWithPassword()
        assertEquals(SERVER, w.registry.current())
        assertNull("the sign-in flow is gone once signed in", w.app.signIn.value)
        eventually(message = "home rows") { w.app.workspace.value!!.home.value.items?.size == 2 }
        val home = w.app.workspace.value!!.home.value.items!!
        assertEquals("the most urgent first", "a2", home.first().id)
        assertEquals(Destination.Approval("ap1"), home.first().destination)
        eventually(message = "threads") { w.app.workspace.value!!.threads.value.items?.size == 2 }
    }

    @Test
    fun aSavedSessionOpensTheTabsAtLaunch() {
        val first = world()
        first.signInWithPassword()
        val second = world { TestWorld(server = first.server, store = first.store) }
        assertEquals(AppPhase.Signed(SERVER), second.app.state.value.phase)
    }

    @Test
    fun a426OpensTheClientUpdateScreen() {
        val w = world()
        w.server.fail("/api/users/me", HttpStatusCode.UpgradeRequired, "client_update_required", ""","minimum":"2.1.0"""")
        val flow = w.app.signIn.value!!
        w.onModel { flow.useSelfHosted() }
        w.onModel { flow.submitAddress("liaison.example.com") }
        eventually { flow.state.value.step is SignInStep.ServerEmail }
        w.onModel { flow.usePassword("ada@example.com") }
        w.onModel { flow.submitPassword("ada@example.com", "pw") }
        eventually(message = "update screen") { w.app.state.value.phase is AppPhase.ClientUpdateRequired }
    }

    @Test
    fun a426DuringSignInOpensTheClientUpdateScreen() {
        val w = world()
        w.server.fail("/api/client-policy", HttpStatusCode.UpgradeRequired, "client_update_required")
        val flow = w.app.signIn.value!!
        w.onModel { flow.useSelfHosted() }
        w.onModel { flow.submitAddress("liaison.example.com") }
        eventually(message = "update screen") { w.app.state.value.phase is AppPhase.ClientUpdateRequired }
    }

    @Test
    fun theOfflineLineFollowsTheNetworkAndAnUnreachableServer() {
        val w = world()
        w.signInWithPassword()
        assertFalse(w.app.state.value.offline)
        w.connectivity.set(false)
        eventually(message = "offline") { w.app.state.value.offline }
        w.connectivity.set(true)
        eventually(message = "online") { !w.app.state.value.offline }
        // The network is up but the server does not answer: the cached view, the calm line.
        w.server.unreachable = true
        w.onModel { w.app.workspace.value!!.refreshHome() }
        eventually(message = "server unreachable") { w.app.state.value.offline }
        // Online but not answering: the line names the workspace's host (web WorkspaceUnreachable).
        assertEquals(SERVER.host, w.app.state.value.unreachableHost)
        assertNotNull("the rows already shown stay", w.app.workspace.value!!.home.value.items)
        w.server.unreachable = false
        w.onModel { w.app.workspace.value!!.refreshHome() }
        eventually(message = "server back") { !w.app.state.value.offline }
        assertNull(w.app.state.value.unreachableHost)
        // No network at all is plain offline, never "can't reach your workspace".
        w.server.unreachable = true
        w.connectivity.set(false)
        eventually(message = "offline again") { w.app.state.value.offline }
        assertNull(w.app.state.value.unreachableHost)
    }

    @Test
    fun aSuspendedWorkspaceShowsTheSuspendedScreenAndKeepsTheSession() {
        val w = world()
        w.signInWithPassword()
        w.server.fail(
            "/api/attention-items",
            HttpStatusCode.Forbidden,
            "org_suspended",
            ""","accessUntil":"2099-01-10T00:00:00.000Z","contact":"billing@example.com"""",
        )
        w.onModel { w.app.workspace.value!!.refreshHome() }
        eventually(message = "suspended screen") { w.app.state.value.phase is AppPhase.OrgSuspended }
        val phase = w.app.state.value.phase as AppPhase.OrgSuspended
        assertEquals("billing@example.com", phase.contact)
        assertTrue("a suspension is not a sign-out", w.app.connection(SERVER).auth.isSignedIn)
        // Retry asks again; once the server serves the workspace, the tabs come back.
        w.server.ok("/api/attention-items", ATTENTION_JSON)
        w.onModel { w.app.retrySuspended() }
        eventually(message = "workspace again") { w.app.state.value.phase is AppPhase.Signed }
    }

    @Test
    fun theExportDateShowsOnlyForAnAdminWhileItIsAhead() {
        val ahead = sh.liaison.core.api.OrgSuspension("2099-01-10T00:00:00.000Z", null)
        val now = java.time.Instant.parse("2026-12-05T00:00:00Z").toEpochMilli()
        assertEquals("2099-01-10T00:00:00.000Z", suspensionAdminUntil(ahead, admin = true, nowMs = now))
        assertNull("a member never sees it", suspensionAdminUntil(ahead, admin = false, nowMs = now))
        val past = sh.liaison.core.api.OrgSuspension("2026-01-10T00:00:00.000Z", null)
        assertNull("closed: the window is over", suspensionAdminUntil(past, admin = true, nowMs = now))
        assertNull(suspensionAdminUntil(sh.liaison.core.api.OrgSuspension(null, null), admin = true, nowMs = now))
    }

    @Test
    fun aSessionTheServerEndsReturnsToOnboardingAndForgetsTheServer() {
        val w = world()
        w.signInWithPassword()
        val conn = w.app.connection(SERVER)
        runBlocking { conn.auth.signOutLocally(SignOutReason.SESSION_ENDED) }
        eventually(message = "onboarding") { w.app.state.value.phase == AppPhase.Onboarding }
        assertFalse(w.registry.contains(SERVER))
        assertNull(w.store.get(WorkspaceModel.profileKey(SERVER.origin)))
    }

    @Test
    fun logOutEndsTheSessionOnTheServerAndReturnsToOnboarding() {
        val w = world()
        w.signInWithPassword()
        w.onModel { w.app.signOut() }
        eventually(message = "onboarding") { w.app.state.value.phase == AppPhase.Onboarding }
        assertTrue("the server revoked the session", "/api/auth/logout" in w.server.seen)
        assertFalse(w.app.connection(SERVER).auth.isSignedIn)
    }

    @Test
    fun realtimeOpensInTheForegroundAndClosesAfterTheBackgroundGrace() {
        val w = world()
        w.onModel { w.app.onForeground() }
        w.signInWithPassword()
        eventually(message = "socket opened") { w.transport.connects == 1 }
        eventually(message = "connected") { w.app.realtimeSession?.status?.value == RealtimeStatus.CONNECTED }
        w.onModel { w.app.onBackground() }
        eventually(message = "closed after the grace") { w.app.realtimeSession?.status?.value == RealtimeStatus.DISCONNECTED }
        w.onModel { w.app.onForeground() }
        eventually(message = "reopened") { w.transport.connects == 2 }
    }

    @Test
    fun aQuickTripToTheBackgroundKeepsTheSocket() {
        val w = world { TestWorld(realtimeGraceMs = 10_000) }
        w.onModel { w.app.onForeground() }
        w.signInWithPassword()
        eventually { w.app.realtimeSession?.status?.value == RealtimeStatus.CONNECTED }
        w.onModel { w.app.onBackground() }
        w.onModel { w.app.onForeground() }
        Thread.sleep(100)
        assertEquals(1, w.transport.connects)
        assertEquals(RealtimeStatus.CONNECTED, w.app.realtimeSession?.status?.value)
    }

    @Test
    fun theAppLockLocksOnReturnFromTheBackgroundUntilUnlocked() {
        val w = world { TestWorld(appLock = sh.liaison.mobile.FakeAppLock(initial = true)) }
        assertTrue("locked at a cold start", w.app.state.value.locked)
        w.onModel { w.app.unlocked() }
        assertFalse(w.app.state.value.locked)
        w.onModel { w.app.onForeground() }
        assertFalse("a first foreground is not a return", w.app.state.value.locked)
        w.onModel { w.app.onBackground() }
        w.onModel { w.app.onForeground() }
        assertTrue(w.app.state.value.locked)
        w.onModel { w.app.setAppLock(false) }
        eventually(message = "turning the lock off unlocks") { !w.app.state.value.locked }
    }

    @Test
    fun aConnectLinkAsksFirstAndThenOpensThatServersSignIn() {
        val w = world()
        w.onModel { w.app.handleLink("liaison://connect?server=https://other.example.org") }
        val confirm = w.app.state.value.confirm
        assertNotNull("never a silent switch", confirm)
        assertFalse("not a Liaison Cloud address", confirm!!.isLiaisonCloud)
        assertEquals(AppPhase.Onboarding, w.app.state.value.phase)
        w.onModel { w.app.confirmSwitch() }
        val other = ServerOrigin.parse("https://other.example.org")!!
        assertEquals(SignInStep.ServerEmail(other), w.app.signIn.value!!.state.value.step)
        assertFalse("nothing is saved before a sign-in", w.registry.contains(other))
    }

    @Test
    fun aDecisionInsideItsUndoWindowIsSentWhenALinkOpensAnotherServersSignIn() {
        val w = world()
        w.signInWithPassword()
        w.server.ok("/api/approvals/ap1/decide", """{"data":{"status":"approved","id":"ap1","decidedAt":"2026-11-30T10:00:00Z","decidedBy":"u1"}}""")
        eventually(message = "desk") { w.app.desk.value != null }
        val desk = w.app.desk.value!!
        w.onModel { desk.queue.queue(DecisionKind.APPROVAL, "ap1", DecisionBody.approve("h1"), DecisionLabel("Reply")) }
        // Still signed in here, the person follows a link to a server they are not signed in to.
        w.onModel { w.app.handleLink("liaison://connect?server=https://other.example.org") }
        w.onModel { w.app.confirmSwitch() }
        assertEquals(AppPhase.Onboarding, w.app.state.value.phase)
        eventually(message = "the queued approve sent under its own session") { "/api/approvals/ap1/decide" in w.server.seen }
        assertTrue("still signed in to the first server", w.app.connection(SERVER).auth.isSignedIn)
    }

    @Test
    fun aDecisionTheServerCannotTakeWhileLeavingStaysStoredForThatUser() {
        val w = world()
        w.signInWithPassword()
        w.server.fail("/api/approvals/ap1/decide", HttpStatusCode.ServiceUnavailable, "unavailable")
        eventually(message = "desk") { w.app.desk.value != null }
        val desk = w.app.desk.value!!
        w.onModel { desk.queue.queue(DecisionKind.APPROVAL, "ap1", DecisionBody.approve("h1"), null) }
        w.onModel { w.app.backToSignIn() }
        eventually(message = "the send was tried") { "/api/approvals/ap1/decide" in w.server.seen }
        val userId = w.app.connection(SERVER).sessionScope.value!!.userId
        eventually(message = "kept for the next start") {
            w.store.get(DecisionQueue.storageKey(DecisionOwner(userId, SERVER.origin)))?.contains("ap1") == true
        }
    }

    @Test
    fun anInviteLinkAsksForItsWorkspaceThenOpensItsJoinPageAndItsSignIn() {
        val w = world()
        val token = "invite_" + "0".repeat(36)
        val routed = w.onModel { w.app.handleLink("https://acme.liaison.sh/register?token=$token") }
        assertTrue(routed)
        assertNotNull("a link naming a server always asks first", w.app.state.value.confirm)
        assertNull(w.app.webPage.value)
        w.onModel { w.app.confirmSwitch() }
        assertEquals("the workspace's own join page", "https://acme.liaison.sh/register?token=$token", w.app.webPage.value)
        val acme = ServerOrigin.parse("https://acme.liaison.sh")!!
        assertEquals("then the sign-in on that workspace", SignInStep.ServerEmail(acme), w.app.signIn.value!!.state.value.step)
        assertNull("not a tab destination", w.app.navigation.value)
        w.onModel { w.app.consumeWebPage() }
        assertNull(w.app.webPage.value)
    }

    @Test
    fun aRefusedWorkspaceLinkIsReportedSoTheActivityHandsItToTheBrowser() {
        val w = world()
        assertFalse(w.onModel { w.app.handleLink("https://acme.liaison.sh/login") })
        assertFalse(w.onModel { w.app.handleLink("https://acme.liaison.sh/pay/x") })
        assertNull(w.app.state.value.confirm)
    }

    @Test
    fun cancellingTheConfirmLeavesTheAppWhereItWas() {
        val w = world()
        w.signInWithPassword()
        w.onModel { w.app.handleLink("liaison://connect?server=https://other.example.org") }
        w.onModel { w.app.cancelSwitch() }
        assertNull(w.app.state.value.confirm)
        assertEquals(AppPhase.Signed(SERVER), w.app.state.value.phase)
        assertEquals(SERVER, w.registry.current())
    }

    @Test
    fun aThreadPushOpensTheThreadAboveItsList() {
        val w = world()
        w.signInWithPassword()
        w.onModel { w.app.handlePush(mapOf("deepLink" to "liaison://thread/t1", "server" to SERVER.origin, "messageId" to "m9")) }
        val open = w.app.navigation.value
        assertNotNull(open)
        val plan = Routes.plan(open!!)
        assertEquals(AppTab.THREADS, plan.tab)
        assertEquals(listOf(ThreadsRoute, ThreadRoute("t1", focusMessageId = "m9")), plan.routes)
        w.onModel { w.app.consumeNavigation() }
        assertNull(w.app.navigation.value)
    }

    @Test
    fun aPushFromAnUnknownServerIsDropped() {
        val w = world()
        w.signInWithPassword()
        w.onModel { w.app.handlePush(mapOf("deepLink" to "liaison://thread/t1", "server" to "https://stranger.example.net")) }
        assertNull(w.app.navigation.value)
    }

    @Test
    fun anOfflineSignOutForgetsTheServerAndItsNoticesBeforeAnyNetworkStep() {
        val w = world()
        w.signInWithPassword()
        assertTrue(w.app.holdsSession(SERVER.origin))
        w.server.unreachable = true
        w.onModel { w.app.signOut() }
        eventually(message = "onboarding") { w.app.state.value.phase == AppPhase.Onboarding }
        assertEquals(listOf(SERVER), w.clearedNotices.toList())
        assertFalse("a push for it is not shown any more", w.app.holdsSession(SERVER.origin))
        assertNull(w.app.navigation.value)
    }

    @Test
    fun logOutAndASessionTheServerEndsDeleteTheServersOpenedAttachments() {
        val w = world()
        w.signInWithPassword()
        val opened = w.attachments.target(SERVER.origin, "u1", "f1", "contract.pdf").apply { parentFile!!.mkdirs(); writeText("secret") }
        w.onModel { w.app.signOut() }
        eventually(message = "onboarding") { w.app.state.value.phase == AppPhase.Onboarding }
        assertFalse("the next person on this device never sees it", opened.exists())

        val again = world()
        again.signInWithPassword()
        val file = again.attachments.target(SERVER.origin, "u1", "f2", "photo.jpg").apply { parentFile!!.mkdirs(); writeText("x") }
        runBlocking { again.app.connection(SERVER).auth.signOutLocally(SignOutReason.SESSION_ENDED) }
        eventually(message = "deleted") { !file.exists() }
    }

    @Test
    fun aSessionTheServerEndsAlsoClearsItsNotices() {
        val w = world()
        w.signInWithPassword()
        runBlocking { w.app.connection(SERVER).auth.signOutLocally(SignOutReason.SESSION_ENDED) }
        eventually(message = "notices cleared") { w.clearedNotices.contains(SERVER) }
    }

    @Test
    fun theLockLocksAsTheAppLeavesButNotForItsOwnPrompt() {
        val w = world { TestWorld(appLock = sh.liaison.mobile.FakeAppLock(initial = true)) }
        w.onModel { w.app.unlocked() }
        w.onModel { w.app.onForeground() }
        w.onModel { w.app.onBackground() }
        assertTrue("locked before the recents card is drawn", w.app.state.value.locked)
        w.onModel { w.app.onForeground() }
        w.onModel { w.app.unlocked() }
        // The device-credential screen of the prompt stops the activity (Android 9-10).
        w.onModel { w.app.authenticationStarted() }
        w.onModel { w.app.onBackground() }
        w.onModel { w.app.onForeground() }
        w.onModel { w.app.authenticationEnded() }
        assertFalse(w.app.state.value.locked)
    }

    @Test
    fun leavingDuringALockPromptStillClosesTheSocketAndSaysAway() {
        val w = world { TestWorld(appLock = sh.liaison.mobile.FakeAppLock(initial = true)) }
        w.onModel { w.app.unlocked() }
        w.onModel { w.app.onForeground() }
        w.signInWithPassword()
        eventually(message = "connected") { w.app.realtimeSession?.status?.value == RealtimeStatus.CONNECTED }
        // Home pressed while the prompt is up: ON_STOP comes before the prompt's error callback.
        w.onModel { w.app.authenticationStarted() }
        val before = w.transport.sent.size
        w.onModel { w.app.onBackground() }
        eventually(message = "away sent") { w.transport.sent.drop(before).any { "\"focused\":false" in it } }
        eventually(message = "closed after the grace") { w.app.realtimeSession?.status?.value == RealtimeStatus.DISCONNECTED }
        w.onModel { w.app.authenticationEnded() }
        // The trip away was recorded: the return locks.
        w.onModel { w.app.onForeground() }
        assertTrue("the return from a real trip away locks", w.app.state.value.locked)
    }

    @Test
    fun aLostPromptCallbackDoesNotKeepTheAppUnlocked() {
        val w = world { TestWorld(appLock = sh.liaison.mobile.FakeAppLock(initial = true)) }
        w.onModel { w.app.unlocked() }
        w.onModel { w.app.onForeground() }
        // A prompt opened and its answer never came back (activity recreated meanwhile).
        w.onModel { w.app.authenticationStarted() }
        w.clock.addAndGet(AppModel.AUTH_PROMPT_MAX_MS + 1)
        w.onModel { w.app.onBackground() }
        assertTrue("a stale prompt does not hold the lock off as the app leaves", w.app.state.value.locked)
        w.onModel { w.app.unlocked() }
        w.onModel { w.app.authenticationStarted() }
        w.onModel { w.app.onBackground() }
        w.clock.addAndGet(AppModel.AUTH_PROMPT_MAX_MS + 1)
        w.onModel { w.app.onForeground() }
        assertTrue("a return after the prompt went stale locks", w.app.state.value.locked)
    }

    @Test
    fun aDeviceWithoutAScreenLockTurnsTheLockOff() {
        val lock = sh.liaison.mobile.FakeAppLock(initial = true)
        val w = world { TestWorld(appLock = lock) }
        w.onModel { w.app.lockUnusable() }
        assertFalse(w.app.state.value.locked)
        assertFalse(lock.enabled.value)
    }
}
