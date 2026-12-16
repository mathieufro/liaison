// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.routing

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import sh.liaison.core.server.ServerOrigin

/**
 * P4 links: contacts, companies, Read and sign and the web detail targets, from a push, a
 * custom-scheme link and a universal link, cold (queued before the app is ready) and warm,
 * each with the back stack that returns to its list (S18).
 */
class ContactsSignRouterTest {
    private val current = ServerOrigin.parse("https://acme.liaison.sh")!!
    private val ctx = RouterContext(current)

    private fun opened(link: String): RouteResult.Open = assertIs<RouteResult.Open>(Router.route(link, ctx), link)

    private fun ignored(link: String) = assertEquals(RouteResult.Ignored, Router.route(link, ctx), link)

    @Test
    fun contactLinksOpenTheContactAboveTheList() {
        val o = opened("https://acme.liaison.sh/contacts/c-123")
        assertEquals(Destination.Contact("c-123"), o.destination)
        assertEquals(listOf(Destination.Work, Destination.ContactsList, Destination.Contact("c-123")), o.backStack)
        assertEquals(Destination.ContactsList, opened("https://acme.liaison.sh/contacts").destination)
        assertEquals(Destination.Contact("c-9"), opened("liaison://attention/kernel/contact/c-9").destination)
        // The contacts app names its own rows too.
        assertEquals(Destination.Contact("c-8"), opened("liaison://attention/contacts/contact/c-8").destination)
    }

    @Test
    fun companyLinksOpenTheCompanyAboveContactsAndCompanies() {
        val o = opened("https://acme.liaison.sh/contacts/companies/co_1")
        assertEquals(Destination.Company("co_1"), o.destination)
        assertEquals(listOf(Destination.Work, Destination.ContactsList, Destination.CompaniesList, Destination.Company("co_1")), o.backStack)
        assertEquals(Destination.CompaniesList, opened("https://acme.liaison.sh/contacts/companies").destination)
        assertEquals(Destination.Company("co_2"), opened("liaison://attention/kernel/company/co_2").destination)
        assertEquals(Destination.Company("co_3"), opened("liaison://attention/contacts/company/co_3").destination)
    }

    @Test
    fun signLinksOpenReadAndSignOverHome() {
        val o = opened("https://acme.liaison.sh/sign/a-1")
        assertEquals(Destination.ClientAction("a-1"), o.destination)
        assertEquals(listOf(Destination.Home, Destination.ClientAction("a-1")), o.backStack)
        assertEquals(Destination.ClientAction("a-2"), opened("liaison://attention/kernel/client_action/a-2").destination)
        // A focus query names a discussion, not the screen: it stays an attention item.
        assertIs<Destination.AttentionEntity>(opened("liaison://attention/kernel/contact/c-1?thread=t1&message=m1").destination)
        // Read and sign is the kernel's only.
        assertIs<Destination.AttentionEntity>(opened("liaison://attention/contacts/client_action/a-4").destination)
    }

    @Test
    fun aSignPushOpensTheSigningScreen() {
        val r = Router.routePush(mapOf("deepLink" to "liaison://attention/kernel/client_action/a-3"), ctx)
        assertEquals(Destination.ClientAction("a-3"), assertIs<RouteResult.Open>(r).destination)
    }

    @Test
    fun malformedContactAndSignLinksAreRefused() {
        ignored("https://acme.liaison.sh/contacts/../settings")
        ignored("https://acme.liaison.sh/contacts/a/b")
        ignored("https://acme.liaison.sh/contacts/companies/a/b")
        ignored("https://acme.liaison.sh/sign")
        ignored("https://acme.liaison.sh/sign/a%2F..")
        ignored("https://acme.liaison.sh/contacts?x=1")
    }

    @Test
    fun detailTargetsOfInTreeEntitiesStayDetailsForTheAppToOpen() {
        // The core names the target; each app opens an in-tree entity on its own screen
        // (Android: Routes.detailRoute, RoutesTest.detailTargetsOfInTreeEntitiesOpenTheirOwnScreens).
        assertEquals(Destination.Detail("kernel", "contact", "c-1"), opened("https://acme.liaison.sh/detail/kernel/contact/c-1").destination)
        assertEquals(Destination.Detail("kernel", "company", "co-1"), opened("https://acme.liaison.sh/detail/kernel/company/co-1").destination)
        assertEquals(Destination.Detail("tickets", "ticket", "t-1"), opened("https://acme.liaison.sh/detail/tickets/ticket/t-1").destination)
    }

    @Test
    fun detailTargetsOfBundledAppsKeepTheirDecodedId() {
        // host-app-calls encodes each part once: a GID keeps its `:` and `/`.
        val gid = opened("https://acme.liaison.sh/detail/shopify/order/gid%3A%2F%2Fshopify%2FOrder%2F42").destination
        assertEquals(Destination.Detail("shopify", "order", "gid://shopify/Order/42"), gid)
        // Manifests name entities in camelCase too (shopify `draftOrder`): the web opens them.
        val draft = opened("https://acme.liaison.sh/detail/shopify/draftOrder/gid%3A%2F%2Fshopify%2FDraftOrder%2F5").destination
        assertEquals(Destination.Detail("shopify", "draftOrder", "gid://shopify/DraftOrder/5"), draft)
        // A composite `<orderId>:<id>` comes back whole.
        val composite = opened("https://acme.liaison.sh/detail/shipping/shipment/o-1%3As-2").destination
        assertEquals(Destination.Detail("shipping", "shipment", "o-1:s-2"), composite)
        // A link from before the shipping app's rename opens it under its new id.
        val renamed = opened("https://acme.liaison.sh/detail/boxtal/shipment/o-1%3As-2").destination
        assertEquals(Destination.Detail("shipping", "shipment", "o-1:s-2"), renamed)
        // A `/` inside the id arrives encoded (the id is one segment; a raw `/` is refused).
        assertEquals(Destination.Detail("invoicing", "document", "a/b"), opened("https://acme.liaison.sh/detail/invoicing/document/a%2Fb").destination)
        assertEquals(listOf(Destination.Home, Destination.Detail("invoicing", "document", "a/b")), opened("https://acme.liaison.sh/detail/invoicing/document/a%2Fb").backStack)
        ignored("https://acme.liaison.sh/detail/invoicing/document/a/b")
    }

    @Test
    fun malformedDetailTargetsAreRefusedNeverACrash() {
        ignored("https://acme.liaison.sh/detail")
        ignored("https://acme.liaison.sh/detail/shopify")
        ignored("https://acme.liaison.sh/detail/shopify/order")
        ignored("https://acme.liaison.sh/detail/Shop!fy/order/1")
        ignored("https://acme.liaison.sh/detail/shopify/order/%E0%A4%A")
        ignored("https://acme.liaison.sh/detail/shopify/order/..%2Fx")
        ignored("https://acme.liaison.sh/detail/shopify/order/a//b")
        ignored("https://acme.liaison.sh/detail/shopify/order/%3Cscript%3E")
        ignored("https://acme.liaison.sh/detail/tickets/ticket/a%2Fb")
    }

    @Test
    fun aLinkTakenBeforeTheAppIsReadyOpensOnceItIs() {
        val seen = mutableListOf<RouteResult>()
        val queue = DeepLinkQueue { seen += it }
        // Cold: the OS handed the links over while launching.
        queue.offer(Router.route("https://acme.liaison.sh/contacts/c-1", ctx))
        queue.offer(Router.routePush(mapOf("deepLink" to "liaison://attention/kernel/client_action/a-1"), ctx))
        assertEquals(emptyList(), seen)
        queue.markAppReady()
        // Warm: straight through.
        queue.offer(Router.route("https://acme.liaison.sh/contacts/companies/co-1", ctx))
        queue.offer(Router.route("https://acme.liaison.sh/detail/shopify/order/7", ctx))
        assertEquals(
            listOf(Destination.Contact("c-1"), Destination.ClientAction("a-1"), Destination.Company("co-1"), Destination.Detail("shopify", "order", "7")),
            seen.map { (it as RouteResult.Open).destination },
        )
    }
}
