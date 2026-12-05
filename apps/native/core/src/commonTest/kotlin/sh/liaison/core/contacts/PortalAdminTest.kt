// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.contacts

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.json

/** A company page's Client portal controls (web CompanyPortalSection), each answered with the web's line. */
class PortalAdminTest {
    @Test
    fun eachActUsesItsRouteAndSaysWhatTheServerDid() = runTest {
        val server = FakeServer { s ->
            when {
                s.path.endsWith("/sign-in") && s.data.method.value == "GET" -> json("""{"data":{"company":"co1","required":false}}""")
                s.path.endsWith("/sign-in") -> json("""{"data":{"company":"co1","required":true}}""")
                s.path.endsWith("/invite") -> json("""{"data":{"company":"co1","contactId":"c9","name":"Mia Rossi","email":"mia@halden.example","mailed":true,"userId":"u9"}}""")
                s.path.endsWith("/totp-reset") -> json("""{"data":{"reset":true,"userId":"u1"}}""")
                s.path.endsWith("/remove") -> json("""{"data":{"cancelledLinks":0,"userId":"u1"}}""")
                s.path.endsWith("/end") -> json("""{"data":{"alreadyEnded":false,"company":"co1","signedOut":2,"cancelledLinks":1,"closedShares":3}}""")
                s.path.endsWith("/restore") -> json("""{"data":{"company":"co1","people":2}}""")
                else -> json("""{"error":{"message":"no"}}""", io.ktor.http.HttpStatusCode.InternalServerError)
            }
        }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val portal = PortalAdminClient(api)
        assertEquals(false, portal.signInRequired("co1"))
        val required = portal.setRequireTotp("co1", true)
        assertEquals("portal.staff.totpRequired", required.key)
        assertEquals(true, server.seen.last().json["requireTotp"]!!.jsonPrimitive.boolean)
        val invited = portal.invite("co1", " Mia Rossi ", "mia@halden.example ")
        assertEquals("Mia Rossi was invited at mia@halden.example.", invited.fill("{{name}} was invited at {{email}}."))
        assertEquals("Mia Rossi", server.seen.last().json["name"]!!.jsonPrimitive.content)
        portal.resetTotp("co1", "u1", "Ada")
        assertEquals("/api/contacts/companies/co1/portal/people/u1/totp-reset", server.seen.last().path)
        assertEquals("portal.staff.removed", portal.remove("co1", "u1", "Ada").key)
        val ended = portal.end("co1", "  ")
        assertEquals(mapOf("people" to "2", "links" to "1", "shares" to "3"), ended.values)
        assertNull(server.seen.last().json["reason"], "a blank reason is not sent")
        assertEquals(mapOf("people" to "2"), portal.restore("co1").values)
    }
}
