// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.connections

import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.error
import sh.liaison.core.api.json
import sh.liaison.core.api.noContent
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetHistorySettingsData
import sh.liaison.core.contract.ListMcpManagerConnectionsDataItem
import sh.liaison.core.contract.ListMcpManagerConnectionsDataItemOwnershipScope
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.RouteResult
import sh.liaison.core.routing.Router
import sh.liaison.core.routing.RouterContext
import sh.liaison.core.server.ServerOrigin

/** Connections and AI core: sections, links, computers, MCP clients and servers, connectors, OAuth handoff, AI models. */
class ConnectionsCoreTest {
    private suspend fun FakeServer.client(scope: kotlinx.coroutines.test.TestScope): ConnectionsClient =
        ConnectionsClient(api(scope).also { it.auth.saveSession("A0", "R0") })

    // ---- sections and links --------------------------------------------------------------

    @Test
    fun aiSectionsNeedTheOrgAdminScopeAndConnectorsShowWithACardOrForAnAdmin() {
        assertEquals(listOf(ConnectionsSection.COMPUTERS, ConnectionsSection.CONNECTED_TOOLS), ConnectionsSection.visible(listOf("tickets:read"), false))
        assertEquals(
            listOf(ConnectionsSection.COMPUTERS, ConnectionsSection.CONNECTED_TOOLS, ConnectionsSection.CONNECTORS),
            ConnectionsSection.visible(emptyList(), true),
        )
        assertEquals(ConnectionsSection.entries, ConnectionsSection.visible(listOf("kernel:org"), false))
        assertTrue(ConnectionsRights(listOf("mcp_manager")).personalMcp)
        assertFalse(ConnectionsRights(listOf("tickets")).personalMcp)
        assertTrue(ConnectionsRights(listOf("gitlab:accounts:admin")).orgAccounts("gitlab"))
    }

    private val ctx = RouterContext(ServerOrigin.parse("https://acme.liaison.sh")!!)

    private fun open(link: String) = assertIs<RouteResult.Open>(Router.route(link, ctx), link)

    @Test
    fun everyConnectionsLinkOpensItsSectionAboveSettingsAndNodesLandOnComputers() {
        val base = "https://acme.liaison.sh/settings"
        assertEquals(Destination.ConnectionSettings("computers"), open("$base/computers").destination)
        val one = open("$base/computers/n-1")
        assertEquals(Destination.ConnectionSettings("computers", "n-1"), one.destination)
        assertEquals(listOf(Destination.Settings, Destination.ConnectionSettings("computers"), one.destination), one.backStack)
        assertEquals(Destination.ConnectionSettings("computers"), open("$base/nodes").destination)
        assertEquals(Destination.ConnectionSettings("computers"), open("$base/nodes?node=n1&folder=f").destination)
        assertEquals(Destination.ConnectionSettings("connected-tools"), open("$base/connected-tools").destination)
        assertEquals(Destination.ConnectionSettings("connectors"), open("$base/connectors").destination)
        assertEquals(Destination.ConnectionSettings("connectors", "gitlab"), open("$base/connectors?open=gitlab").destination)
        assertEquals(Destination.ConnectionSettings("connectors", "mcp:m1"), open("$base/connectors/mcp/m1").destination)
        assertEquals(Destination.ConnectionSettings("ai-models"), open("$base/ai-models").destination)
        assertEquals(listOf(Destination.Settings, Destination.ConnectionSettings("agent-behavior")), open("$base/ai/agent-behavior").backStack)
        for (bad in listOf("connectors?open=Bad_App", "connectors?open=a&x=1", "connectors?x=1", "ai-models?x=1", "computers/a/b", "ai/other")) {
            assertEquals(RouteResult.Ignored, Router.route("$base/$bad", ctx), bad)
        }
    }

    // ---- computers -----------------------------------------------------------------------

    @Test
    fun computersCountSessionsToTheLastPageAndNameTheirAgents() = runTest {
        val server = FakeServer { seen ->
            when (seen.path) {
                "/api/nodes/me" -> json(
                    ConnectionsFixtures.nodes(
                        ConnectionsFixtures.node("n1", "Studio", true, null, folders = listOf("web", "Api"), pins = listOf("a2", "a1", "gone")),
                        ConnectionsFixtures.node("n2", "Laptop", false, "2026-12-01T09:00:00Z", running = 2),
                        ConnectionsFixtures.node("n3", "Old", false, null),
                    ),
                )
                "/api/me/node-sessions" -> {
                    val group = seen.data.url.parameters["group"]
                    val cursor = seen.data.url.parameters["cursor"]
                    when {
                        group == "running" && cursor == null -> json(ConnectionsFixtures.sessions(listOf(ConnectionsFixtures.session("s1", "n1")), "c2"))
                        group == "running" -> json(ConnectionsFixtures.sessions(listOf(ConnectionsFixtures.session("s2", "n1"), ConnectionsFixtures.session("s3", null)), null))
                        else -> json(ConnectionsFixtures.sessions(listOf(ConnectionsFixtures.session("s4", "n2")), null))
                    }
                }
                "/api/agents" -> json(ConnectionsFixtures.AGENTS)
                else -> error(HttpStatusCode.NotFound, null)
            }
        }
        val rows = server.client(this).computers()
        val studio = rows.first { it.id == "n1" }
        assertEquals(Presence.Online, studio.presence)
        assertEquals(2, studio.running)
        assertEquals(0, studio.waiting)
        assertEquals(listOf("Api", "web"), studio.folders)
        assertEquals(listOf("Finance", "Support"), studio.agents.map { it.name })
        val laptop = rows.first { it.id == "n2" }
        assertEquals(Presence.LastSeen("2026-12-01T09:00:00Z"), laptop.presence)
        assertEquals(0, laptop.running)
        assertEquals(1, laptop.waiting)
        assertEquals(Presence.Never, rows.first { it.id == "n3" }.presence)
    }

    @Test
    fun removingAComputerAlreadyGoneIsDoneAndARefusalKeepsTheServerWords() = runTest {
        val server = FakeServer { seen ->
            if (seen.path.endsWith("/n1")) error(HttpStatusCode.NotFound, "NOT_FOUND") else error(HttpStatusCode.Conflict, "busy", "A session is running")
        }
        val c = server.client(this)
        assertEquals(RemoveOutcome.Removed, c.removeComputer("n1"))
        assertEquals(RemoveOutcome.Refused("A session is running"), c.removeComputer("n2"))
        assertEquals("DELETE", server.seen.first().data.method.value)
    }

    // ---- MCP clients ---------------------------------------------------------------------

    @Test
    fun theSnippetsPointAtTheServersMcpAddress() {
        val s = ConnectSnippets.of("https://acme.liaison.sh/")
        assertEquals("https://acme.liaison.sh/mcp", s.serverUrl)
        assertEquals("claude mcp add --transport http liaison https://acme.liaison.sh/mcp", s.claudeCode)
        val parsed = kotlinx.serialization.json.Json.parseToJsonElement(s.claudeDesktop).jsonObject
        assertEquals("https://acme.liaison.sh/mcp", parsed["mcpServers"]!!.jsonObject["liaison"]!!.jsonObject["url"]!!.jsonPrimitive.content)
    }

    // ---- MCP servers ---------------------------------------------------------------------

    @Test
    fun namesAndHandlesComeFromTheHost() {
        assertEquals("Example", McpNames.suggested("https://mcp.example.com/mcp"))
        assertEquals("Linear", McpNames.suggested("https://api.linear.app/sse"))
        assertEquals("10.0.0.2", McpNames.suggested("http://10.0.0.2:8080/mcp"))
        assertEquals("my-jira-server", McpNames.slug("My Jira  Server!"))
        assertEquals("my-jira-server-3", McpNames.slug("My Jira Server", 2))
        assertEquals("mcp-server", McpNames.slug("***"))
        assertEquals(32, McpNames.slug("x".repeat(60), 5).length)
        assertTrue(McpNames.isUrl("https://mcp.example.com/mcp"))
        assertFalse(McpNames.isUrl("mcp.example.com"))
    }

    @Test
    fun aTokenServerWhoseFirstTestFailsIsRemovedAndASlugConflictTakesTheNextHandle() = runTest {
        var creates = 0
        val server = FakeServer { seen ->
            when {
                seen.path == "/api/mcp-manager/connections" && seen.data.method.value == "POST" -> {
                    creates++
                    if (creates == 1) error(HttpStatusCode.Conflict, "slug_conflict") else json("""{"id":"m9"}""")
                }
                seen.path.endsWith("/test") -> json("""{"ok":false,"durationMs":12,"error":{"code":"unauthorized","message":"401 from the server"}}""", HttpStatusCode.ServiceUnavailable)
                seen.data.method.value == "DELETE" -> json("""{"data":{"ok":true}}""")
                else -> error(HttpStatusCode.NotFound, null)
            }
        }
        val draft = McpAddDraft("https://mcp.example.com/mcp", ConnectionsFixtures.probe("bearer"), token = SecretText(" tok-123 "), headers = listOf(HeaderDraft("X-Team", SecretText("blue"))))
        assertNull(draft.problem())
        val out = server.client(this).add(draft, ListMcpManagerConnectionsDataItemOwnershipScope.PERSONAL, "k1")
        assertEquals(McpAddOutcome.Failed("401 from the server"), out)
        val posts = server.seen("/api/mcp-manager/connections").filter { it.data.method.value == "POST" }
        assertEquals(listOf("example", "example-2"), posts.map { it.bodyString("slug") })
        assertEquals("tok-123", posts.last().bodyString("bearerToken"))
        assertEquals("personal", posts.last().bodyString("ownershipScope"))
        assertEquals("blue", posts.last().json["customHeaders"]!!.jsonObject["X-Team"]!!.jsonPrimitive.content)
        assertEquals(2, posts.mapNotNull { it.header("Idempotency-Key") }.toSet().size)
        assertTrue(server.seen.any { it.path == "/api/mcp-manager/connections/m9" && it.data.method.value == "DELETE" })
    }

    @Test
    fun aDraftSaysWhatIsMissing() {
        assertEquals(McpAddProblem.NO_TOKEN, McpAddDraft("https://x.example.com", ConnectionsFixtures.probe("bearer")).problem())
        assertEquals(McpAddProblem.NO_CLIENT_ID, McpAddDraft("https://x.example.com", ConnectionsFixtures.probe("preregistered")).problem())
        assertEquals(McpAddProblem.NO_CLIENT_SECRET, McpAddDraft("https://x.example.com", ConnectionsFixtures.probe("preregistered", true), clientId = "id").problem())
        assertEquals(McpAddProblem.BAD_HEADER, McpAddDraft("https://x.example.com", ConnectionsFixtures.probe("none"), headers = listOf(HeaderDraft("Bad Header", SecretText("v")))).problem())
        assertNull(McpAddDraft("https://x.example.com", ConnectionsFixtures.probe("dcr")).problem())
    }

    @Test
    fun anOAuthServerSignsInInTheBrowserAndOnlyItsOwnLinkIsRedeemedWithTheVerifier() = runTest {
        val server = FakeServer { seen ->
            when {
                seen.path == "/api/mcp-manager/connections" -> json("""{"id":"m1"}""")
                seen.path.endsWith("/oauth/start") -> json("""{"authorizationUrl":"https://auth.example.com/authorize?x=1"}""")
                seen.path == "/api/mcp-manager/oauth/handoff" -> json("""{"data":{"connectionId":"m1"}}""")
                else -> error(HttpStatusCode.NotFound, null)
            }
        }
        val c = server.client(this)
        val out = assertIs<McpAddOutcome.SignIn>(c.add(McpAddDraft("https://mcp.example.com/mcp", ConnectionsFixtures.probe("dcr")), ListMcpManagerConnectionsDataItemOwnershipScope.ORG, "k"))
        assertEquals("https://auth.example.com/authorize?x=1", out.authorizationUrl)
        val start = server.seen.first { it.path.endsWith("/oauth/start") }
        assertEquals("mobile", start.bodyString("client"))
        assertEquals("S256", start.bodyString("code_challenge_method"))
        assertEquals(out.flow.challenge, start.bodyString("code_challenge"))
        assertEquals(out.flow.state, start.bodyString("state"))
        assertEquals("oauth_dcr", server.seen.first().bodyString("authFlavor"))

        assertEquals(OAuthCompletion.Ignored, c.completeOAuth("liaison://oauth-complete?code=abc&state=other"))
        assertEquals(OAuthCompletion.Ignored, c.completeOAuth("liaison://oauth-complete?state=${out.flow.state}"))
        assertTrue(server.seen.none { it.path.endsWith("/handoff") })
        assertEquals(OAuthCompletion.Connected(OAuthTarget.McpServer("m1")), c.completeOAuth("liaison://oauth-complete?code=abc%2Bd&state=${out.flow.state}"))
        val redeem = server.seen.single { it.path.endsWith("/handoff") }
        assertEquals("abc+d", redeem.bodyString("code"))
        assertEquals(sh.liaison.core.auth.Pkce.challengeOf(redeem.bodyString("code_verifier")!!), out.flow.challenge)
        // Used once: the same link again is not this app's flow any more.
        assertEquals(OAuthCompletion.Ignored, c.completeOAuth("liaison://oauth-complete?code=abc&state=${out.flow.state}"))
    }

    @Test
    fun aRefusedSignInSaysWhyAndANewerFlowReplacesTheOlder() = runTest {
        val server = FakeServer { error(HttpStatusCode.NotFound, null) }
        val c = server.client(this)
        val first = c.handoffs.begin(OAuthTarget.Connection("gitlab", "api"))
        val second = c.handoffs.begin(OAuthTarget.Connection("gitlab", "api"))
        assertEquals(OAuthCompletion.Ignored, c.completeOAuth("liaison://oauth-complete?code=a&state=${first.state}"))
        assertEquals(
            OAuthCompletion.Refused(OAuthTarget.Connection("gitlab", "api"), "access_denied"),
            c.completeOAuth("liaison://oauth-complete?error=access_denied&state=${second.state}"),
        )
        assertNull(OAuthLink.parse("liaison://oauth-complete?code=a&error=b&state=s"))
        assertNull(OAuthLink.parse("liaison://oauth-complete?code=a&state=s&state=t"))
        assertNull(OAuthLink.parse("liaison://oauth-completed?code=a&state=s"))
    }

    @Test
    fun aListRowSaysSignInWhenTheTokenWasRefused() {
        fun row(status: String, disabled: Boolean = false) =
            ContractJson.decodeFromString(ListMcpManagerConnectionsDataItem.serializer(), ConnectionsFixtures.server("m", "M", "org", status, disabled))
        assertEquals(McpStatus.NEEDS_REAUTH, McpStatus.of(row("needs_reauth")))
        assertTrue(McpStatus.of(row("oauth_pending")).signIn)
        assertEquals(McpStatus.DISABLED, McpStatus.of(row("connected", disabled = true)))
        assertEquals(McpStatus.IDLE, McpStatus.of(row("something-new")))
    }

    // ---- connectors ----------------------------------------------------------------------

    @Test
    fun aCredentialsFormChecksRequiredAndRefusedValuesAndSendsTheWebBody() = runTest {
        val form = ConnectForm("gitlab", ConnectionsFixtures.connection("credentials", ConnectionsFixtures.TOKEN_FIELDS))
        assertEquals(listOf(false, true), form.fields.map { it.secret })
        assertEquals(CredentialProblem.Missing("Base URL"), form.problem(emptyMap(), emptyMap()))
        assertEquals(CredentialProblem.Missing("Access token"), form.problem(mapOf("baseUrl" to "https://g.example.com"), emptyMap()))
        assertIs<CredentialProblem.Refused>(form.problem(mapOf("baseUrl" to "https://g.example.com"), mapOf("token" to SecretText("glpat-old-1"))))
        val server = FakeServer { json("""{"data":{"id":"acc1","appName":"gitlab","connectionName":"api","createdAt":"2026-12-01T00:00:00Z","identifier":"default","orgId":"o1","ownerType":"org","providerType":"credentials","status":"active","updatedAt":"2026-12-01T00:00:00Z"}}""", HttpStatusCode.Created) }
        val out = server.client(this).connectWithCredentials(form, true, " Team ", mapOf("baseUrl" to " https://g.example.com "), mapOf("token" to SecretText("glpat-new")))
        assertEquals(ConnectOutcome.Connected, out)
        val body = server.seen.single().json
        assertEquals("org", body["mode"]!!.jsonPrimitive.content)
        assertEquals("Team", body["displayName"]!!.jsonPrimitive.content)
        assertEquals("https://g.example.com", body["credentials"]!!.jsonObject["baseUrl"]!!.jsonPrimitive.content)
        assertEquals("glpat-new", body["credentials"]!!.jsonObject["token"]!!.jsonPrimitive.content)
    }

    @Test
    fun anOAuthConnectionStartsWithTheMobileClientAndRedeemsThroughTheConnectionsRoute() = runTest {
        val server = FakeServer { seen ->
            when {
                seen.path.endsWith("/authorize") -> json("""{"data":{"redirectUrl":"https://provider.example.com/o?x"}}""")
                seen.path == "/api/connections/oauth-handoff" -> json("""{"data":{"appName":"gitlab","connectionName":"api","settingsPath":"/settings/connectors"}}""")
                else -> json("""{"data":{"clientId":"c","configured":true,"created":true,"reconnectToMove":0}}""")
            }
        }
        val c = server.client(this)
        val form = ConnectForm("gitlab", ConnectionsFixtures.connection("oauth2", vars = """["shop"]"""))
        assertEquals("shop", form.missingVar(emptyMap()))
        val out = assertIs<ConnectOutcome.SignIn>(c.connectWithOAuth(form, false, mapOf("shop" to " acme "), "client-1", SecretText("cs-1")))
        assertEquals("cs-1", server.seen.first().bodyString("clientSecret"))
        val auth = server.seen.single { it.path.endsWith("/authorize") }
        assertEquals("personal", auth.bodyString("mode"))
        assertEquals("acme", auth.bodyString("shop"))
        assertEquals("mobile", auth.bodyString("client"))
        assertEquals(OAuthCompletion.Connected(OAuthTarget.Connection("gitlab", "api")), c.completeOAuth("liaison://oauth-complete?code=z&state=${out.flow.state}"))
    }

    @Test
    fun aCardIsConnectedWithOneActiveAccountAndNeedsAttentionOtherwise() {
        fun acc(status: String) = ContractJson.decodeFromString(
            sh.liaison.core.contract.ListConnectionAccountsDataItem.serializer(),
            """{"id":"a","identifier":"default","status":"$status","connectedAt":"2026-12-01T00:00:00Z","hasRefreshToken":false,"isMine":true,"ownerType":"org","updatedAt":"2026-12-01T00:00:00Z"}""",
        )
        assertEquals(ConnectorState.CONNECTED, Accounts.cardState(listOf(acc("error"), acc("active")), false))
        assertEquals(ConnectorState.ATTENTION, Accounts.cardState(listOf(acc("expired")), false))
        assertEquals(ConnectorState.MISSING, Accounts.cardState(emptyList(), false))
        assertEquals(ConnectorState.OFF, Accounts.cardState(listOf(acc("active")), true))
        assertEquals(ConnectorState.UNKNOWN, Accounts.cardState(null, false))
        assertEquals("default", Accounts.name(acc("active")))
    }

    @Test
    fun disconnectingAnAccountAlreadyGoneIsDone() = runTest {
        val server = FakeServer { error(HttpStatusCode.NotFound, null) }
        assertEquals(RemoveOutcome.Removed, server.client(this).disconnect("acc1"))
    }

    // ---- AI models -----------------------------------------------------------------------

    @Test
    fun keylessProvidersFoldTheirModelsAndAutoIsLockedAndFellBack() {
        val v = AiModelsView(ConnectionsFixtures.aiModels(), "Your own server")
        assertEquals(listOf("anthropic:claude-y", "openai:gpt-x", "custom:s1:llama"), v.models.map { it.model.key })
        val claude = v.models.first()
        assertTrue(claude.autoLocked)
        assertEquals(listOf(ModelChip.AUTO, ModelChip.TOOLS, ModelChip.REASONING), claude.chips)
        assertTrue(ModelChip.KEY_REMOVED in v.models[1].chips)
        assertEquals("Lab box", v.models[2].providerLabel)
        assertTrue(v.models[2].removable)
        assertEquals(listOf("OpenAI" to 1, "Google" to 1), v.lockedProviders(managed = false).map { it.provider.label to it.waiting })
        assertEquals(emptyList(), v.lockedProviders(managed = true))
        assertEquals(listOf("anthropic:claude-y"), v.autoChoices.map { it.key })
        assertTrue(v.autoFellBack)
        assertEquals("Claude Y", v.resolvedName)
        assertEquals("1M", AiModelsView.contextLabel(1_000_000))
        assertEquals("1.2M", AiModelsView.contextLabel(1_200_000))
        assertEquals("200K", AiModelsView.contextLabel(200_000))
        assertEquals("s1", AiModelsView.serverIdOf("custom:s1:llama"))
    }

    @Test
    fun autoBackToTheDefaultSendsAnExplicitNullAndTheAutoGuardIsItsOwnOutcome() = runTest {
        val server = FakeServer { seen ->
            when {
                seen.path.startsWith("/api/settings/ai/keys/") -> error(HttpStatusCode.NotFound, null)
                seen.body.contains("\"disable\"") -> error(HttpStatusCode.Conflict, "auto_model", "Auto runs it")
                else -> json("""{"data":{"autoModelKey":null,"blockedHosts":{"defaultHosts":[],"hosts":[],"isDefault":true},"disabled":[],"resolvedKey":"a"}}""")
            }
        }
        val c = server.client(this)
        assertEquals(AiChange.Done, c.setAuto(null))
        assertEquals(JsonNull, server.seen.last().json["autoModelKey"])
        assertEquals(AiChange.Done, c.setDefaultReasoning(null))
        assertEquals(JsonNull, server.seen.last().json["defaultReasoningLevel"])
        assertEquals(AiChange.AutoConflict, c.setModel("anthropic:claude-y", on = false))
        assertEquals(AiChange.Done, c.removeKey("openai"))
    }

    @Test
    fun theHistoryBudgetIsInThousandsAndRangeChecked() {
        val b = HistoryBudget(GetHistorySettingsData(budgetTokens = null, defaultBudgetTokens = 120_000, maxBudgetTokens = 400_000, minBudgetTokens = 40_000, warmCompaction = true))
        assertEquals(120, b.currentK)
        assertEquals(200_000, b.tokensOf(" 200 "))
        assertNull(b.tokensOf("30"))
        assertNull(b.tokensOf("abc"))
        assertEquals(listOf("A", "B"), BlockedHosts.add(listOf("A"), " B "))
        assertNull(BlockedHosts.add(listOf("A"), "a"))
        assertNull(BlockedHosts.add((1..BlockedHosts.MAX).map { "h$it" }, "x"))
    }

    @Test
    fun contentProtectionKeepsHardenedWhenSwitchedBackOn() {
        val p = ContentProtection("hardened")
        assertTrue(p.on)
        assertEquals("off", p.next(false, "hardened"))
        assertEquals("hardened", p.next(true, "hardened"))
        assertFalse(ContentProtection("off").on)
    }
}
