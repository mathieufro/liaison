// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.connections

import io.ktor.http.HttpStatusCode
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.error
import sh.liaison.core.api.json
import sh.liaison.core.cache.JvmCacheDriverFactory
import sh.liaison.core.cache.LiaisonCache
import sh.liaison.core.contract.ListMcpManagerConnectionsDataItemOwnershipScope
import sh.liaison.core.server.ServerOrigin
import sh.liaison.core.server.SessionScope

/**
 * Checklist 14: a secret the person types (an AI key, an MCP token and header value, a
 * connection password, an OAuth client secret) reaches the server's request body and nothing
 * else: not a log line, not an outcome or error, not a printed state, not the offline cache.
 */
class ConnectionsSecretsTest {
    private val driver = JvmCacheDriverFactory().create()
    private val cache = LiaisonCache(driver, now = { 1_000L }, maxAgeMillis = 60_000)
    private val scope = SessionScope(ServerOrigin.parse("https://liaison.example.com")!!, "o1", "u1")

    @AfterTest
    fun close() = driver.close()

    private val secrets = listOf("sk-ant-SECRET-1", "tok-SECRET-2", "hdr-SECRET-3", "pw-SECRET-4", "cs-SECRET-5")

    @Test
    fun aTypedSecretReachesTheRequestBodyOnly() = runTest {
        val server = FakeServer { seen ->
            when {
                seen.path == "/api/settings/ai/keys" -> error(HttpStatusCode.BadRequest, "invalid_key", "The provider refused this key")
                seen.path == "/api/mcp-manager/connections" -> json("""{"id":"m1"}""")
                seen.path.endsWith("/test") -> json("""{"ok":false,"durationMs":1,"error":{"code":"x","message":"Unauthorized"}}""", HttpStatusCode.ServiceUnavailable)
                seen.path.endsWith("/credentials") -> error(HttpStatusCode.BadRequest, "bad", "Those credentials did not work")
                seen.path.endsWith("/oauth-client") -> json("""{"data":{"clientId":"c","configured":true,"created":true,"reconnectToMove":0}}""")
                seen.path.endsWith("/authorize") -> json("""{"data":{"redirectUrl":"https://p.example.com/a"}}""")
                else -> json("""{"data":{"ok":true}}""")
            }
        }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val c = ConnectionsClient(api)
        val outcomes = mutableListOf<Any>()
        outcomes += c.saveKey("anthropic", SecretText(secrets[0]), "k1")
        val draft = McpAddDraft("https://mcp.example.com/mcp", ConnectionsFixtures.probe("bearer"), token = SecretText(secrets[1]), headers = listOf(HeaderDraft("X-Key", SecretText(secrets[2]))))
        outcomes += draft
        outcomes += c.add(draft, ListMcpManagerConnectionsDataItemOwnershipScope.PERSONAL, "k2")
        val form = ConnectForm("gitlab", ConnectionsFixtures.connection("credentials", ConnectionsFixtures.TOKEN_FIELDS))
        outcomes += c.connectWithCredentials(form, false, "", mapOf("baseUrl" to "https://g.example.com"), mapOf("token" to SecretText(secrets[3])))
        outcomes += c.connectWithOAuth(ConnectForm("gitlab", ConnectionsFixtures.connection("oauth2")), false, emptyMap(), "cid", SecretText(secrets[4]))

        // Each secret went to the server in a body.
        val bodies = server.seen.joinToString("\n") { it.body }
        for (s in secrets) assertTrue(s in bodies, "$s was never sent")
        // ... and nowhere else.
        val logs = server.logger.lines.value.joinToString("\n") { it.message }
        val printed = outcomes.joinToString("\n") { it.toString() }
        val urls = server.seen.joinToString("\n") { it.data.url.toString() + it.data.headers.entries() }
        for (s in secrets) {
            assertFalse(s in logs, "$s reached a log line")
            assertFalse(s in printed, "$s reached a printed outcome or draft")
            assertFalse(s in urls, "$s reached a URL or header")
        }
        assertEquals(SecretText.MASK, SecretText(secrets[0]).toString())
    }

    @Test
    fun theOfflineCacheHoldsOnlyWhatTheServerAnsweredAndThatIsMasked() {
        val store = ConnectionsCache(cache, scope)
        store.putAiModels(ConnectionsFixtures.aiModels())
        store.putServers("personal", listOf(kotlinx.serialization.json.Json { ignoreUnknownKeys = true }.decodeFromString(
            sh.liaison.core.contract.ListMcpManagerConnectionsDataItem.serializer(),
            ConnectionsFixtures.server("m1", "Linear", "personal", "connected"),
        )))
        val rows = listOf("conn:ai-models", "conn:mcp-servers:personal").mapNotNull { cache.snapshot(scope, it)?.value }
        assertEquals(2, rows.size)
        val all = rows.joinToString("\n")
        assertTrue("…abcd" in all)
        assertTrue("X-Team" in all)
        for (s in secrets) assertFalse(s in all)
        assertEquals("Claude Y", store.aiModels()!!.value.models.first().displayName)
    }
}
