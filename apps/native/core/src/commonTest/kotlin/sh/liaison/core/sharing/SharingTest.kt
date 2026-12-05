// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.sharing

import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.error
import sh.liaison.core.api.json

/** The share sheet's model and its routes (web `ShareDialog` and its callers). */
class SharingTest {
    private val loaded = ShareState(OrgAccess.NONE, null, listOf(UserShare("u1", ShareRole.VIEWER)), emptyList(), canManage = true)

    @Test
    fun editsAndTheWholeSharingToSave() {
        val d = ShareDraft(loaded)
            .addPerson("u2")
            .setPersonRole("u2", ShareRole.EDITOR)
            .addRole("r1")
            .removePerson("u1")
            .setGeneral(ShareOptions.of(ShareResource.KNOWLEDGE_DOCUMENT).first { it.key == "clevel" })
        assertTrue(d.changed)
        assertEquals(listOf(UserShare("u2", ShareRole.EDITOR)), d.current.users)
        assertEquals(listOf(RoleShare("r1", ShareRole.VIEWER)), d.current.roles)
        assertEquals(OrgAccess.VIEWER, d.current.orgAccess)
        assertEquals("clevel", d.current.variant)
        assertEquals("clevel", d.selected(ShareOptions.of(ShareResource.KNOWLEDGE_DOCUMENT))!!.key)
        // Adding someone already there changes nothing.
        assertEquals(d, d.addPerson("u2"))
    }

    @Test
    fun aPersonWhoMayNotManageChangesNothing() {
        val d = ShareDraft(loaded.copy(canManage = false))
        assertSame(d, d.addPerson("u2"))
        assertSame(d, d.removePerson("u1"))
        assertSame(d, d.setGeneral(ShareOptions.of(ShareResource.DASHBOARD)[2]))
        assertFalse(d.changed)
    }

    @Test
    fun thePickersOfferOnlyWhoIsNotThereYet() {
        val members = listOf(ShareMember("u1", "Amina Cherif", "amina@x.example"), ShareMember("u2", "Lucas Pereira", "lucas@x.example"), ShareMember("me", "Me", "me@x.example"))
        val d = ShareDraft(loaded)
        assertEquals(listOf("u2"), d.availableMembers(members, "", "me").map { it.userId })
        assertEquals(emptyList(), d.availableMembers(members, "amina", "me").map { it.userId })
        assertEquals(listOf("u2"), d.availableMembers(members, "LUCAS@", "me").map { it.userId })
        val roles = listOf(ShareRoleTarget("r1", "Support", 3), ShareRoleTarget("r2", "Sales", 2))
        assertEquals(listOf("r2"), d.addRole("r1").availableRoles(roles, "").map { it.roleId })
        assertEquals("Amina Cherif", ShareDraft.personName(UserShare("u1", ShareRole.VIEWER), members))
        assertEquals("From sharing", ShareDraft.personName(UserShare("u9", ShareRole.VIEWER, "From sharing"), members))
        assertNull(ShareDraft.personName(UserShare("u9", ShareRole.VIEWER), members))
    }

    @Test
    fun eachResourceHasItsOwnOptions() {
        assertEquals(listOf("none", "viewer", "editor", "clevel"), ShareOptions.of(ShareResource.KNOWLEDGE_DOCUMENT).map { it.key })
        assertEquals("kernel.dashboards.sharing.orgView", ShareOptions.of(ShareResource.DASHBOARD)[1].label)
        assertEquals("kernel.dashboards.tables.access.none", ShareOptions.of(ShareResource.DASHBOARD_TABLE)[0].label)
        // An unknown variant matches no option (nothing is shown as picked by mistake).
        assertNull(ShareDraft(loaded.copy(orgAccess = OrgAccess.VIEWER, variant = "board")).selected(ShareOptions.of(ShareResource.KNOWLEDGE_DOCUMENT)))
    }

    @Test
    fun knowledgeLoadsAndSavesTheWholeSharing() = runTest {
        val server = FakeServer { s ->
            when {
                s.data.method == HttpMethod.Put -> json("""{"data":{"orgAccess":"viewer","editScope":"clevel","shares":[{"userId":"u2","role":"editor"}],"roleShares":[]}}""")
                s.path.endsWith("/sharing") -> json("""{"data":{"orgAccess":"none","shares":[{"userId":"u1","role":"viewer"}],"roleShares":[{"roleId":"r1","role":"editor"}]}}""")
                s.path.endsWith("/members") -> json("""{"data":[{"userId":"u1","name":"Amina","email":"a@x.example"}]}""")
                else -> json("""{"data":[{"roleId":"r1","name":"Support","memberCount":3}]}""")
            }
        }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val client = SharingClient(api)
        val state = client.load(ShareResource.KNOWLEDGE_DOCUMENT, "d1")
        assertEquals(listOf(UserShare("u1", ShareRole.VIEWER)), state.users)
        assertEquals(listOf(RoleShare("r1", ShareRole.EDITOR)), state.roles)
        assertTrue(state.canManage)
        val draft = ShareDraft(state).addPerson("u2").setGeneral(ShareOptions.of(ShareResource.KNOWLEDGE_DOCUMENT)[3])
        client.save(ShareResource.KNOWLEDGE_DOCUMENT, "d1", draft.current)
        val put = server.seen.first { it.data.method == HttpMethod.Put }
        assertEquals("/api/knowledge/documents/d1/sharing", put.path)
        assertEquals("viewer", put.json["orgAccess"]!!.jsonPrimitive.content)
        assertEquals("clevel", put.json["editScope"]!!.jsonPrimitive.content)
        assertEquals(listOf("u1", "u2"), put.json["shares"]!!.jsonArray.map { it.jsonObject["userId"]!!.jsonPrimitive.content })
        assertEquals("r1", put.json["roleShares"]!!.jsonArray.single().jsonObject["roleId"]!!.jsonPrimitive.content)
        assertEquals("/api/knowledge/members", server.seen.size.let { client.members(ShareResource.KNOWLEDGE_DOCUMENT); server.seen.last().path })
        assertEquals("Support", client.roles(ShareResource.KNOWLEDGE_DOCUMENT).single().name)
    }

    @Test
    fun dashboardsCarryNamesOwnerAndCanManage() = runTest {
        val server = FakeServer { s ->
            if (s.path.endsWith("/members")) json("""{"data":[]}""")
            else json("""{"data":{"canManage":false,"dimensions":[],"orgAccess":"editor","ownerName":"Elodie","ownerUserId":"o1","roles":[{"roleId":"r1","name":"Sales","role":"viewer"}],"users":[{"userId":"u1","name":"Amina","role":"editor"}]}}""")
        }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val state = SharingClient(api).load(ShareResource.DASHBOARD_TABLE, "t1")
        assertEquals("/api/dashboards/tables/t1/sharing", server.seen.last().path)
        assertFalse(state.canManage)
        assertEquals("Elodie", state.ownerName)
        assertEquals("Amina", state.users.single().name)
        assertEquals(OrgAccess.EDITOR, state.orgAccess)
        SharingClient(api).members(ShareResource.DASHBOARD)
        assertEquals("/api/sharing/members", server.seen.last().path)
    }

    @Test
    fun aRefusedLoadIsForbidden() = runTest {
        val server = FakeServer { error(HttpStatusCode.Forbidden, "FORBIDDEN") }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val e = runCatching { SharingClient(api).load(ShareResource.DASHBOARD, "x") }.exceptionOrNull()!!
        assertTrue(SharingClient.isForbidden(e))
    }

    @Test
    fun contactsKeepTheirMailboxGrantsAndNameTheMailbox() = runTest {
        val server = FakeServer { s ->
            when {
                s.data.method == HttpMethod.Put -> json("""{"data":{"canManage":true,"dimensions":[],"orgAccess":"viewer","roles":[],"users":[]}}""")
                s.path == "/api/mail/accounts" -> json("""{"data":[{"id":"m1","emailAddress":"support@x.example","displayName":"Support","allowedImageSenderDomains":[],"messagesSynced":0,"ownerType":"org","provider":"imap","syncStatus":"idle","unreadCount":0}]}""")
                else -> json("""{"data":{"canManage":true,"dimensions":[{"key":"mail:inbox","value":"m1","role":"viewer"},{"key":"mail:inbox","value":"m9","role":"viewer"}],"orgAccess":"none","ownerUserId":"me","roles":[],"users":[{"userId":"u1","role":"editor"}]}}""")
            }
        }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val client = SharingClient(api)
        val state = client.load(ShareResource.CONTACT, "c1")
        assertEquals("me", state.ownerUserId)
        assertEquals(DimensionLabel.Mailbox("Support"), ShareDraft.dimensionLabel(ShareResource.CONTACT, state.dimensions[0]))
        assertEquals(DimensionLabel.SharedMailbox, ShareDraft.dimensionLabel(ShareResource.CONTACT, state.dimensions[1]))
        assertEquals(DimensionLabel.Raw("mail:inbox = m1"), ShareDraft.dimensionLabel(ShareResource.COMPANY, state.dimensions[0]))
        assertEquals(listOf("contacts.sharing.private", "contacts.sharing.orgView", "contacts.sharing.orgEdit"), ShareOptions.of(ShareResource.CONTACT).map { it.label })
        val draft = ShareDraft(state).removeDimension("mail:inbox", "m9").setGeneral(ShareOptions.of(ShareResource.CONTACT)[1])
        client.save(ShareResource.CONTACT, "c1", draft.current)
        val put = server.seen.first { it.data.method == HttpMethod.Put }
        assertEquals("/api/contacts/c1/sharing", put.path)
        assertEquals("viewer", put.json["orgAccess"]!!.jsonPrimitive.content)
        assertEquals(listOf("m1"), put.json["dimensions"]!!.jsonArray.map { it.jsonObject["value"]!!.jsonPrimitive.content })
        assertEquals("editor", put.json["users"]!!.jsonArray.single().jsonObject["role"]!!.jsonPrimitive.content)
    }

    @Test
    fun companiesUseTheirOwnRoutes() = runTest {
        val server = FakeServer { s ->
            if (s.data.method == HttpMethod.Put) json("""{"data":{"canManage":false,"dimensions":[],"orgAccess":"none","roles":[],"users":[]}}""")
            else json("""{"data":{"canManage":false,"createdBy":"o1","dimensions":[],"orgAccess":"editor","roles":[{"roleId":"r1","role":"viewer"}],"users":[]}}""")
        }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val state = SharingClient(api).load(ShareResource.COMPANY, "k1")
        assertEquals("/api/contacts/companies/k1/sharing", server.seen.last().path)
        assertFalse(state.canManage)
        assertEquals(OrgAccess.EDITOR, state.orgAccess)
        assertEquals("o1", state.ownerUserId)
        SharingClient(api).save(ShareResource.COMPANY, "k1", state)
        assertEquals(HttpMethod.Put, server.seen.first { it.path == "/api/contacts/companies/k1/sharing" && it.data.method == HttpMethod.Put }.data.method)
    }
}
