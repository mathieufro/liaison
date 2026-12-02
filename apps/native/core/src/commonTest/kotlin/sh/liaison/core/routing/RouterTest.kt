// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.routing

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue
import sh.liaison.core.routing.Destination.Approval
import sh.liaison.core.routing.Destination.AttentionEntity
import sh.liaison.core.routing.Destination.Home
import sh.liaison.core.routing.Destination.Session
import sh.liaison.core.routing.Destination.SessionsList
import sh.liaison.core.routing.Destination.Thread
import sh.liaison.core.routing.Destination.ThreadsList
import sh.liaison.core.server.ServerOrigin

/**
 * The router table. The custom-scheme half ports every case of
 * apps/mobile/src/deep-link.test.ts, universal-link.test.ts and the connect-link cases of
 * onboarding/server-address.test.ts; the rest covers universal links on *.liaison.sh (A3),
 * push payloads and the cross-server confirm (S12).
 */
class RouterTest {
    private val current = ServerOrigin.parse("https://acme.liaison.sh")!!
    private val other = ServerOrigin.parse("https://beta.liaison.sh")!!
    private val selfHosted = ServerOrigin.parse("https://liaison.example.com")!!
    private val ctx = RouterContext(current, setOf(current, selfHosted))

    private fun dest(link: String): Destination? = Router.parseCustomScheme(link)

    private fun opened(link: String, context: RouterContext = ctx): RouteResult.Open =
        assertIs<RouteResult.Open>(Router.route(link, context), link)

    private fun ignored(link: String, context: RouterContext = ctx) =
        assertEquals(RouteResult.Ignored, Router.route(link, context), link)

    // ---- deep-link.test.ts: threads -------------------------------------------------------

    @Test
    fun parsesAThreadLink() {
        assertEquals(Thread("abc123"), dest("liaison://thread/abc123"))
        val open = opened("liaison://thread/abc123")
        assertEquals(current, open.server)
        assertEquals(listOf(ThreadsList, Thread("abc123")), open.backStack)
    }

    @Test
    fun refusesAnythingThatIsNotAThreadLink() {
        for (link in listOf(
            "https://example.com/threads/abc123",
            "javascript:alert(1)",
            "liaison://thread",
            "liaison://thread/",
            "liaison://thread/abc123/extra",
            "liaison://thread/../../settings",
            "liaison://thread/abc%2F123",
            "liaison://thread/abc123?tab=files",
            "liaison://thread/abc123#top",
            "liaison://threads/abc123",
            "not a url",
            "",
        )) {
            ignored(link)
        }
    }

    @Test
    fun refusesAThreadIdThatIsNotAnIdentifier() {
        ignored("liaison://thread/${"a".repeat(200)}")
        ignored("liaison://thread/a b")
        assertEquals(Thread("a".repeat(64)), dest("liaison://thread/${"a".repeat(64)}"))
    }

    // ---- sessions -----------------------------------------------------------------------

    @Test
    fun parsesASessionLink() {
        val open = opened("liaison://session/abc-123")
        assertEquals(Session("abc-123"), open.destination)
        assertEquals(listOf(SessionsList, Session("abc-123")), open.backStack)
    }

    @Test
    fun refusesASessionLinkThatIsNotExactlySessionId() {
        for (link in listOf(
            "liaison://session/../x",
            "liaison://session/a/b",
            "liaison://session/a?x=1",
            "liaison://session/a#f",
            "liaison://sessions/a",
            "liaison://session/${"a".repeat(65)}",
            "liaison://session/",
            "liaison://session",
            "liaison://session/a%2Fb",
        )) {
            ignored(link)
        }
    }

    // ---- attention items (LIF-18) -------------------------------------------------------

    @Test
    fun anApprovalLinkOpensTheApprovalOverHome() {
        val id = "5f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b"
        val open = opened("liaison://attention/kernel/approval_request/$id")
        assertEquals(Approval(id), open.destination)
        assertEquals(listOf(Home, Approval(id)), open.backStack)
        // An entity with no native screen of its own opens over Home; a project task has its screen.
        assertEquals(AttentionEntity("monitoring", "incident", "i-42"), dest("liaison://attention/monitoring/incident/i-42"))
        assertEquals(listOf(Home, AttentionEntity("monitoring", "incident", "i-42")), opened("liaison://attention/monitoring/incident/i-42").backStack)
        assertEquals(sh.liaison.core.routing.Destination.Task("t-42"), dest("liaison://attention/projects/task/t-42"))
    }

    @Test
    fun routesAnAttentionIdWithDotsColonsOrEscapes() {
        assertEquals(AttentionEntity("monitoring", "incident", "inc.42"), dest("liaison://attention/monitoring/incident/inc.42"))
        // A camelCase entity name (shopify `draftOrder`), as manifests declare them.
        assertEquals(AttentionEntity("shopify", "draftOrder", "d-1"), dest("liaison://attention/shopify/draftOrder/d-1"))
        assertEquals(AttentionEntity("mail", "conversation", "gmail:18f3a@x"), dest("liaison://attention/mail/conversation/gmail:18f3a@x"))
        // Decoded exactly once, as the web resolver does.
        assertEquals(AttentionEntity("mail", "conversation", "a:b"), dest("liaison://attention/mail/conversation/a%3Ab"))
    }

    @Test
    fun refusesAnAttentionLinkThatIsNotExactlyAppTypeId() {
        for (link in listOf(
            "liaison://attention",
            "liaison://attention/",
            "liaison://attention/kernel/approval_request",
            "liaison://attention/kernel/approval_request/",
            "liaison://attention/kernel/approval_request/abc/extra",
            "liaison://attention/x/y/../",
            "liaison://attention/x/y/..",
            "liaison://attention/../../settings/x",
            "liaison://attention/Kernel/approval_request/abc",
            "liaison://attention/kernel/approval_request/abc%2F123",
            "liaison://attention/kernel/approval_request/a%5Cb",
            "liaison://attention/kernel/approval_request/%2E%2E",
            "liaison://attention/kernel/approval_request/a..b",
            "liaison://attention/kernel/approval_request/.",
            "liaison://attention/kernel/approval_request/%252F",
            "liaison://attention/kernel/approval_request/%E0%A4%A",
            "liaison://attention/kernel/approval_request/abc?x=1",
            "liaison://attention/kernel/approval_request/abc#top",
            "liaison://attention/kernel/approval request/abc",
            "liaison://attention/kernel/approval_request/${"a".repeat(200)}",
            "liaison://attention//approval_request/abc",
        )) {
            ignored(link)
        }
    }

    private val t = "5f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b"
    private val m = "6a2d3b4c-5e6f-4a71-8b2c-3d4e5f6a7b8c"

    @Test
    fun routesTheEntityWithTheThreadAndMessageToBringIntoView() {
        assertEquals(
            AttentionEntity("projects", "task", "t-42", threadId = t, messageId = m),
            dest("liaison://attention/projects/task/t-42?thread=$t&message=$m"),
        )
    }

    @Test
    fun refusesAnyOtherQueryOnAnAttentionLink() {
        for (link in listOf(
            "liaison://attention/projects/task/t-42?message=$m",
            "liaison://attention/projects/task/t-42?thread=$t&message=$m&x=1",
            "liaison://attention/projects/task/t-42?thread=$t&message=../x",
            "liaison://attention/projects/task/t-42?message=$m&thread=$t",
            "liaison://attention/projects/task/t-42?thread=$t&message=$m#top",
        )) {
            ignored(link)
        }
    }

    // ---- connect (onboarding/server-address.test.ts + S12) --------------------------------

    @Test
    fun aConnectLinkAlwaysAsksFirst() {
        val confirm = assertIs<RouteResult.ConfirmServerSwitch>(Router.route("liaison://connect?server=https://acme.example.com", ctx))
        assertEquals(ServerOrigin.parse("https://acme.example.com"), confirm.target)
        assertEquals(false, confirm.isLiaisonCloud)
        assertEquals(false, confirm.known)
        assertEquals(null, confirm.then)
        // Even the current server, and percent-encoded.
        val same = assertIs<RouteResult.ConfirmServerSwitch>(Router.route("liaison://connect?server=https%3A%2F%2Facme.liaison.sh", ctx))
        assertEquals(current, same.target)
        assertTrue(same.isLiaisonCloud)
        assertTrue(same.known)
    }

    @Test
    fun refusesAConnectLinkThatIsNotExactlyOneServer() {
        for (link in listOf(
            "liaison://connect",
            "liaison://connect?server=javascript:alert(1)",
            "liaison://connect?server=https://acme.example.com&next=/x",
            "liaison://connect?server=acme.example.com",
            "liaison://connect?server=http://acme.example.com",
            "liaison://connect?server=https://user:pw@acme.example.com",
            "liaison://connect?server=https://acme.example.com#x",
            "liaison://connect?host=https://acme.example.com",
            "liaison://connect?server=https://intranet",
            "https://example.com/connect?server=https://acme.example.com",
        )) {
            ignored(link)
        }
    }

    // ---- universal links (A3) -------------------------------------------------------------

    @Test
    fun universalLinksOnTheCurrentCloudHostOpenDirectly() {
        val cases = mapOf(
            "https://acme.liaison.sh/threads/abc123" to listOf(ThreadsList, Thread("abc123")),
            "https://ACME.liaison.sh/threads/abc123" to listOf(ThreadsList, Thread("abc123")),
            "https://acme.liaison.sh/sessions/s-1" to listOf(SessionsList, Session("s-1")),
            "https://acme.liaison.sh/sessions" to listOf(Home, SessionsList),
            "https://acme.liaison.sh/chats" to listOf(ThreadsList),
            "https://acme.liaison.sh/approvals" to listOf(Home, Destination.ApprovalsList),
            "https://acme.liaison.sh/work" to listOf(Destination.Work),
            "https://acme.liaison.sh/settings" to listOf(Destination.Settings),
            "https://acme.liaison.sh/search" to listOf(Home, Destination.Search),
            "https://acme.liaison.sh/help" to listOf(Home, Destination.Help),
            "https://acme.liaison.sh" to listOf(Home),
            "https://acme.liaison.sh/" to listOf(Home),
            "https://acme.liaison.sh/?route=attention%2Fkernel%2Fapproval_request%2F$t" to listOf(Home, Approval(t)),
            "https://acme.liaison.sh/?route=attention%2Fprojects%2Ftask%2Ft-42%3Fthread%3D$t%26message%3D$m" to
                listOf(Home, AttentionEntity("projects", "task", "t-42", t, m)),
            "https://acme.liaison.sh/invoicing/run/r-9" to listOf(Home, Destination.AppView("/invoicing/run/r-9")),
            "https://acme.liaison.sh/dashboard/d1" to listOf(Destination.Work, Destination.Dashboards, Destination.Dashboard("d1")),
        )
        for ((link, stack) in cases) {
            val open = opened(link)
            assertEquals(current, open.server, link)
            assertEquals(stack, open.backStack, link)
            assertEquals(stack.last(), open.destination, link)
            assertEquals(false, open.switchesServer, link)
        }
    }

    @Test
    fun refusesUniversalLinksThatAreNotAViewOnACloudHost() {
        for (link in listOf(
            "https://liaison.example.com/threads/abc123",
            "https://evil.example/threads/abc123",
            "https://liaison.sh/threads/abc123",
            "https://www.liaison.sh/threads/abc123",
            "https://preview.liaison.sh/threads/abc123",
            "https://a.b.liaison.sh/threads/abc123",
            "https://acme.liaison.sh.evil.example/threads/abc123",
            "https://acme.liaison.sh:8443/threads/abc123",
            "https://user@acme.liaison.sh/threads/abc123",
            "http://acme.liaison.sh/threads/abc123",
            "https://acme.liaison.sh/threads/../settings",
            "https://acme.liaison.sh/threads/abc123/extra",
            "https://acme.liaison.sh/threads/abc123?tab=files",
            "https://acme.liaison.sh/threads/abc123#top",
            "https://acme.liaison.sh/threads",
            "https://acme.liaison.sh/threads/abc%2F123",
            "https://acme.liaison.sh/api/threads",
            "https://acme.liaison.sh/ws",
            "https://acme.liaison.sh/.well-known/apple-app-site-association",
            "https://acme.liaison.sh/invoicing/../api/x",
            "https://acme.liaison.sh/invoicing/run/a%2Fb",
            "https://acme.liaison.sh/invoicing//run",
            "https://acme.liaison.sh/invoicing/run?x=1",
            "https://acme.liaison.sh/?route=settings",
            "https://acme.liaison.sh/?route=attention%2Fkernel%2Fapproval_request%2F..",
            "https://acme.liaison.sh/?other=1",
            "https://acme.liaison.sh/?route=attention%2Fprojects%2Ftask%2Ft-42&x=1",
            "https://acme.liaison.sh/a/b/c/d/e/f/g/h/i",
        )) {
            ignored(link)
        }
    }

    @Test
    fun anInviteLinkOpensTheJoinFlowOfItsWorkspace() {
        val token = "invite_" + "0".repeat(36)
        val open = opened("https://acme.liaison.sh/register?token=$token")
        assertEquals(Destination.Join(token), open.destination)
        assertEquals(listOf(Destination.Join(token)), open.backStack)
        // Another workspace's invite asks first, then joins there.
        val confirm = assertIs<RouteResult.ConfirmServerSwitch>(Router.route("https://beta.liaison.sh/register?token=$token", ctx))
        assertEquals(other, confirm.target)
        assertEquals(Destination.Join(token), confirm.then!!.destination)
        // Signed in nowhere: the invite is how a new member arrives.
        val none = RouterContext(null, emptySet())
        val first = assertIs<RouteResult.ConfirmServerSwitch>(Router.route("https://acme.liaison.sh/register?token=$token", none))
        assertEquals(Destination.Join(token), first.then!!.destination)
    }

    @Test
    fun refusesMalformedInvitesAndThePathsThatStayInTheBrowser() {
        for (link in listOf(
            "https://acme.liaison.sh/register",
            "https://acme.liaison.sh/register?token=",
            "https://acme.liaison.sh/register?token=short",
            "https://acme.liaison.sh/register?token=${"0".repeat(43)}&x=1",
            "https://acme.liaison.sh/register?x=1&token=${"0".repeat(43)}",
            "https://acme.liaison.sh/register?token=${"0".repeat(20)}%2F${"0".repeat(20)}",
            "https://acme.liaison.sh/register/x",
            "https://acme.liaison.sh/login",
            "https://acme.liaison.sh/login/verify",
            "https://acme.liaison.sh/signup",
            "https://acme.liaison.sh/signups/x",
            "https://acme.liaison.sh/pay",
            "https://acme.liaison.sh/payments/p1",
            "https://acme.liaison.sh/wsx",
            "https://acme.liaison.sh/auth/callback",
            "https://acme.liaison.sh/oauth/x",
            "https://acme.liaison.sh/assets/a.js",
        )) {
            ignored(link)
        }
    }

    @Test
    fun aUniversalLinkToAnotherWorkspaceAsksBeforeSwitching() {
        val confirm = assertIs<RouteResult.ConfirmServerSwitch>(Router.route("https://beta.liaison.sh/threads/abc123", ctx))
        assertEquals(other, confirm.target)
        assertTrue(confirm.isLiaisonCloud)
        assertEquals(false, confirm.known)
        val then = confirm.then!!
        assertEquals(other, then.server)
        assertEquals(listOf(ThreadsList, Thread("abc123")), then.backStack)

        val known = RouterContext(current, setOf(current, other))
        assertTrue(assertIs<RouteResult.ConfirmServerSwitch>(Router.route("https://beta.liaison.sh/approvals", known)).known)

        // Signed in nowhere yet: still a confirm, never a silent sign-in target.
        val none = RouterContext(null, emptySet())
        assertIs<RouteResult.ConfirmServerSwitch>(Router.route("https://acme.liaison.sh/threads/abc123", none))
        // A custom-scheme link names no server: it waits for whichever one the user signs in to.
        assertEquals(null, opened("liaison://thread/abc123", none).server)
    }

    // ---- push payloads ------------------------------------------------------------------

    @Test
    fun aPushOpensTheItemWithItsListBehindIt() {
        val open = assertIs<RouteResult.Open>(
            Router.routePush(mapOf("type" to "mention", "deepLink" to "liaison://thread/th1", "server" to current.origin, "messageId" to "m1"), ctx),
        )
        assertEquals(Thread("th1", focusMessageId = "m1"), open.destination)
        assertEquals(listOf(ThreadsList, Thread("th1", focusMessageId = "m1")), open.backStack)
        assertEquals(false, open.switchesServer)

        val reply = assertIs<RouteResult.Open>(
            Router.routePush(mapOf("deepLink" to "liaison://thread/th1", "replyRootId" to "root1", "server" to current.origin), ctx),
        )
        assertEquals(Thread("th1", replyRootId = "root1"), reply.destination)

        val approval = assertIs<RouteResult.Open>(
            Router.routePush(mapOf("type" to "approval", "deepLink" to "liaison://attention/kernel/approval_request/$t", "server" to current.origin), ctx),
        )
        assertEquals(listOf(Home, Approval(t)), approval.backStack)

        val session = assertIs<RouteResult.Open>(Router.routePush(mapOf("deepLink" to "liaison://session/s1"), ctx))
        assertEquals(current, session.server)
        assertEquals(listOf(SessionsList, Session("s1")), session.backStack)
    }

    @Test
    fun aPushFromAnotherSignedInServerSwitchesAndFromAnUnknownOneDoesNothing() {
        val open = assertIs<RouteResult.Open>(
            Router.routePush(mapOf("deepLink" to "liaison://thread/th1", "server" to "https://liaison.example.com"), ctx),
        )
        assertEquals(selfHosted, open.server)
        assertTrue(open.switchesServer)
        assertEquals(RouteResult.Ignored, Router.routePush(mapOf("deepLink" to "liaison://thread/th1", "server" to other.origin), ctx))
        assertEquals(RouteResult.Ignored, Router.routePush(mapOf("deepLink" to "liaison://thread/th1", "server" to "not a server"), ctx))
    }

    @Test
    fun aPushWithABadLinkOrExtraIdsIsDroppedOrTrimmed() {
        for (payload in listOf(
            mapOf("deepLink" to "liaison://thread/../x"),
            mapOf("deepLink" to "https://acme.liaison.sh/threads/th1"),
            mapOf("deepLink" to "liaison://connect?server=https://evil.example"),
            mapOf("type" to "dm"),
        )) {
            assertEquals(RouteResult.Ignored, Router.routePush(payload, ctx), payload.toString())
        }
        val open = assertIs<RouteResult.Open>(
            Router.routePush(mapOf("deepLink" to "liaison://thread/th1", "replyRootId" to "../x", "messageId" to "a b"), ctx),
        )
        assertEquals(Thread("th1"), open.destination)
    }

    @Test
    fun percentDecodingIsStrict() {
        assertEquals("a:b", Router.percentDecode("a%3Ab"))
        assertEquals("é", Router.percentDecode("%C3%A9"))
        assertEquals(null, Router.percentDecode("%E0%A4%A"))
        assertEquals(null, Router.percentDecode("%C3"))
        assertEquals(null, Router.percentDecode("%zz"))
        assertEquals(null, Router.percentDecode("abc%"))
    }

    @Test
    fun aConnectLinkToTheEmulatorHostOverHttpRoutesOnlyInDebugBuilds() {
        val link = "liaison://connect?server=http%3A%2F%2F10.0.2.2%3A3000"
        assertEquals(RouteResult.Ignored, Router.route(link, RouterContext(currentServer = null)))
        val debug = Router.route(link, RouterContext(currentServer = null, allowEmulatorHost = true))
        assertEquals("http://10.0.2.2:3000", (debug as RouteResult.ConfirmServerSwitch).target.origin)
    }

    // ---- links of the current server (any host) ---------------------------------------

    @Test
    fun aLinkOfTheCurrentSelfHostedServerOpensItsViewThere() {
        val here = RouterContext(selfHosted, setOf(current, selfHosted))
        val open = opened("https://liaison.example.com/parity-fixture/calls", here)
        assertEquals(selfHosted, open.server)
        assertEquals(Destination.AppView("/parity-fixture/calls"), open.destination)
        assertEquals(false, open.switchesServer)
        assertEquals(Destination.AppView("/shopify/orders"), opened("https://LIAISON.example.com/shopify/orders", here).destination)
        // Another port is another origin; another self-hosted server is never opened.
        ignored("https://liaison.example.com:8443/parity-fixture/calls", here)
        ignored("https://other.example.com/parity-fixture/calls", here)
    }

    @Test
    fun aDebugBuildOpensItsLoopbackServersLinks() {
        val loopback = ServerOrigin.parse("http://localhost:3900", allowEmulatorHost = true)!!
        val here = RouterContext(loopback, setOf(loopback), allowEmulatorHost = true)
        assertEquals(Destination.AppView("/stripe/customers/cus_1"), opened("http://localhost:3900/stripe/customers/cus_1", here).destination)
        ignored("http://localhost:3900/api/apps/x/tools/y", here)
        ignored("http://localhost:39000/parity-fixture", here)
    }

    @Test
    fun aRecordOpensItsOwnScreenThroughEntityDestination() {
        assertEquals(Destination.Ticket("t42"), Router.entityDestination("tickets", "ticket", "t42"))
        assertEquals(Destination.Task("p1"), Router.entityDestination("projects", "task", "p1"))
        assertEquals(Destination.Contact("c1"), Router.entityDestination("contacts", "contact", "c1"))
        assertEquals(Destination.AttentionEntity("social", "finding", "f1", null, null), Router.entityDestination("social", "finding", "f1"))
        assertEquals(Destination.AttentionEntity("tickets", "ticket", "a/b", null, null), Router.entityDestination("tickets", "ticket", "a/b"))
    }
}
