// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.appsettings

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.json

class GoogleClientSectionTest {
    @Test
    fun theReadLinesFollowTheClientsSource() = runTest {
        var answer = """{"provider":"google","configured":true,"configurationSource":"org","clientIdHint":"...abc1234"}"""
        val server = FakeServer { json("""{"data":$answer}""") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val client = GoogleClientSectionClient(api)
        val own = client.load()
        assertEquals(GoogleClientSource.WORKSPACE, own.source)
        assertEquals("...abc1234", own.clientIdHint)
        assertTrue(own.removable)
        answer = """{"provider":"google","configured":true,"configurationSource":"deployment","clientIdHint":"...def5678"}"""
        val fallback = client.remove()
        assertEquals("DELETE", server.seen.last().data.method.value)
        assertEquals(GoogleClientSource.DEPLOYMENT, fallback.source)
        assertFalse(fallback.removable, "the server's default is not the workspace's to remove")
        answer = """{"provider":"google","configured":false,"configurationSource":null}"""
        val none = client.load()
        assertEquals("mail.setupRequired", none.sourceKey)
        assertNull(none.clientIdHint)
    }
}
