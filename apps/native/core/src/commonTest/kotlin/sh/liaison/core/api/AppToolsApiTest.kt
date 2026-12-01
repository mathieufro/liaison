// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.api

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.Routes

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class AppToolsApiTest {
    @Test
    fun aToolRunsOnItsOwnRouteWithParamsAndTheIdempotencyKey() = runTest {
        val server = FakeServer { json("""{"data":{"items":[]}}""") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val retryId = "00000000-0000-4000-8000-000000000001"
        val answer = api.runAppTool(
            Routes.appToolTicketsSearch,
            params = JsonObject(mapOf("query" to JsonPrimitive("refund"))),
            idempotencyKey = retryId,
        )
        assertIs<AppToolAnswer.Done>(answer)
        val seen = server.seen.single()
        assertEquals("/api/app-tools/tickets/search", seen.path)
        assertEquals(retryId, seen.header("Idempotency-Key"))
        val body = ContractJson.parseToJsonElement(seen.body).jsonObject
        assertEquals("refund", body["params"]!!.jsonObject["query"]!!.jsonPrimitive.content)
        assertNull(body["toolName"], "the route names the tool, never the body")
    }

    @Test
    fun aParkedCallIsBlocked() = runTest {
        val server = FakeServer { json("""{"data":{"blocked":{"approvalRequestId":"a1"}}}""") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val answer = api.runAppTool(Routes.appToolTicketsReply)
        assertIs<AppToolAnswer.Blocked>(answer)
        assertEquals("a1", answer.blocked.jsonObject["approvalRequestId"]!!.jsonPrimitive.content)
        assertNull(server.seen.single().header("Idempotency-Key"))
    }

    @Test
    fun onlyAppToolRoutesRunAsTools() = runTest {
        val server = FakeServer { json("""{"data":{}}""") }
        val api = server.api(this)
        assertFailsWith<IllegalArgumentException> { api.runAppTool(Routes.getClientPolicy) }
        assertEquals(0, server.seen.size)
    }

    @Test
    fun settingsReadAndWriteOnTheirScopePath() = runTest {
        val server = FakeServer { json("""{"data":{"values":{"signature.text":"Thanks"}}}""") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val read = api.getAppSettings("tickets", AppSettingsScope.USER)
        assertEquals("Thanks", read.values["signature.text"]!!.jsonPrimitive.content)
        assertEquals("/api/app-settings/tickets/user", server.seen.single().path)
    }
}
