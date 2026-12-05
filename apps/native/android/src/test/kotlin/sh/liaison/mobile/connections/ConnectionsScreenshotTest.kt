// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.connections

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.core.connections.ConnectionsRights
import sh.liaison.core.connections.ConnectionsSection
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics
import sh.liaison.mobile.shell.LocalNow
import sh.liaison.mobile.shell.LocalZone

/** The clock the goldens read relative times against (2026-12-02 10:00 UTC). */
private val NOW = java.time.Instant.parse("2026-12-02T10:00:00Z")

internal val NO_TOOLS = ConnectedToolsActions({}, {}, {}, {}, {}, {})
internal val NO_SERVER = McpServerActions({}, {}, {}, {}, {}, {}, { _, _ -> }, {}, {})
internal val NO_ADD = McpAddActions({}, {}, {}, {}, {}, {}, {}, {}, {})
internal val NO_CONNECTOR = ConnectorActions({}, {}, {}, {}, {})
internal val NO_FORM = ConnectFormActions({}, {}, {}, { _, _ -> }, {})
internal val NO_AI = AiModelsActions({}, {}, {}, {}, { _, _ -> }, {}, {}, {}, {}, { _, _ -> }, { _, _ -> }, { _, _ -> }, {}, {}, {}, {}, {})

/**
 * The connections and AI screens (index, computers and one computer, connected tools with
 * your MCP servers, an MCP server's tools and usage, the add flow's sign-in and tools steps,
 * connectors with the organization's servers, a connector's accounts, the credentials and OAuth
 * forms, AI models, agent behavior with protection off, a failed read offline) in light/dark
 * at font scale 1.0 and 2.0, with the kit's semantics contract. Clock and zone pinned.
 * Goldens: src/test/screenshots/p5_conn_*.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class ConnectionsScreenshotTest(private val variant: KitVariant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = KitVariant.entries.map { arrayOf(it) }
    }

    @get:Rule
    val compose = createComposeRule()

    @Before
    fun setUp() {
        variant.apply()
        java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("UTC"))
        java.util.Locale.setDefault(java.util.Locale.US)
    }

    private fun shot(name: String, mainTag: String, content: @Composable () -> Unit) {
        compose.setContent {
            CompositionLocalProvider(LocalNow provides NOW, LocalZone provides java.time.ZoneOffset.UTC) {
                LiaisonTheme(dynamicColor = false) {
                    Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                        Box(Modifier.fillMaxSize()) { content() }
                    }
                }
            }
        }
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/p5_conn_${name}_${variant.id}.png")
    }

    private fun <T> loaded(v: T) = Load(v, loading = false)

    @Test
    fun index() = shot("index", ConnectionsTags.section("computers")) { ConnectionsIndexScreen(ConnectionsSection.entries, false, {}) {} }

    @Test
    fun computers() = shot("computers", ConnectionsTags.computer("n1")) { ComputersScreen(loaded(Cx.computers), false, {}, {}, {}, {}) }

    @Test
    fun computer() = shot("computer", ConnectionsTags.COMPUTER) { ComputerScreen(loaded(Cx.computers), "n1", false, {}, {}, {}) {} }

    @Test
    fun computersFailedOffline() = shot("computersFailed", ConnectionsTags.FAILED) {
        ComputersScreen(Load(null, loading = false, failed = Problem.OFFLINE), true, {}, {}, {}, {})
    }

    @Test
    fun connectedTools() = shot("tools", ConnectionsTags.TOOLS) {
        ConnectedToolsScreen(
            ConnectedToolsState(loaded(Cx.snippets), loaded(Cx.clients), loaded(Cx.myServers), ConnectionsRights(listOf("mcp_manager"))),
            false, NO_TOOLS,
        )
    }

    @Test
    fun server() = shot("server", ConnectionsTags.tool("list_issues")) {
        McpServerScreen(McpServerState(loaded(Cx.myServers[1]), McpTab.TOOLS, loaded(Cx.tools), canManage = true), false, NO_SERVER)
    }

    @Test
    fun serverUsage() = shot("serverUsage", ConnectionsTags.SERVER) {
        McpServerScreen(McpServerState(loaded(Cx.orgServers[0]), McpTab.USAGE, usage = loaded(Cx.usage), canManage = false), false, NO_SERVER)
    }

    @Test
    fun addToken() = shot("addToken", ConnectionsTags.ADD_TOKEN) {
        McpAddScreen(McpAddState(step = AddStep.SIGN_IN, url = "https://mcp.example.com/mcp", probe = Cx.probe("bearer"), name = "Example", headerNames = listOf("X-Team")), false, NO_ADD)
    }

    @Test
    fun addClient() = shot("addClient", ConnectionsTags.ADD_CLIENT_ID) {
        McpAddScreen(McpAddState(step = AddStep.SIGN_IN, url = "https://mcp.example.com/mcp", probe = Cx.probe("preregistered"), name = "Example"), false, NO_ADD)
    }

    @Test
    fun addTools() = shot("addTools", ConnectionsTags.ADD_DONE) {
        McpAddScreen(McpAddState(step = AddStep.TOOLS, name = "Example", createdId = "m9", toolCount = 12), false, NO_ADD)
    }

    @Test
    fun connectors() = shot("connectors", sh.liaison.mobile.connections.ConnectorTags.card("gitlab")) {
        ConnectorsScreen(ConnectorsState(loaded(Cx.cards), loaded(Cx.orgServers), orgAdmin = true), false, {}, {}, {}, {}, {})
    }

    @Test
    fun connector() = shot("connector", ConnectorTags.account("acc1")) {
        ConnectorScreen("GitLab", false, loaded(listOf(ConnectionAccounts(Cx.credentials, loaded(Cx.accounts)), ConnectionAccounts(Cx.oauth, loaded(emptyList())))), false, NO_CONNECTOR)
    }

    @Test
    fun credentialsForm() = shot("credentials", ConnectorTags.field("token")) {
        ConnectFormScreen(ConnectFormState(loaded(Cx.form), canOrg = true, orgMode = true), false, NO_FORM)
    }

    @Test
    fun oauthForm() = shot("oauth", ConnectorTags.CLIENT_ID) {
        ConnectFormScreen(ConnectFormState(loaded(Cx.oauthForm), clientConfigured = false), false, NO_FORM)
    }

    @Test
    fun aiModels() = shot("aiModels", AiTags.AUTO_DEFAULT) {
        AiModelsScreen(AiModelsState(loaded(Cx.models), loaded(Cx.transcription), loaded(Cx.history), keyFor = "openai"), false, NO_AI)
    }

    @Test
    fun agentBehavior() = shot("behavior", AiTags.PROTECTION) {
        AgentBehaviorScreen(AgentBehaviorState(loaded("off"), loaded(Cx.media)), false, {}, {}, {}) { _, _ -> }
    }
}
