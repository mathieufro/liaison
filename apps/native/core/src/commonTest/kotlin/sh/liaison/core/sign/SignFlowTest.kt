// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.sign

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.ClientActionAnswer
import sh.liaison.core.contract.RouteSpec
import sh.liaison.core.contract.Routes

/**
 * The member's Read and sign over the token-bound steps, with bodies shaped as the
 * server's contract declares them (lib/native-contract.ts, client-actions/native-contract.ts).
 */
class SignFlowTest {
    private val openPage = """{"state":"open","kind":"sign","sender":{"name":"Ada","org":"Acme"},"title":"Order form","ref":"abcd1234","valid_until":"2026-12-01T10:00:00.000Z","summary":[{"k":"Total","v":"100"}],"invited_email_masked":"m***@example.com","phrase":null,"steps":["read","identity","sign"]}"""

    private class Server(var online: Boolean = true) {
        val calls = mutableListOf<Pair<String, JsonObject>>()
        val answers = mutableMapOf<String, ArrayDeque<Pair<Int, String>>>()
        var dropNext: String? = null

        fun on(route: RouteSpec, status: Int, body: String) {
            answers.getOrPut(route.operationId) { ArrayDeque() }.addLast(status to body)
        }

        suspend fun step(route: RouteSpec, body: JsonElement): ClientActionAnswer {
            calls += route.operationId to (body as JsonObject)
            val (status, text) = answers[route.operationId]?.removeFirstOrNull() ?: (503 to """{"state":"down"}""")
            if (dropNext == route.operationId) {
                dropNext = null
                throw ApiError.Offline("t", null)
            }
            return ClientActionAnswer(status, "application/json", text.encodeToByteArray(), "t")
        }
    }

    private fun flow(server: Server, link: suspend (String) -> String = { "tok-0123456789abcdef" }) =
        SignFlow("a-1", link, server::step, { server.online }, "en")

    private fun Server.openWithDocument() {
        on(Routes.openClientAction, 200, openPage)
        on(Routes.getClientActionDocument, 200, """{"format":"pages","content":[{"n":1,"sha256":"a","text":null},{"n":2,"sha256":"b","text":"x"}],"pages_sha256":"c"}""")
    }

    private fun SignFlow.page() = assertIs<SignState.Open>(state.value).page

    @Test
    fun opensTheDocumentAndKeepsContinueOffUntilTheEnd() = runTest {
        val s = Server().apply { openWithDocument() }
        val f = flow(s)
        f.start()
        assertEquals(listOf(1, 2), f.page().pages)
        assertEquals("Acme", f.page().org)
        f.continueToIdentity()
        assertEquals(SignStep.READ, f.page().step, "Continue before the end does nothing")
        // The token travels in the body, never anywhere else.
        assertTrue(s.calls.all { it.second["t"]?.jsonPrimitive?.content == "tok-0123456789abcdef" })
    }

    @Test
    fun walksIdentityAndSignsOnce() = runTest {
        val s = Server().apply {
            openWithDocument()
            on(Routes.markClientActionSeen, 204, "")
            on(Routes.sendClientActionCode, 202, """{"sent_to":"m***@example.com","next_at":"2026-12-01T10:01:00.000Z"}""")
            on(Routes.verifyClientActionCode, 401, """{"error":{"code":"wrong_code","left":2}}""")
            on(Routes.verifyClientActionCode, 200, """{"proof":"p1","words":"I sign","words_key":"k"}""")
            on(Routes.decideClientAction, 200, """{"state":"signed","copy_to":"m***@example.com"}""")
        }
        val f = flow(s)
        f.start()
        f.reachedEnd()
        f.continueToIdentity()
        assertEquals(SignStep.IDENTITY, f.page().step)
        assertEquals("m***@example.com", f.page().codeSentTo)
        f.verify("000000", "Mia Rossi", null)
        assertEquals(SignProblem.WrongCode(2), f.page().problem)
        f.verify("123456", "Mia Rossi", null)
        assertEquals(SignStep.SIGN, f.page().step)
        f.decide(decline = false, typedName = "Mia Rossi", typedPhrase = null, reason = null)
        assertEquals(SignState.Done("signed", "m***@example.com", "Ada"), f.state.value)
        val decide = s.calls.single { it.first == Routes.decideClientAction.operationId }.second
        assertEquals("p1", decide["proof"]?.jsonPrimitive?.content)
        assertEquals("sign", decide["decision"]?.jsonPrimitive?.content)
    }

    @Test
    fun aLostAnswerIsAskedAgainAndNeverSignsTwice() = runTest {
        val s = Server().apply {
            openWithDocument()
            on(Routes.markClientActionSeen, 204, "")
            on(Routes.sendClientActionCode, 202, """{"sent_to":"m","next_at":"2026-12-01T10:01:00.000Z"}""")
            on(Routes.verifyClientActionCode, 200, """{"proof":"p1","words":"w","words_key":"k"}""")
            // The first decide reached the server and signed; its answer was lost.
            on(Routes.decideClientAction, 200, """{"state":"signed","copy_to":"m"}""")
            on(Routes.decideClientAction, 409, """{"state":"signed","sender":{"name":"Ada","org":"Acme"},"next":"email_copy"}""")
        }
        val f = flow(s)
        f.start()
        f.reachedEnd()
        f.continueToIdentity()
        f.verify("123456", "Mia", null)
        s.dropNext = Routes.decideClientAction.operationId
        f.decide(false, "Mia", null, null)
        assertEquals(SignProblem.Unsure, f.page().problem)
        f.decide(false, "Mia", null, null)
        assertIs<SignState.Done>(f.state.value)
        assertEquals("signed", (f.state.value as SignState.Done).decision)
    }

    @Test
    fun offlineNothingIsSentOrQueued() = runTest {
        val s = Server().apply {
            openWithDocument()
            on(Routes.markClientActionSeen, 204, "")
            on(Routes.sendClientActionCode, 202, """{"sent_to":"m","next_at":"2026-12-01T10:01:00.000Z"}""")
            on(Routes.verifyClientActionCode, 200, """{"proof":"p1","words":"w","words_key":"k"}""")
        }
        val f = flow(s)
        f.start()
        f.reachedEnd()
        f.continueToIdentity()
        f.verify("123456", "Mia", null)
        s.online = false
        f.decide(false, "Mia", null, null)
        assertEquals(SignProblem.Offline, f.page().problem)
        assertFalse(s.calls.any { it.first == Routes.decideClientAction.operationId })
    }

    @Test
    fun theMyLinkRefusalsAreSaidInWords() = runTest {
        val turn = flow(Server()) { throw ApiError.Http(409, "not_your_turn", "x", "t") }
        turn.start()
        assertEquals(SignState.Refused(SignRefusal.NOT_YOUR_TURN), turn.state.value)
        val restricted = flow(Server()) { throw ApiError.Http(403, "session_restricted", "x", "t") }
        restricted.start()
        assertEquals(SignState.Refused(SignRefusal.SESSION_RESTRICTED), restricted.state.value)
        val offline = flow(Server()) { throw ApiError.Offline("t", null) }
        offline.start()
        assertEquals(SignState.LoadFailed, offline.state.value)
    }

    @Test
    fun aClosedLinkShowsItsFrame() = runTest {
        val s = Server().apply { on(Routes.openClientAction, 200, """{"state":"expired","sender":{"name":"Ada","org":"Acme"},"next":"ask_sender"}""") }
        val f = flow(s)
        f.start()
        assertEquals(SignState.Closed(SignFrame("expired", "Ada", "Acme", "ask_sender")), f.state.value)
    }

    @Test
    fun aChangedDocumentSignsNothingAndSaysSo() = runTest {
        val s = Server().apply {
            openWithDocument()
            on(Routes.markClientActionSeen, 204, "")
            on(Routes.sendClientActionCode, 202, """{"sent_to":"m","next_at":"2026-12-01T10:01:00.000Z"}""")
            on(Routes.verifyClientActionCode, 200, """{"proof":"p1","words":"w","words_key":"k"}""")
            on(Routes.decideClientAction, 409, """{"error":{"code":"VERSION_CHANGED"}}""")
        }
        val f = flow(s)
        f.start()
        f.reachedEnd()
        f.continueToIdentity()
        f.verify("1", "Mia", null)
        f.decide(false, "Mia", null, null)
        assertEquals(SignProblem.VersionChanged, f.page().problem)
        f.close()
        f.decide(false, "Mia", null, null)
        assertEquals(1, s.calls.count { it.first == Routes.decideClientAction.operationId }, "the token is forgotten on close")
        assertNull(null)
    }
}
