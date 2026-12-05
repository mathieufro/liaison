// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.contacts

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.json

/** "Add to group" on a contact's page (web AddToGroupMenu): a tick leaves the group, any other row joins it. */
class ContactGroupsTest {
    @Test
    fun aTickedGroupIsLeftAndAnyOtherJoined() = runTest {
        val server = FakeServer { _ -> json("""{"data":{"changed":1,"unchanged":0,"groupId":"g1","groupName":"Dealers","notFound":[]}}""") }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val client = ContactGroupsClient(api)
        assertEquals(1L, client.toggle(listOf("c1"), "g1", isMember = true).changed)
        assertEquals("/api/contacts/groups/g1/members/remove", server.seen.last().path)
        assertEquals("c1", server.seen.last().json["contactIds"]!!.jsonArray.single().jsonPrimitive.content)
        client.toggle(listOf("c1"), "g1", isMember = false)
        assertEquals("/api/contacts/groups/g1/members", server.seen.last().path)
    }
}
