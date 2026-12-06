// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.p4

import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.contract.ListContactAddressesDataItemSource
import sh.liaison.core.contract.WsServerFrameEventPayload
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.core.routing.Destination
import sh.liaison.core.sign.SignFlow
import sh.liaison.core.sign.SignState
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.contacts.CompanyDetailModel
import sh.liaison.mobile.contacts.ContactDetailModel
import sh.liaison.mobile.contacts.ContactsNotice
import sh.liaison.mobile.eventually
import sh.liaison.mobile.json
import sh.liaison.mobile.p4.ContactsFixtures.contactJson
import sh.liaison.mobile.p4.ContactsFixtures.contactsPage
import sh.liaison.mobile.signInWithPassword

/** Contacts, companies and Read and sign against the real core and a MockEngine server (server-shaped bodies). */
class ContactsModelsTest {
    private val worlds = mutableListOf<TestWorld>()

    @After
    fun tearDown() = worlds.forEach { it.close() }

    private fun signedIn(setup: (TestWorld) -> Unit = {}): Pair<TestWorld, WorkspaceModel> {
        val w = TestWorld().also { worlds += it }
        setup(w)
        w.signInWithPassword()
        return w to w.app.workspace.value!!
    }

    private fun contacts(n: IntRange) = n.map { contactJson("c$it", "Person $it", "p$it@example.com") }

    @Test
    fun theListIsPagedToTheEndNeverTruncated() {
        val pages = mutableListOf<String?>()
        val (w, ws) = signedIn { world ->
            world.server.routes["/api/contacts"] = { req ->
                val page = req.url.parameters["page"]
                pages += page
                when (page) {
                    "1" -> json(contactsPage(contacts(1..50), total = 120))
                    "2" -> json(contactsPage(contacts(51..100), total = 120, page = 2))
                    else -> json(contactsPage(contacts(101..120), total = 120, page = 3))
                }
            }
            world.server.ok("/api/contacts/groups", ContactsFixtures.GROUPS_JSON)
        }
        val model = ws.contacts
        w.onModel { model.open() }
        eventually(message = "first page") { model.list.value.items?.size == 50 }
        assertTrue(model.list.value.hasMore)
        w.onModel { model.loadMore() }
        eventually(message = "second page") { model.list.value.items?.size == 100 }
        w.onModel { model.loadMore() }
        eventually(message = "every row") { model.list.value.items?.size == 120 }
        assertFalse(model.list.value.hasMore)
        assertEquals(listOf("1", "2", "3"), pages)
    }

    @Test
    fun aFailedLoadIsNeverTheEmptyState() {
        val (w, ws) = signedIn { world -> world.server.fail("/api/contacts", HttpStatusCode.InternalServerError, "boom") }
        val model = ws.contacts
        w.onModel { model.open() }
        eventually(message = "failed") { model.list.value.failed }
        assertNull("no rows means not loaded, never 'No contacts yet'", model.list.value.items)
    }

    @Test
    fun searchAndAllSendersAskTheServerWithTheirFilter() {
        val queries = mutableListOf<String>()
        val (w, ws) = signedIn { world ->
            world.server.routes["/api/contacts"] = { req ->
                queries += "${req.url.parameters["query"]}|${req.url.parameters["mode"]}"
                json(contactsPage(emptyList(), total = 0))
            }
        }
        val model = ws.contacts
        w.onModel { model.open() }
        eventually { queries.isNotEmpty() }
        w.onModel { model.search("mia") }
        eventually(message = "search") { queries.contains("mia|null") }
        w.onModel { model.setAll(true) }
        eventually(message = "all senders") { queries.contains("mia|all") }
    }

    @Test
    fun aContactEventReloadsTheListKeepingItsPages() {
        var calls = 0
        val (w, ws) = signedIn { world ->
            world.server.routes["/api/contacts"] = { req ->
                calls++
                if (req.url.parameters["page"] == "1") json(contactsPage(contacts(1..50), total = 60)) else json(contactsPage(contacts(51..60), total = 60, page = 2))
            }
        }
        val model = ws.contacts
        w.onModel { model.open() }
        eventually { model.list.value.items?.size == 50 }
        w.onModel { model.loadMore() }
        eventually { model.list.value.items?.size == 60 }
        val before = calls
        w.onModel { ws.onRealtime(RealtimeEvent.Event(9, WsServerFrameEventPayload(action = "updated", app = "kernel", entity = "contact", entityId = "c3"))) }
        eventually(message = "reloaded both pages") { calls >= before + 2 }
        assertEquals(60, model.list.value.items?.size)
    }

    @Test
    fun writesAreRefusedOfflineAndNeverQueued() {
        val methods = mutableListOf<String>()
        val (w, ws) = signedIn { world ->
            world.server.routes["/api/contacts/c1"] = { req ->
                methods += req.method.value
                json("""{"data":${ContactsFixtures.detailJson("c1", "Mia Rossi", "mia@halden.example")}}""")
            }
        }
        val model = ws.contacts
        model.offline = true
        val notices = mutableListOf<ContactsNotice>()
        val detail = ContactDetailModel("c1", ws.connection, w.scope, Dispatchers.Unconfined, model::isOffline)
        w.onModel { detail.open() }
        eventually { detail.state.value.contact != null }
        val collect = w.scope.launch(Dispatchers.Unconfined) { detail.notices.collect { notices += it } }
        w.onModel { detail.delete() }
        eventually(message = "refused") { notices.contains(ContactsNotice.Offline) }
        assertFalse("no DELETE reached the server", methods.contains("DELETE"))
        assertFalse(detail.state.value.gone)
        model.offline = false
        w.onModel { detail.delete() }
        eventually(message = "deleted once online") { detail.state.value.gone }
        assertEquals(1, methods.count { it == "DELETE" })
        collect.cancel()
    }

    @Test
    fun verifyingAnAddressSendsWhatItWasCheckedAgainst() {
        val bodies = mutableListOf<String>()
        val (w, ws) = signedIn { world ->
            world.server.ok("/api/contacts/c1", """{"data":${ContactsFixtures.detailJson("c1", "Mia Rossi", "mia@halden.example")}}""")
            world.server.ok("/api/contacts/c1/addresses", ContactsFixtures.addressesJson(true, ContactsFixtures.addressJson("a1")))
            world.server.routes["/api/contacts/c1/addresses/a1/verify"] = { req ->
                bodies += world.server.bodyOf(req)
                json("""{"data":${ContactsFixtures.addressJson("a1", verified = true)}}""")
            }
        }
        val detail = ContactDetailModel("c1", ws.connection, w.scope, Dispatchers.Unconfined) { false }
        w.onModel { detail.open() }
        eventually { detail.state.value.addresses?.size == 1 }
        assertTrue(detail.state.value.canEditAddresses)
        w.onModel { detail.verifyAddress("a1", ListContactAddressesDataItemSource.PHONE_CALL, "Called the studio") }
        eventually(message = "verified") { detail.state.value.addresses?.single()?.verified == true }
        val sent = Json.parseToJsonElement(bodies.single()).jsonObject
        assertEquals("phone_call", sent["source"]!!.jsonPrimitive.content)
        assertEquals("Called the studio", sent["note"]!!.jsonPrimitive.content)
    }

    @Test
    fun aHiddenCompanyReadsNoAccessNeverAFailure() {
        val (w, ws) = signedIn { world -> world.server.fail("/api/contacts/companies/co9", HttpStatusCode.NotFound, "not_found") }
        val company = CompanyDetailModel("co9", ws.connection, w.scope, Dispatchers.Unconfined) { false }
        w.onModel { company.open(portalAdmin = false, portalLogs = false) }
        eventually(message = "no access") { company.state.value.noAccess }
        assertFalse(company.state.value.failed)
    }

    @Test
    fun thePortalPanelIsReadOnlyWithItsScope() {
        val (w, ws) = signedIn { world ->
            world.server.ok("/api/contacts/companies/co1", """{"data":${ContactsFixtures.companyJson("co1", "Halden Studio")}}""")
            world.server.ok("/api/contacts/c1", """{"data":${ContactsFixtures.detailJson("c1", "Mia Rossi", "mia@halden.example")}}""")
            world.server.ok("/api/contacts/companies/co1/activity", ContactsFixtures.ACTIVITY_JSON)
            world.server.ok("/api/contacts/companies/co1/portal/people", ContactsFixtures.PORTAL_PEOPLE_JSON)
        }
        val without = CompanyDetailModel("co1", ws.connection, w.scope, Dispatchers.Unconfined) { false }
        w.onModel { without.open(portalAdmin = false, portalLogs = false) }
        eventually { without.state.value.activity.items != null }
        assertNull(without.state.value.portal.people)
        assertFalse(w.server.seen.contains("/api/contacts/companies/co1/portal/people"))
        val with = CompanyDetailModel("co1", ws.connection, w.scope, Dispatchers.Unconfined) { false }
        w.onModel { with.open(portalAdmin = true, portalLogs = false) }
        eventually(message = "portal people") { with.state.value.portal.people?.size == 2 }
        assertEquals("Mia Rossi", with.state.value.mainContact?.name)
    }

    @Test
    fun aHomeRowOfAReadAndSignRequestOpensTheSigningScreen() {
        val row = Json.parseToJsonElement(
            """{"action":{"type":"open_entity","entityId":"ca1","tabType":"client_action"},"app":"kernel","entity":"client_action","entityId":"ca1","id":"h1","kind":"client_action","occurredAt":"2026-11-28T09:41:00Z","summary":"Sign the order form","urgency":0.6}""",
        )
        val item = sh.liaison.core.contract.ContractJson.decodeFromJsonElement(sh.liaison.core.contract.ListAttentionItemsDataItemsItem.serializer(), row)
        assertEquals(Destination.ClientAction("ca1"), WorkspaceModel.destinationOf(item))
    }

    @Test
    fun aHomeRowOfAnAccessRequestOpensTheApprovalsWhereItIsGranted() {
        val row = Json.parseToJsonElement(
            """{"action":{"type":"open_entity","entityId":"sr1","tabType":"scope_request"},"app":"kernel","entity":"scope_request","entityId":"sr1","id":"h2","kind":"scope_request","occurredAt":"2026-12-06T09:55:23Z","summary":"Personal agent requested access: tickets:categories:admin","urgency":60}""",
        )
        val item = sh.liaison.core.contract.ContractJson.decodeFromJsonElement(sh.liaison.core.contract.ListAttentionItemsDataItemsItem.serializer(), row)
        assertEquals(Destination.ApprovalsList, WorkspaceModel.destinationOf(item))
    }

    @Test
    fun readAndSignSendsTheTokenInTheBodyAndTheSessionOnlyWhereItIsAsked() {
        val auth = mutableMapOf<String, String?>()
        val bodies = mutableMapOf<String, String>()
        val (w, ws) = signedIn { world ->
            world.server.ok("/api/client-actions/ca1/my-link", """{"data":{"token":"link-token-for-tests"}}""")
            fun step(name: String, status: HttpStatusCode, body: String) {
                world.server.routes["/api/public/client-actions/$name"] = { req ->
                    auth[name] = req.headers["Authorization"]
                    bodies[name] = world.server.bodyOf(req)
                    json(body, status)
                }
            }
            step("open", HttpStatusCode.OK, """{"state":"open","kind":"sign","sender":{"name":"Ada","org":"Acme"},"title":"Order form","ref":"abcd1234","valid_until":"2026-12-01T10:00:00.000Z","summary":[],"invited_email_masked":"m***@example.com","phrase":null,"steps":["read","identity","sign"]}""")
            step("document", HttpStatusCode.OK, """{"format":"pages","content":[{"n":1,"sha256":"a","text":null}],"pages_sha256":"c"}""")
            step("seen", HttpStatusCode.NoContent, "")
            step("code", HttpStatusCode.Accepted, """{"sent_to":"m***@example.com","next_at":"2026-12-01T10:01:00.000Z"}""")
            step("verify", HttpStatusCode.OK, """{"proof":"p1","words":"I sign the order form","words_key":"k"}""")
            step("decide", HttpStatusCode.OK, """{"state":"signed","copy_to":"m***@example.com"}""")
        }
        val api = ws.connection.api
        val flow = SignFlow("ca1", { api.getMyClientActionLink(it).token }, { r, b -> api.clientActionStep(r, b) }, { true }, "en")
        w.onModel { kotlinx.coroutines.runBlocking { flow.start(); flow.reachedEnd(); flow.continueToIdentity(); flow.verify("123456", "Mia Rossi", null); flow.decide(false, "Mia Rossi", null, null) } }
        assertEquals(SignState.Done("signed", "m***@example.com", "Ada"), flow.state.value)
        assertNull("the outside steps take no session", auth["open"])
        assertNull(auth["code"])
        assertTrue("verify carries the member's session", auth["verify"]?.startsWith("Bearer ") == true)
        assertTrue("decide carries the member's session", auth["decide"]?.startsWith("Bearer ") == true)
        assertTrue(bodies.values.all { it.contains("\"t\":\"link-token-for-tests\"") })
        assertFalse("the token is never in a path", w.server.seen.any { it.contains("link-token") })
    }
}

