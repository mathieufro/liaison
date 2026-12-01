// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.routing

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import sh.liaison.core.routing.Destination.ClientAction
import sh.liaison.core.routing.Destination.CompaniesList
import sh.liaison.core.routing.Destination.Company
import sh.liaison.core.routing.Destination.Contact
import sh.liaison.core.routing.Destination.ContactsList
import sh.liaison.core.routing.Destination.Detail
import sh.liaison.core.routing.Destination.Home
import sh.liaison.core.routing.Destination.Work
import sh.liaison.core.server.ServerOrigin

/** P4 T4.5: contacts, companies, Read and sign and the detail destination (S18). */
class ContactsRouterTest {
    private val current = ServerOrigin.parse("https://acme.liaison.sh")!!
    private val ctx = RouterContext(current, setOf(current))

    private fun opened(link: String): RouteResult.Open = assertIs<RouteResult.Open>(Router.route(link, ctx), link)

    private fun ignored(link: String) = assertEquals(RouteResult.Ignored, Router.route(link, ctx), link)

    @Test
    fun contactsAndCompaniesOpenWithTheirListsBehind() {
        for ((link, stack) in listOf(
            "https://acme.liaison.sh/contacts" to listOf(Work, ContactsList),
            "https://acme.liaison.sh/contacts/c-1" to listOf(Work, ContactsList, Contact("c-1")),
            "https://acme.liaison.sh/contacts/companies" to listOf(Work, ContactsList, CompaniesList),
            "https://acme.liaison.sh/contacts/companies/co-1" to listOf(Work, ContactsList, CompaniesList, Company("co-1")),
            "liaison://attention/kernel/contact/c-1" to listOf(Work, ContactsList, Contact("c-1")),
            "liaison://attention/kernel/company/co-1" to listOf(Work, ContactsList, CompaniesList, Company("co-1")),
        )) {
            assertEquals(stack, opened(link).backStack, link)
        }
    }

    @Test
    fun readAndSignOpensOverHome() {
        assertEquals(listOf(Home, ClientAction("ca-1")), opened("https://acme.liaison.sh/sign/ca-1").backStack)
        assertEquals(listOf(Home, ClientAction("ca-1")), opened("liaison://attention/kernel/client_action/ca-1").backStack)
    }

    @Test
    fun aContactAttentionWithADiscussionFocusStaysAnAttentionEntity() {
        val open = opened("liaison://attention/kernel/contact/c-1?thread=t-1&message=m-1")
        assertIs<Destination.AttentionEntity>(open.destination)
    }

    @Test
    fun detailLinksDecodeTheIdOnceAndSplitARefund() {
        val gid = "gid://shopify/Order/42"
        val encoded = "gid%3A%2F%2Fshopify%2FOrder%2F42"
        assertEquals(Detail("shopify", "order", gid), opened("https://acme.liaison.sh/detail/shopify/order/$encoded").destination)
        assertEquals(
            Detail("shopify", "refund", "gid://shopify/Refund/7", orderId = gid),
            opened("https://acme.liaison.sh/detail/shopify/refund/$encoded:gid%3A%2F%2Fshopify%2FRefund%2F7").destination,
        )
        assertEquals(listOf(Home, Detail("kernel", "contact", "c-1")), opened("https://acme.liaison.sh/detail/kernel/contact/c-1").backStack)
    }

    @Test
    fun malformedLinksAreRefused() {
        for (link in listOf(
            "https://acme.liaison.sh/contacts/c-1/extra",
            "https://acme.liaison.sh/contacts/companies/co-1/x",
            "https://acme.liaison.sh/contacts/a%2Fb",
            "https://acme.liaison.sh/contacts?q=x",
            "https://acme.liaison.sh/sign",
            "https://acme.liaison.sh/sign/a/b",
            "https://acme.liaison.sh/sign/a%2Fb",
            "https://acme.liaison.sh/detail",
            "https://acme.liaison.sh/detail/shopify/order",
            "https://acme.liaison.sh/detail/shopify/order/",
            "https://acme.liaison.sh/detail/shopify/order/a/b",
            "https://acme.liaison.sh/detail/Shop/order/1",
            "https://acme.liaison.sh/detail/shopify/order/%E0%A4%A",
            "https://acme.liaison.sh/detail/shopify/order/a%0Ab",
            "https://acme.liaison.sh/detail/shopify/order/a%20b",
            "https://acme.liaison.sh/detail/shopify/order/${"a".repeat(400)}",
        )) {
            ignored(link)
        }
    }
}
