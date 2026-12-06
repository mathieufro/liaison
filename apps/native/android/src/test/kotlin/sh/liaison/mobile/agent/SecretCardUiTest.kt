// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import android.app.Activity
import android.view.View
import android.view.WindowManager
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import io.ktor.http.HttpStatusCode
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.json

/**
 * The secret card's typed entry, through `POST /api/secret-requests/:id/submit`: one call per
 * Save, the values gone once taken, the window secure and out of autofill while they can be
 * typed, every refusal in words (never a code), the member takeover, and the API key card
 * still finished on the web. Sample data here is test data, not app copy.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "w400dp-h2000dp-xhdpi")
class SecretCardUiTest {
    @get:Rule
    val compose = createAndroidComposeRule<androidx.activity.ComponentActivity>()

    private val worlds = mutableListOf<DeskWorld>()

    @After
    fun tearDown() = worlds.forEach { it.close() }

    private fun world(kind: String = "byok", status: String = "pending"): DeskWorld =
        DeskWorld().also {
            worlds += it
            it.server.ok("/api/secret-requests/s1", """{"data":${AgentFixtures.secretJson("s1", kind = kind, status = status)}}""")
        }

    private fun saved(reconnect: Int = 0) =
        """{"data":{"reconnectToMove":$reconnect,"request":${AgentFixtures.secretJson("s1", kind = "byok", status = "saved", hint = "••••7f2c")}}}"""

    /** The view the card's composition is hosted in (its parent holds the autofill exclusion). */
    private var host: View? = null

    private fun show(w: DeskWorld) {
        compose.setContent {
            host = androidx.compose.ui.platform.LocalView.current
            LiaisonTheme(dynamicColor = false) { SecretRequestCard(w.desk, "s1") }
        }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag(AgentTags.secretField("s1", "apiKey")).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun type(value: String) = compose.onNodeWithTag(AgentTags.secretField("s1", "apiKey")).performTextInput(value)

    private fun waitForTag(tag: String) = compose.waitUntil(5_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }

    @Test
    fun aModelKeyCardNamesTheProviderByItsOwnName() {
        val w = DeskWorld().also { worlds += it }
        val byok = AgentFixtures.secretJson("s1", kind = "byok")
            .replace("""{"app":"Google Calendar","connection":"default"}""", """{"provider":"openrouter"}""")
        w.server.ok("/api/secret-requests/s1", """{"data":$byok}""")
        show(w)
        compose.onNodeWithText("OpenRouter API key").assertExists()
        compose.onAllNodesWithText("Openrouter API key").assertCountEquals(0)
    }

    @Test
    fun saveSubmitsOnceThroughTheCardsOwnRouteAndClearsTheValue() {
        val w = world()
        val calls = AtomicInteger()
        w.server.routes["/api/secret-requests/s1/submit"] = { req ->
            calls.incrementAndGet()
            w.posted += "/api/secret-requests/s1/submit" to w.server.bodyOf(req)
            Thread.sleep(200)
            json(saved(reconnect = 2))
        }
        show(w)
        type("sk-typed-secret")
        compose.onNodeWithTag(AgentTags.secretSave("s1")).performClick()
        compose.onNodeWithTag(AgentTags.secretSave("s1")).performClick()
        waitForTag(AgentTags.secretStatus("s1"))
        assertEquals("a double tap submits once", 1, calls.get())
        val body = DeskWorld.json.parseToJsonElement(w.posted.single().second).jsonObject
        assertEquals("sk-typed-secret", body["values"]!!.jsonObject["apiKey"]!!.jsonPrimitive.content)
        assertNull("no takeOver unless confirmed", body["takeOver"])
        compose.onNodeWithText("Saved (••••7f2c).").assertExists()
        compose.onNodeWithTag(AgentTags.secretReconnect("s1")).assertExists()
        compose.onAllNodesWithTag(AgentTags.secretField("s1", "apiKey")).assertCountEquals(0)
        compose.onAllNodesWithText("sk-typed-secret").assertCountEquals(0)
    }

    @Test
    fun theWindowIsSecureAndOutOfAutofillOnlyWhileTheValueCanBeTyped() {
        val w = world()
        w.server.ok("/api/secret-requests/s1/submit", saved())
        show(w)
        val activity: Activity = compose.activity
        val view = host!!.parent as View
        assertTrue(activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
        assertEquals(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS, view.importantForAutofill)
        type("sk-typed-secret")
        compose.onNodeWithTag(AgentTags.secretSave("s1")).performClick()
        waitForTag(AgentTags.secretStatus("s1"))
        compose.waitForIdle()
        assertFalse(activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
        assertTrue(view.importantForAutofill != View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS)
    }

    private fun refusal(status: HttpStatusCode, code: String?, message: String = "The provider refused this key: it is a publishable key."): String {
        val w = world()
        w.server.routes["/api/secret-requests/s1/submit"] = {
            json("""{"error":{${code?.let { "\"code\":\"$it\"," } ?: ""}"message":"$message"}}""", status)
        }
        show(w)
        type("sk-typed-secret")
        compose.onNodeWithTag(AgentTags.secretSave("s1")).performClick()
        waitForTag(AgentTags.secretError("s1"))
        return compose.onNodeWithTag(AgentTags.secretError("s1")).fetchSemanticsNode()
            .config[androidx.compose.ui.semantics.SemanticsProperties.Text].joinToString(" ") { it.text }
    }

    @Test
    fun aRefusedKeySaysNothingWasStoredWithTheServersReason() {
        val text = refusal(HttpStatusCode.BadRequest, "invalid")
        assertTrue(text, text.startsWith("The value was refused. Nothing was saved"))
        assertTrue(text, "publishable key" in text)
        assertFalse(text, "invalid" in text.split(' '))
        // The value stays typed to be fixed, never shown.
        compose.onNodeWithTag(AgentTags.secretField("s1", "apiKey")).assertExists()
    }

    @Test
    fun aPrivateServerAddressIsExplained() {
        val text = refusal(HttpStatusCode.UnprocessableEntity, "host_not_allowed", "x")
        assertTrue(text, text.startsWith("This server address is private or reserved"))
        assertFalse(text, "host_not_allowed" in text)
    }

    @Test
    fun anUnreachableProviderSaysToTryAgain() {
        assertTrue(refusal(HttpStatusCode.BadGateway, null).startsWith("The provider could not be reached"))
    }

    @Test
    fun aCardBeingSavedElsewhereSaysToWait() {
        assertTrue(refusal(HttpStatusCode.Conflict, "secret_request_busy").startsWith("This card is being saved right now"))
    }

    @Test
    fun aForbiddenOrGoneCardSaysSoInWords() {
        assertTrue(refusal(HttpStatusCode.Forbidden, "FORBIDDEN").startsWith("You cannot save this secret"))
    }

    @Test
    fun aSettledCardRereadsItsStateAndDropsTheValue() {
        val w = world()
        w.server.routes["/api/secret-requests/s1/submit"] = {
            w.server.ok("/api/secret-requests/s1", """{"data":${AgentFixtures.secretJson("s1", kind = "byok", status = "cancelled")}}""")
            json("""{"error":{"code":"CONFLICT","message":"This request is cancelled."}}""", HttpStatusCode.Conflict)
        }
        show(w)
        type("sk-typed-secret")
        compose.onNodeWithTag(AgentTags.secretSave("s1")).performClick()
        waitForTag(AgentTags.secretError("s1"))
        compose.onNodeWithText("This request is no longer waiting. Nothing you typed was saved.").assertExists()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Cancelled.").fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithTag(AgentTags.secretField("s1", "apiKey")).assertCountEquals(0)
    }

    @Test
    fun aMembersPersonalAccountIsReplacedOnlyAfterConfirming() {
        val w = world(kind = "connection_credentials")
        val bodies = mutableListOf<String>()
        w.server.routes["/api/secret-requests/s1/submit"] = { req ->
            val body = w.server.bodyOf(req)
            synchronized(bodies) { bodies += body }
            if ("takeOver" in body) {
                json(saved())
            } else {
                json(
                    """{"error":{"code":"connection_held_by_member","message":"held","details":{"memberName":"Lucas Pereira"}}}""",
                    HttpStatusCode.Conflict,
                )
            }
        }
        show(w)
        type("app-password")
        compose.onNodeWithTag(AgentTags.secretSave("s1")).performClick()
        waitForTag(AgentTags.secretTakeover("s1"))
        compose.onNodeWithText("This replaces Lucas Pereira's personal account. Lucas Pereira is told, and their own connection is disconnected.").assertExists()
        compose.onAllNodesWithTag(AgentTags.secretError("s1")).assertCountEquals(0)
        compose.onNodeWithTag(AgentTags.secretTakeoverConfirm("s1")).performClick()
        waitForTag(AgentTags.secretStatus("s1"))
        assertEquals(2, synchronized(bodies) { bodies.size })
        val second = DeskWorld.json.parseToJsonElement(bodies[1]).jsonObject
        assertEquals("true", second["takeOver"]!!.jsonPrimitive.content)
        assertEquals("app-password", second["values"]!!.jsonObject["apiKey"]!!.jsonPrimitive.content)
        compose.onAllNodesWithTag(AgentTags.secretTakeover("s1")).assertCountEquals(0)
    }

    @Test
    fun anApiKeyCardIsStillFinishedOnTheWeb() {
        val w = world(kind = "api_key")
        compose.setContent { LiaisonTheme(dynamicColor = false) { SecretRequestCard(w.desk, "s1") } }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag(AgentTags.secret("s1")).fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithTag(AgentTags.secretField("s1", "apiKey")).assertCountEquals(0)
        compose.onAllNodesWithTag(AgentTags.secretSave("s1")).assertCountEquals(0)
        compose.onNodeWithText("Enter it in Liaison on the web or in the desktop app. The agent waits for it.").assertExists()
        assertTrue(w.posted.isEmpty())
    }
}
