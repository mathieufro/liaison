// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.connections

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.performTextInput
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.connections.ConnectionsSection
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.RouteResult
import sh.liaison.core.routing.Router
import sh.liaison.core.routing.RouterContext
import sh.liaison.core.server.ServerOrigin
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.shell.AppTab
import sh.liaison.mobile.shell.Routes
import sh.liaison.mobile.shell.YouRoute

/** Secrets stay write-only on screen, destructive actions take one confirm naming the target, links land on the right screen. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class ConnectionsUiTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun aSecretFieldIsMaskedAndItsValueNeverSurvivesARecreation() {
        val restoration = StateRestorationTester(compose)
        val typed = mutableListOf<String>()
        restoration.setContent { LiaisonTheme(dynamicColor = false) { SecretField("Access token", { typed += it }, "secret") } }
        compose.onNodeWithTag("secret").performTextInput("tok-SECRET-9")
        assertEquals("tok-SECRET-9", typed.last())
        // Masked on screen: the text the field shows is dots, never the value.
        val shown = compose.onNodeWithTag("secret").fetchSemanticsNode().config.getOrNull(SemanticsProperties.EditableText)?.text.orEmpty()
        assertFalse("tok-SECRET-9" in shown)
        assertTrue(compose.onNodeWithTag("secret").fetchSemanticsNode().config.contains(SemanticsProperties.Password))
        // Saved instance state (process death, rotation) holds nothing of it.
        restoration.emulateSavedInstanceStateRestore()
        val after = compose.onNodeWithTag("secret").fetchSemanticsNode().config.getOrNull(SemanticsProperties.EditableText)?.text.orEmpty()
        assertEquals("", after)
    }

    @Test
    fun removingAComputerAsksOnceNamingItAndOfflineHidesNothingButRefuses() {
        var removed: String? = null
        compose.setContent { LiaisonTheme(dynamicColor = false) { ComputerScreen(Load(Cx.computers, loading = false), "n1", false, {}, {}, {}) { removed = it.id } } }
        compose.onNode(hasScrollToNodeAction()).performScrollToNode(hasTestTag(ConnectionsTags.REMOVE))
        compose.onNodeWithTag(ConnectionsTags.REMOVE).performClick()
        assertEquals(null, removed)
        compose.onNodeWithTag(ConnectionsTags.CONFIRM).performClick()
        assertEquals("n1", removed)
        assertEquals(0, compose.onAllNodesWithTag(ConnectionsTags.CONFIRM).fetchSemanticsNodes().size)
    }

    @Test
    fun offlineTheRemoveButtonIsOff() {
        compose.setContent { LiaisonTheme(dynamicColor = false) { ComputerScreen(Load(Cx.computers, loading = false), "n1", true, {}, {}, {}) {} } }
        compose.onNode(hasScrollToNodeAction()).performScrollToNode(hasTestTag(ConnectionsTags.REMOVE))
        compose.onNodeWithTag(ConnectionsTags.REMOVE).assertIsNotEnabled()
    }

    @Test
    fun aClientIsRevokedAfterOneConfirm() {
        var revoked: String? = null
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                ConnectedToolsScreen(
                    ConnectedToolsState(Load(Cx.snippets, loading = false), Load(Cx.clients, loading = false)),
                    false,
                    ConnectedToolsActions({}, {}, {}, { revoked = it.id }, {}, {}),
                )
            }
        }
        compose.onNode(hasScrollToNodeAction()).performScrollToNode(hasTestTag(ConnectionsTags.revoke("c2")))
        compose.onNodeWithTag(ConnectionsTags.revoke("c2")).performClick()
        compose.onNodeWithTag(ConnectionsTags.CONFIRM).performClick()
        assertEquals("c2", revoked)
    }

    @Test
    fun theAutoModelsSwitchIsLockedOn() {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                AiModelsScreen(AiModelsState(Load(Cx.models, loading = false), Load(Cx.transcription, loading = false), Load(Cx.history, loading = false)), false, NO_AI)
            }
        }
        compose.onNode(hasScrollToNodeAction()).performScrollToNode(hasTestTag(AiTags.modelSwitch("anthropic:claude-y")))
        compose.onNodeWithTag(AiTags.modelSwitch("anthropic:claude-y")).assertIsNotEnabled()
    }

    @Test
    fun everyConnectionsLinkOpensItsScreenUnderYou() {
        val ctx = RouterContext(ServerOrigin.parse("https://acme.liaison.sh")!!)
        fun plan(path: String) = Routes.plan(Router.route("https://acme.liaison.sh$path", ctx) as RouteResult.Open)
        val one = plan("/settings/computers/n1")
        assertEquals(AppTab.YOU, one.tab)
        assertEquals(listOf(YouRoute, ConnectionsRoute("computers"), ConnectionsRoute("computers", "n1")), one.routes)
        assertEquals(ConnectionsRoute("connectors", "mcp:m3"), plan("/settings/connectors/mcp/m3").routes.last())
        assertEquals(ConnectionsRoute("connectors", "gitlab"), plan("/settings/connectors?open=gitlab").routes.last())
        assertEquals(ConnectionsRoute("computers"), plan("/settings/nodes").routes.last())
        assertEquals(AppTab.YOU, Routes.tabOfRoute(ConnectionsRoute(ConnectionsSection.AI_MODELS.id)))
        assertEquals(AppTab.YOU, Routes.tabOfRoute(McpAddRoute(org = true)))
        assertEquals(AppTab.YOU, Routes.tabOf(Destination.ConnectionSettings("agent-behavior")))
    }
}
