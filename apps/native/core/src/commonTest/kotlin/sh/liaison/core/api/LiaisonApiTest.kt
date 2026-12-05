// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.api

import io.ktor.client.engine.mock.respond
import io.ktor.client.plugins.cookies.HttpCookies
import io.ktor.client.plugins.pluginOrNull
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.contract.AddMessageReactionRequest
import sh.liaison.core.contract.AddThreadParticipantRequest
import sh.liaison.core.contract.AuthorizeSecretRequestRequest
import sh.liaison.core.contract.CleanDictationRequest
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.CreateNodeSessionRequest
import sh.liaison.core.contract.CreateThreadRequest
import sh.liaison.core.contract.DecideApprovalDataApproved
import sh.liaison.core.contract.DecideApprovalRequest
import sh.liaison.core.contract.DecideApprovalRequestApprove
import sh.liaison.core.contract.DecideScopeRequestRequest
import sh.liaison.core.contract.EditApprovalPayloadRequest
import sh.liaison.core.contract.EditThreadMessageRequest
import sh.liaison.core.contract.FileBugReportRequest
import sh.liaison.core.contract.GeneratedSamples
import sh.liaison.core.contract.MarkAttentionReadBulkRequest
import sh.liaison.core.contract.MarkAttentionUnreadRequest
import sh.liaison.core.contract.MarkThreadReadRequest
import sh.liaison.core.contract.PreviewBugReportForwardRequest
import sh.liaison.core.contract.ProofreadTextRequest
import sh.liaison.core.contract.RouteAuth
import sh.liaison.core.contract.RouteSpec
import sh.liaison.core.contract.Routes
import sh.liaison.core.contract.SendBugReportDraftRequest
import sh.liaison.core.contract.SendNodeSessionCommandRequest
import sh.liaison.core.contract.SubmitSecretRequestRequest
import sh.liaison.core.contract.UpdateThreadStateRequest
import sh.liaison.core.log.TraceId

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class LiaisonApiTest {
    @Test
    fun everyRequestCarriesTheNativeHeadersAndNoBrowserSignal() = runTest {
        val server = FakeServer { json("""{"data":{"desktop":"0.1.33","ios":"2.0.0","android":"0.0.0","settingsSchema":1,"servedShell":false}}""") }
        server.api(this).getClientPolicy()
        val request = server.seen.single()
        assertEquals("1", request.header("X-Liaison-Native"))
        assertEquals("ios/2.0.0", request.header("X-Liaison-Client"))
        assertEquals("Liaison/2.0.0 (ios)", request.header(HttpHeaders.UserAgent))
        assertTrue(TraceId.PATTERN.matches(request.header("X-Request-Id")!!))
        for (browserOnly in listOf(HttpHeaders.Origin, "Sec-Fetch-Site", "Sec-Fetch-Mode", HttpHeaders.Cookie, HttpHeaders.Authorization)) {
            assertNull(request.header(browserOnly), "$browserOnly must not be sent")
        }
    }

    @Test
    fun theTraceIdIsTheRequestIdTheLoggerAndTheErrorCarry() = runTest {
        val server = FakeServer { error(HttpStatusCode.NotFound, "personal_agent_missing") }
        server.store.set("x", "y")
        val trace = "trace-0123456789"
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val e = assertFailsWith<ApiError.Http> { api.createAgentDm(sh.liaison.core.contract.CreateAgentDmRequest(), trace) }
        assertEquals(trace, server.seen.single().header("X-Request-Id"))
        assertEquals(trace, e.traceId)
        val lines = server.logger.lines.value
        assertTrue(lines.isNotEmpty() && lines.all { it.traceId == trace })
        assertTrue(lines.none { "A0" in it.message || "R0" in it.message }, "no token in logs")
        assertEquals(404, e.status)
        assertEquals("personal_agent_missing", e.code)
    }

    @Test
    fun authorizedHeadersCarryTheNativeHeadersAndTheBearerRefreshedWhenNoneIsHeld() = runTest {
        val server = FakeServer { json("""{"data":{"accessToken":"A1","refreshToken":"R1"}}""") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val held = api.authorizedHeaders("trace-0123456789")
        assertEquals("Bearer A0", held[HttpHeaders.Authorization])
        assertEquals("1", held["X-Liaison-Native"])
        assertEquals("trace-0123456789", held["X-Request-Id"])
        assertTrue(server.seen.isEmpty(), "a held token needs no request")

        val fresh = server.api(this)
        fresh.auth.saveSession("A0", "R0")
        fresh.refreshAccessToken()
        assertEquals("Bearer A1", fresh.authorizedHeaders()[HttpHeaders.Authorization])
    }

    @Test
    fun authorizedHeadersRefreshOnceWhenOnlyTheRefreshTokenIsHeld() = runTest {
        val server = FakeServer { json("""{"data":{"accessToken":"A1","refreshToken":"R1"}}""") }
        // A cold start: the refresh token is in the store, no access token in memory.
        server.api(this).auth.saveSession("A0", "R0")
        val cold = server.api(this)
        assertEquals("Bearer A1", cold.authorizedHeaders()[HttpHeaders.Authorization])
        assertEquals(1, server.seen.size, "one refresh, nothing else")
        assertEquals("/api/auth/refresh", server.seen.single().path)
        // Held now: the next call spends nothing.
        assertEquals("Bearer A1", cold.authorizedHeaders()[HttpHeaders.Authorization])
        assertEquals(1, server.seen.size)
    }

    @Test
    fun eachCallGetsItsOwnTraceIdByDefault() = runTest {
        val server = FakeServer { json("""{"data":{"desktop":"0.1.33","ios":"2.0.0","android":"0.0.0","settingsSchema":1,"servedShell":false}}""") }
        val api = server.api(this)
        api.getClientPolicy()
        api.getClientPolicy()
        val ids = server.seen.map { it.header("X-Request-Id") }
        assertEquals(2, ids.toSet().size)
    }

    @Test
    fun aCookieTheServerSetsIsNeverSentBack() = runTest {
        val server = FakeServer { seen ->
            json(tokens("A1", "R1"), HttpStatusCode.OK, HttpHeaders.SetCookie to "__Host-liaison_rt=stolen; Path=/; Secure; HttpOnly")
        }
        val api = server.api(this)
        assertNull(api.http.pluginOrNull(HttpCookies), "no cookie plugin")
        api.refreshSession(sh.liaison.core.contract.RefreshSessionRequest("R0"))
        api.refreshSession(sh.liaison.core.contract.RefreshSessionRequest("R1"))
        assertEquals(2, server.seen.size)
        assertTrue(server.seen.all { it.header(HttpHeaders.Cookie) == null })
    }

    @Test
    fun bearerRoutesSendTheAccessTokenAndOthersDoNot() = runTest {
        val server = FakeServer { seen ->
            if (seen.path == "/api/users/me") json(PROFILE) else json("""{"data":{"challengeId":"c1","message":"sent"}}""")
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        api.getOwnProfile()
        api.requestMagicLink(sh.liaison.core.contract.RequestMagicLinkRequest("a@example.com"))
        assertEquals("Bearer A0", server.seen("/api/users/me").single().header(HttpHeaders.Authorization))
        assertNull(server.seen("/api/auth/magic-link/request").single().header(HttpHeaders.Authorization))
    }

    @Test
    fun receiptRoutesSendTheReceiptCredentialWithoutASession() = runTest {
        val server = FakeServer { noContent() }
        val api = server.api(this)
        api.unregisterPushDevice("lnr_abc")
        assertEquals("Bearer lnr_abc", server.seen.single().header(HttpHeaders.Authorization))
    }

    @Test
    fun aReceiptCarriesItsCredentialAndBodyWithoutTheSession() = runTest {
        val server = FakeServer { json("""{"data":{"notificationId":"n1","outcome":"shown"}}""") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val answer = api.postNotificationReceipt(
            "lnr_abc",
            sh.liaison.core.contract.PostNotificationReceiptRequest(
                notificationId = "n1",
                outcome = sh.liaison.core.contract.PostNotificationReceiptRequestOutcome.SHOWN,
            ),
        )
        assertEquals(sh.liaison.core.contract.PostNotificationReceiptRequestOutcome.SHOWN, answer.outcome)
        val seen = server.seen.single()
        assertEquals("/api/notifications/receipts", seen.path)
        assertEquals("Bearer lnr_abc", seen.header(HttpHeaders.Authorization), "the receipt credential, never the session")
        assertEquals("shown", seen.bodyString("outcome"))
    }

    @Test
    fun theBadgeIsReadAndSyncedWithTheSettleKeys() = runTest {
        val server = FakeServer { seen ->
            if (seen.data.method.value == "GET") json("""{"data":{"count":3}}""")
            else json("""{"data":{"count":1,"settled":["k1"]}}""")
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        assertEquals(3, api.getBadge().count)
        val synced = api.syncBadge(sh.liaison.core.contract.SyncBadgeRequest(settle = listOf("k1", "k2")))
        assertEquals(listOf("k1"), synced.settled)
        assertEquals(1, synced.count)
        assertEquals("[\"k1\",\"k2\"]", server.seen.last().json["settle"].toString())
        assertTrue(server.seen.all { it.header(HttpHeaders.Authorization) == "Bearer A0" })
    }

    @Test
    fun a403OrgSuspendedSetsTheSuspensionWithItsContactAndDate() = runTest {
        val server = FakeServer {
            error(HttpStatusCode.Forbidden, "org_suspended", "Workspace suspended", ""","accessUntil":"2027-01-10T00:00:00.000Z","contact":"billing@example.com"""")
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        assertNull(api.orgSuspended.value)
        val e = assertFailsWith<ApiError.Http> { api.listThreads() }
        assertEquals(403, e.status)
        assertEquals(OrgSuspension("2027-01-10T00:00:00.000Z", "billing@example.com"), api.orgSuspended.value)
        // The session is kept: a suspension is not a sign-out.
        assertTrue(api.auth.isSignedIn)
        api.clearOrgSuspension()
        assertNull(api.orgSuspended.value)
    }

    @Test
    fun aClosedWorkspaceHasNoDateAndAnOtherForbiddenIsNoSuspension() = runTest {
        var code = "org_suspended"
        val server = FakeServer { error(HttpStatusCode.Forbidden, code, "Refused", ""","accessUntil":null""") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        code = "forbidden"
        assertFailsWith<ApiError.Http> { api.listThreads() }
        assertNull(api.orgSuspended.value, "a plain 403 is not a suspension")
        code = "org_suspended"
        assertFailsWith<ApiError.Http> { api.listThreads() }
        assertEquals(OrgSuspension(null, null), api.orgSuspended.value)
    }

    @Test
    fun a426SetsTheUpdateStateAndThrowsTheMinimum() = runTest {
        val server = FakeServer { error(HttpStatusCode.UpgradeRequired, "client_update_required", "Update Liaison", ""","minimum":"2.1.0"""") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        assertNull(api.clientUpdateRequired.value)
        val e = assertFailsWith<ApiError.ClientUpdateRequired> { api.listThreads() }
        assertEquals("2.1.0", e.minimum)
        assertEquals(ClientUpdateRequired("2.1.0", "Update Liaison"), api.clientUpdateRequired.value)
        assertEquals(1, server.seen.size, "a 426 is not retried")
    }

    @Test
    fun a429WaitsOutRetryAfterOnceThenRetries() = runTest {
        var calls = 0
        val server = FakeServer {
            calls++
            if (calls == 1) json("""{"error":{"code":"RATE_LIMITED","message":"slow"}}""", HttpStatusCode.TooManyRequests, HttpHeaders.RetryAfter to "3")
            else json("""{"data":{"challengeId":"c1","message":"sent"}}""")
        }
        val before = currentTime
        val data = server.api(this).requestMagicLink(sh.liaison.core.contract.RequestMagicLinkRequest("a@example.com"))
        assertEquals("c1", data.challengeId)
        assertEquals(2, server.seen.size)
        assertTrue(currentTime - before >= 3_000, "waited ${currentTime - before} ms")
    }

    @Test
    fun a429WithALongRetryAfterThrowsAtOnce() = runTest {
        val server = FakeServer { json("""{"error":{"message":"slow"}}""", HttpStatusCode.TooManyRequests, HttpHeaders.RetryAfter to "120") }
        val before = currentTime
        val e = assertFailsWith<ApiError.RateLimited> {
            server.api(this).requestMagicLink(sh.liaison.core.contract.RequestMagicLinkRequest("a@example.com"))
        }
        assertEquals(120, e.retryAfterSeconds)
        assertEquals(1, server.seen.size)
        assertEquals(before, currentTime)
    }

    @Test
    fun aSecond429IsNotRetriedAgain() = runTest {
        val server = FakeServer { json("""{"error":{"message":"slow"}}""", HttpStatusCode.TooManyRequests, HttpHeaders.RetryAfter to "1") }
        assertFailsWith<ApiError.RateLimited> {
            server.api(this).requestMagicLink(sh.liaison.core.contract.RequestMagicLinkRequest("a@example.com"))
        }
        assertEquals(2, server.seen.size)
    }

    @Test
    fun serverErrorsAndUnreachableServersAreTyped() = runTest {
        val down = FakeServer { json("<html>bad gateway</html>", HttpStatusCode.BadGateway) }
        val e = assertFailsWith<ApiError.Http> { down.api(this).getClientPolicy() }
        assertEquals(502, e.status)
        assertTrue(e.isServerError)
        assertNull(e.code)

        val offline = FakeServer { throw IllegalStateException("connection refused") }
        assertFailsWith<ApiError.Offline> { offline.api(this).getClientPolicy() }
    }

    @Test
    fun anUndecodableSuccessIsADecodeError() = runTest {
        val server = FakeServer { json("""{"data":{"unexpected":true}}""") }
        assertFailsWith<ApiError.Decode> { server.api(this).getClientPolicy() }
    }

    @Test
    fun pathParametersAreEncodedAndQueriesBuilt() = runTest {
        val server = FakeServer { json("""{"data":[],"meta":{"hasMore":false,"hiddenRuns":[]}}""") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        api.listThreadMessages("t/1 2", limit = 20, before = "m9")
        val url = server.seen.single().data.url
        assertEquals("/api/threads/t%2F1%202/messages", url.encodedPath)
        assertEquals("20", url.parameters["limit"])
        assertEquals("m9", url.parameters["before"])
        assertNull(url.parameters["after"])
    }

    @Test
    fun aSealedRequestIsEncodedWithItsDiscriminator() = runTest {
        val server = FakeServer { json("""{"data":{"status":"approved","id":"ap1","decidedAt":"2026-01-01T00:00:00Z","decidedBy":"u1"}}""") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val result = api.decideApproval("ap1", DecideApprovalRequestApprove(payloadHash = "h"))
        assertEquals("approve", server.seen.single().bodyString("decision"))
        assertEquals("ap1", (result as DecideApprovalDataApproved).id)
    }

    @Test
    fun followAgentTurnParsesServerSentEvents() = runTest {
        val sse = "event: attached\ndata: {\"turnId\":\"t1\",\"threadId\":\"th1\"}\n\n: keepalive\n\nevent: done\ndata: {\"messageId\":null,\ndata: \"text\":\"hi\"}\n\n"
        val server = FakeServer { json(sse, HttpStatusCode.OK, HttpHeaders.ContentType to "text/event-stream") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val events = api.followAgentTurn("t1").toList()
        assertEquals(listOf("attached", "done"), events.map { it.event })
        assertEquals("{\"messageId\":null,\n\"text\":\"hi\"}", events[1].data)
        assertEquals("/api/agent/turns/t1/events", server.seen.single().path)
        assertEquals("1", server.seen.single().header("X-Liaison-Native"))
    }

    @Test
    fun aCollectorsOwnFailureIsNotReportedAsOffline() = runTest {
        // P1C-7: flow exception transparency; a throwing screen is its own bug, not the network.
        val sse = "event: attached\ndata: {}\n\nevent: done\ndata: {}\n\n"
        val server = FakeServer { json(sse, HttpStatusCode.OK, HttpHeaders.ContentType to "text/event-stream") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val e = assertFailsWith<IllegalArgumentException> {
            api.followAgentTurn("t1").collect { throw IllegalArgumentException("screen bug") }
        }
        assertEquals("screen bug", e.message)
        // Stopping early (first()) still works: cancellation is not wrapped either.
        assertEquals("attached", api.followAgentTurn("t1").first().event)
    }

    @Test
    fun aCallChunkGoesUpAsAudioWithItsHeaders() = runTest {
        val server = FakeServer { json("""{"data":{"seq":2,"stored":true}}""", HttpStatusCode.Created) }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val stored = api.uploadCallChunk("c1", "phone-1", 2, 1_700_000_000_123, 30_000, final = true, audio = ByteArray(1234))
        assertEquals(2L, stored.seq)
        val hit = server.seen.single()
        assertEquals("/api/calls/c1/chunks", hit.path)
        assertEquals("audio/mp4", hit.data.body.contentType?.toString())
        assertEquals("phone-1", hit.header("x-call-device"))
        assertEquals("2", hit.header("x-call-seq"))
        assertEquals("1700000000123", hit.header("x-call-captured-at"))
        assertEquals("30000", hit.header("x-call-duration-ms"))
        assertEquals("1", hit.header("x-call-final"))
        assertEquals(1234L, hit.data.body.contentLength)
    }

    @Test
    fun aSecretCardSubmitSendsItsValuesOnceAndLogsNone() = runTest {
        val secret = "typed-value-never-logged"
        val samples = GeneratedSamples.all.associateBy { it.name }
        val server = FakeServer { json(samples["SubmitSecretRequestResponse#0"]!!.json) }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        api.submitSecretRequest("x1", SubmitSecretRequestRequest(values = mapOf("apiKey" to secret), takeOver = true))
        val hit = server.seen.single()
        assertEquals("/api/secret-requests/x1/submit", hit.path)
        assertEquals("POST", hit.data.method.value)
        assertEquals(secret, hit.json["values"]!!.jsonObject["apiKey"]!!.jsonPrimitive.content)
        assertEquals("true", hit.bodyString("takeOver"))
        assertTrue(server.logger.lines.value.none { secret in it.message }, "the value is never logged")
    }

    @Test
    fun aRefusalKeepsItsTextDetailsSoTheCardCanNameWhoHoldsTheAccount() = runTest {
        val server = FakeServer {
            json(
                """{"error":{"code":"connection_held_by_member","message":"held","details":{"memberName":"Ada Lovelace","count":2,"nested":{"x":1}}}}""",
                HttpStatusCode.Conflict,
            )
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val e = assertFailsWith<ApiError.Http> { api.submitSecretRequest("x1", SubmitSecretRequestRequest(values = mapOf("password" to "p"))) }
        assertEquals("connection_held_by_member", e.code)
        assertEquals(mapOf("memberName" to "Ada Lovelace"), e.details, "only text details are kept")
    }

    @Test
    fun aRefusalWithoutDetailsHasNone() = runTest {
        val server = FakeServer { error(HttpStatusCode.Conflict, "secret_request_busy") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val e = assertFailsWith<ApiError.Http> { api.submitSecretRequest("x1", SubmitSecretRequestRequest(values = mapOf("apiKey" to "k"))) }
        assertEquals(emptyMap(), e.details)
    }

    @Test
    fun aSecretCardSubmitNeverPrintsItsValues() {
        val secret = "typed-value-never-printed"
        val request = SubmitSecretRequestRequest(values = mapOf("apiKey" to secret), takeOver = false)
        val printed = request.toString()
        assertTrue(secret !in printed, "toString redacts the values")
        assertTrue("values=<redacted>" in printed)
        assertTrue("takeOver=false" in printed, "the other fields still print")
        assertTrue(secret !in listOf(request).toString(), "nor when printed inside a collection")
    }

    @Test
    fun anApprovalEditCarriesTheVersionItStartedFromOnlyWhenGiven() = runTest {
        val samples = GeneratedSamples.all.associateBy { it.name }
        val server = FakeServer { json(samples["EditApprovalPayloadResponse#0"]!!.json) }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val fields = mapOf("message" to kotlinx.serialization.json.JsonPrimitive("hi"))
        api.editApprovalPayload("ap1", EditApprovalPayloadRequest(fields))
        api.editApprovalPayload("ap1", EditApprovalPayloadRequest(fields, payloadHash = "h1"))
        val (plain, based) = server.seen
        assertNull(plain.json["payloadHash"], "absent unless the caller gives it")
        assertEquals("h1", based.bodyString("payloadHash"))
    }

    /** A binary route answers bytes, not the envelope: it asks for any type and passes a Range on. */
    @Test
    fun binaryRoutesAnswerBytesAndPassTheRange() = runTest {
        val server = FakeServer {
            respond(
                byteArrayOf(7, 8),
                HttpStatusCode.PartialContent,
                headersOf(HttpHeaders.ContentType, "image/webp"),
            )
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val answer = api.getFileInline("f1", variant = "thumb", range = "bytes=0-1")
        assertEquals(206, answer.status)
        assertEquals(listOf<Byte>(7, 8), answer.bytes.toList())
        assertEquals("image/webp", answer.contentType)
        val hit = server.seen.single()
        assertEquals("bytes=0-1", hit.header(HttpHeaders.Range))
        assertEquals("*/*", hit.header(HttpHeaders.Accept))
        assertTrue(hit.path.endsWith("/api/files/f1/inline"), hit.path)
    }

    /** Calls every contract route once against answers synthesised from its schema. */
    @Test
    fun everyContractRouteHasATypedCallThatHitsIt() = runTest {
        val samples = GeneratedSamples.all.associateBy { it.name }
        fun response(op: String): String? = samples["${op.replaceFirstChar { it.uppercase() }}Response#0"]?.json
        fun request(type: String): String = samples["$type#0"]!!.json
        val server = FakeServer { seen ->
            // A literal segment wins over a parameter (`/dashboards/tables` is not `/dashboards/{id}`).
            val route = Routes.all.filter { r ->
                r.method == seen.data.method.value &&
                    Regex("^" + r.path.replace(Regex("\\{[^}]+}"), "[^/]+") + "$").matches(seen.path)
            }.minBy { r -> r.path.count { it == '{' } }
            when {
                route.successStatuses == listOf(204) -> noContent()
                route.operationId in setOf("getFileInline", "getMailProxiedImage") ->
                    respond(byteArrayOf(1, 2, 3), HttpStatusCode.OK, headersOf(HttpHeaders.ContentType, "image/png"))
                route.operationId in setOf("getDashboardBlockCsv", "getDashboardBlockRowsCsv") ->
                    respond(byteArrayOf(1, 2, 3), HttpStatusCode.OK, headersOf(HttpHeaders.ContentType, "text/csv"))
                route.operationId == "getDashboardPdf" ->
                    respond(byteArrayOf(1, 2, 3), HttpStatusCode.OK, headersOf(HttpHeaders.ContentType, "application/pdf"))
                route.operationId in setOf("followAgentTurn", "runMailboxJobTurn") ->
                    json("event: done\ndata: {}\n\n", HttpStatusCode.OK, HttpHeaders.ContentType to "text/event-stream")
                else -> json(response(route.operationId)!!, HttpStatusCode.fromValue(route.successStatuses.first()))
            }
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val j = ContractJson
        val calls: Map<String, suspend () -> Unit> = mapOf<String, suspend () -> Unit>(
            "getAgentStreamState" to { api.getAgentStreamState("th1") },
            "followAgentTurn" to { api.followAgentTurn("t1").toList() },
            "listApprovals" to { api.listApprovals(ApprovalsQuery.decidableByMe()) },
            "getApproval" to { api.getApproval("ap1") },
            "decideApproval" to { api.decideApproval("ap1", j.decodeFromString<DecideApprovalRequest>(request("DecideApprovalRequest"))) },
            "editApprovalPayload" to { api.editApprovalPayload("ap1", j.decodeFromString(request("EditApprovalPayloadRequest"))) },
            "getApprovalResult" to { api.getApprovalResult("ap1") },
            "listAttentionItems" to { api.listAttentionItems() },
            "markAttentionRead" to { api.markAttentionRead(j.decodeFromString(request("MarkAttentionReadRequest"))) },
            "login" to { api.login(j.decodeFromString(request("LoginRequest"))) },
            "logout" to { api.logout(j.decodeFromString(request("LogoutRequest"))) },
            "requestMagicLink" to { api.requestMagicLink(j.decodeFromString(request("RequestMagicLinkRequest"))) },
            "verifyMagicLink" to { api.verifyMagicLink(j.decodeFromString(request("VerifyMagicLinkRequest"))) },
            "refreshSession" to { api.refreshSession(j.decodeFromString(request("RefreshSessionRequest"))) },
            "verifyTotp" to { api.verifyTotp(j.decodeFromString(request("VerifyTotpRequest"))) },
            "createWsTicket" to { api.createWsTicket() },
            "getClientPolicy" to { api.getClientPolicy() },
            "confirmFileUpload" to { api.confirmFileUpload(j.decodeFromString(request("ConfirmFileUploadRequest"))) },
            "createUploadSession" to { api.createUploadSession(j.decodeFromString(request("CreateUploadSessionRequest"))) },
            "requestFileUpload" to { api.requestFileUpload(j.decodeFromString(request("RequestFileUploadRequest"))) },
            "getFileDownloadUrl" to { api.getFileDownloadUrl("f1") },
            "getFileMetadata" to { api.getFileMetadata("f1") },
            "deleteFile" to { api.deleteFile("f1") },
            "deletePushToken" to { api.deletePushToken(j.decodeFromString(request("DeletePushTokenRequest"))) },
            "registerPushToken" to { api.registerPushToken(j.decodeFromString(request("RegisterPushTokenRequest"))) },
            "unregisterPushDevice" to { api.unregisterPushDevice("lnr_1") },
            "listThreads" to { api.listThreads(limit = 10) },
            "createAgentDm" to { api.createAgentDm(j.decodeFromString(request("CreateAgentDmRequest"))) },
            "getThread" to { api.getThread("th1") },
            "listThreadMessages" to { api.listThreadMessages("th1") },
            "postThreadMessage" to { api.postThreadMessage("th1", j.decodeFromString(request("PostThreadMessageRequest"))) },
            "getOwnProfile" to { api.getOwnProfile() },
            "requestStepUpCode" to { api.requestStepUpCode(j.decodeFromString(request("RequestStepUpCodeRequest"))) },
            "deleteAccount" to { api.deleteAccount(j.decodeFromString(request("DeleteAccountRequest"))) },
            "deleteWorkspaceAndAccount" to { api.deleteWorkspaceAndAccount(j.decodeFromString(request("DeleteWorkspaceAndAccountRequest"))) },
            "getBadge" to { api.getBadge() },
            "syncBadge" to { api.syncBadge(j.decodeFromString(request("SyncBadgeRequest"))) },
            "postNotificationReceipt" to { api.postNotificationReceipt("lnr_1", j.decodeFromString(request("PostNotificationReceiptRequest"))) },
            "getCallsCapability" to { api.getCallsCapability() },
            "startCall" to { api.startCall("th1", j.decodeFromString(request("StartCallRequest"))) },
            "getCall" to { api.getCall("c1") },
            "stopCallTranscription" to { api.stopCallTranscription("c1", j.decodeFromString(request("StopCallTranscriptionRequest"))) },
            "joinCall" to { api.joinCall("c1", j.decodeFromString(request("JoinCallRequest"))) },
            "leaveCall" to { api.leaveCall("c1", j.decodeFromString(request("LeaveCallRequest"))) },
            "leaveCallByBeacon" to { api.leaveCallByBeacon(j.decodeFromString(request("LeaveCallByBeaconRequest"))) },
            "declineCall" to { api.declineCall("c1") },
            "endCall" to { api.endCall("c1") },
            "getMyCallRing" to { api.getMyCallRing("c1") },
            "ringCallMembers" to { api.ringCallMembers("c1", j.decodeFromString(request("RingCallMembersRequest"))) },
            "uploadCallChunk" to { api.uploadCallChunk("c1", "d1", 0, 1_700_000_000_000, 30_000, final = true, audio = ByteArray(4)) },
            "inviteCallGuest" to { api.inviteCallGuest("c1", j.decodeFromString(request("InviteCallGuestRequest"))) },
            "listCallGuests" to { api.listCallGuests("c1") },
            "withdrawCallGuest" to { api.withdrawCallGuest("c1", "l1") },
            "getCallTranscript" to { api.getCallTranscript("c1") },
            "getCallSummary" to { api.getCallSummary("c1") },
            "shareCallSummary" to { api.shareCallSummary("c1") },
            "getCallSettings" to { api.getCallSettings() },
            "updateCallSettings" to { api.updateCallSettings(j.decodeFromString(request("UpdateCallSettingsRequest"))) },
            "createThread" to { api.createThread(j.decodeFromString<CreateThreadRequest>(request("CreateThreadRequest"))) },
            "getThreadsUnreadCount" to { api.getThreadsUnreadCount() },
            "editThreadMessage" to { api.editThreadMessage("th1", "m1", j.decodeFromString<EditThreadMessageRequest>(request("EditThreadMessageRequest"))) },
            "deleteThreadMessage" to { api.deleteThreadMessage("th1", "m1") },
            "addMessageReaction" to { api.addMessageReaction("th1", "m1", j.decodeFromString<AddMessageReactionRequest>(request("AddMessageReactionRequest"))) },
            "removeMessageReaction" to { api.removeMessageReaction("th1", "m1", "x") },
            "listMessageReplies" to { api.listMessageReplies("th1", "m1") },
            "markRepliesRead" to { api.markRepliesRead("th1", "m1") },
            "addThreadParticipant" to { api.addThreadParticipant("th1", j.decodeFromString<AddThreadParticipantRequest>(request("AddThreadParticipantRequest"))) },
            "removeThreadParticipant" to { api.removeThreadParticipant("th1", "u1") },
            "markThreadRead" to { api.markThreadRead("th1", j.decodeFromString<MarkThreadReadRequest>(request("MarkThreadReadRequest"))) },
            "updateThreadState" to { api.updateThreadState("th1", j.decodeFromString<UpdateThreadStateRequest>(request("UpdateThreadStateRequest"))) },
            "searchMentions" to { api.searchMentions("pi") },
            "listMembers" to { api.listMembers(q = "pi") },
            "searchAll" to { api.searchAll("pi") },
            "searchPage" to { api.searchPage("pi", limit = 5) },
            "markAttentionReadBulk" to { api.markAttentionReadBulk(j.decodeFromString<MarkAttentionReadBulkRequest>(request("MarkAttentionReadBulkRequest"))) },
            "markAttentionUnread" to { api.markAttentionUnread(j.decodeFromString<MarkAttentionUnreadRequest>(request("MarkAttentionUnreadRequest"))) },
            "listNodeSessions" to { api.listNodeSessions("running") },
            "getNodeSession" to { api.getNodeSession("s1") },
            "listNodeSessionEvents" to { api.listNodeSessionEvents("s1", after = 0) },
            "sendNodeSessionCommand" to { api.sendNodeSessionCommand("s1", j.decodeFromString<SendNodeSessionCommandRequest>(request("SendNodeSessionCommandRequest"))) },
            "createNodeSession" to { api.createNodeSession(j.decodeFromString<CreateNodeSessionRequest>(request("CreateNodeSessionRequest"))) },
            "listMyNodes" to { api.listMyNodes() },
            "fileBugReport" to { api.fileBugReport(j.decodeFromString<FileBugReportRequest>(request("FileBugReportRequest"))) },
            "getBugReportForwarding" to { api.getBugReportForwarding() },
            "previewBugReportForward" to { api.previewBugReportForward(j.decodeFromString<PreviewBugReportForwardRequest>(request("PreviewBugReportForwardRequest"))) },
            "listBugReportDrafts" to { api.listBugReportDrafts() },
            "getBugReportDraft" to { api.getBugReportDraft("d1") },
            "discardBugReportDraft" to { api.discardBugReportDraft("d1") },
            "sendBugReportDraft" to { api.sendBugReportDraft("d1", j.decodeFromString<SendBugReportDraftRequest>(request("SendBugReportDraftRequest"))) },
            "getHomeBrief" to { api.getHomeBrief() },
            "getAssistCapabilities" to { api.getAssistCapabilities() },
            "transcribeAudio" to { api.transcribeAudio(byteArrayOf(1, 2, 3), "audio/mp4") },
            "cleanDictation" to { api.cleanDictation(j.decodeFromString<CleanDictationRequest>(request("CleanDictationRequest"))) },
            "proofreadText" to { api.proofreadText(j.decodeFromString<ProofreadTextRequest>(request("ProofreadTextRequest"))) },
            "listScopeRequests" to { api.listScopeRequests(status = "pending") },
            "getScopeRequest" to { api.getScopeRequest("sr1") },
            "decideScopeRequest" to { api.decideScopeRequest("sr1", j.decodeFromString<DecideScopeRequestRequest>(request("DecideScopeRequestRequest"))) },
            "getSecretRequest" to { api.getSecretRequest("x1") },
            "completeSecretRequest" to { api.completeSecretRequest("x1") },
            "authorizeSecretRequest" to { api.authorizeSecretRequest("x1", j.decodeFromString<AuthorizeSecretRequestRequest>(request("AuthorizeSecretRequestRequest"))) },
            "cancelSecretRequest" to { api.cancelSecretRequest("x1") },
            "submitSecretRequest" to { api.submitSecretRequest("x1", j.decodeFromString<SubmitSecretRequestRequest>(request("SubmitSecretRequestRequest"))) },
            "answerMailboxPlaintextRequest" to { api.answerMailboxPlaintextRequest("i1:r1", j.decodeFromString(request("AnswerMailboxPlaintextRequestRequest"))) },
            "answerMailboxSearchRequest" to { api.answerMailboxSearchRequest("i1:r1", j.decodeFromString(request("AnswerMailboxSearchRequestRequest"))) },
            "getFileInline" to { api.getFileInline("x1") },
            "listMailAccounts" to { api.listMailAccounts() },
            "setMailAccountVisibility" to { api.setMailAccountVisibility("x1", j.decodeFromString(request("SetMailAccountVisibilityRequest"))) },
            "listMailAccountAssignees" to { api.listMailAccountAssignees("x1") },
            "allowMailSenderImages" to { api.allowMailSenderImages("x1", j.decodeFromString(request("AllowMailSenderImagesRequest"))) },
            "syncMailAccount" to { api.syncMailAccount("x1") },
            "getMailAccountSyncStatus" to { api.getMailAccountSyncStatus("x1") },
            "checkMailCompose" to { api.checkMailCompose(j.decodeFromString(request("CheckMailComposeRequest"))) },
            "listMailConversations" to { api.listMailConversations() },
            "searchMailConversations" to { api.searchMailConversations(j.decodeFromString(request("SearchMailConversationsRequest"))) },
            "getMailConversation" to { api.getMailConversation("x1") },
            "updateMailConversation" to { api.updateMailConversation("x1", j.decodeFromString(request("UpdateMailConversationRequest"))) },
            "listMailDrafts" to { api.listMailDrafts() },
            "createMailDraft" to { api.createMailDraft(j.decodeFromString(request("CreateMailDraftRequest"))) },
            "deleteMailDraft" to { api.deleteMailDraft("x1") },
            "getMailDraft" to { api.getMailDraft("x1") },
            "updateMailDraft" to { api.updateMailDraft("x1", j.decodeFromString(request("UpdateMailDraftRequest"))) },
            "sendMailDraft" to { api.sendMailDraft("x1", j.decodeFromString(request("SendMailDraftRequest"))) },
            "getMailProxiedImage" to { api.getMailProxiedImage("https://example.com/a.png") },
            "listMailProviders" to { api.listMailProviders() },
            "setMailProviderEnabled" to { api.setMailProviderEnabled("gmail", j.decodeFromString(request("SetMailProviderEnabledRequest"))) },
            "armMailboxes" to { api.armMailboxes() },
            "enrollMailboxKeyring" to { api.enrollMailboxKeyring(j.decodeFromString(request("EnrollMailboxKeyringRequest"))) },
            "recordMailboxIntegrityAlarmCleared" to { api.recordMailboxIntegrityAlarmCleared(j.decodeFromString(request("RecordMailboxIntegrityAlarmClearedRequest"))) },
            "getMailboxKeyring" to { api.getMailboxKeyring() },
            "listMailboxClientJobs" to { api.listMailboxClientJobs() },
            "claimMailboxClientJob" to { api.claimMailboxClientJob("x1", j.decodeFromString(request("ClaimMailboxClientJobRequest"))) },
            "completeMailboxClientJob" to { api.completeMailboxClientJob("x1", j.decodeFromString(request("CompleteMailboxClientJobRequest"))) },
            "runMailboxJobTurn" to { api.runMailboxJobTurn(j.decodeFromString(request("RunMailboxJobTurnRequest"))).toList() },
            "getUserPreferences" to { api.getUserPreferences() },
            "resetMailbox" to { api.resetMailbox(j.decodeFromString(request("ResetMailboxRequest"))) },
            "addMailboxWrap" to { api.addMailboxWrap(j.decodeFromString(request("AddMailboxWrapRequest"))) },
            "deleteMailboxWrap" to { api.deleteMailboxWrap("x1") },
            "getMailboxWrapBlob" to { api.getMailboxWrapBlob("x1") },
            "getMailboxEncryptionSettings" to { api.getMailboxEncryptionSettings() },
            "makeMailboxPrivate" to { api.makeMailboxPrivate("a1") },
            "getMailboxTransparentProgress" to { api.getMailboxTransparentProgress("a1") },
            "startMailboxTransparent" to { api.startMailboxTransparent("a1", j.decodeFromString(request("StartMailboxTransparentRequest"))) },
            "listMailboxTransparentPending" to { api.listMailboxTransparentPending("a1", "messages") },
            "applyMailboxTransparentBatch" to { api.applyMailboxTransparentBatch("a1", j.decodeFromString(request("ApplyMailboxTransparentBatchRequest"))) },
            "applyMailboxTransparentFile" to { api.applyMailboxTransparentFile("a1", "f1", "ck", "fk", byteArrayOf(1)) },
            "finishMailboxTransparent" to { api.finishMailboxTransparent("a1") },
            "setMailboxEncryptionPolicy" to { api.setMailboxEncryptionPolicy(j.decodeFromString(request("SetMailboxEncryptionPolicyRequest"))) },
            "setMailboxEncryptionPreference" to { api.setMailboxEncryptionPreference(j.decodeFromString(request("SetMailboxEncryptionPreferenceRequest"))) },
            "getMailboxMigrationState" to { api.getMailboxMigrationState() },
            "listSealedMailboxMessages" to { api.listSealedMailboxMessages(ids = listOf("x1", "x2")) },
            "issueMailboxVerifyNonce" to { api.issueMailboxVerifyNonce() },
            "addToKnowledgeCollection" to { api.addToKnowledgeCollection("x1", j.decodeFromString(request("AddToKnowledgeCollectionRequest"))) },
            "archiveKnowledgeCollection" to { api.archiveKnowledgeCollection("x1") },
            "archiveKnowledgeDocument" to { api.archiveKnowledgeDocument("x1") },
            "archiveKnowledgeSourceLink" to { api.archiveKnowledgeSourceLink("x1") },
            "clearDashboardViewerState" to { api.clearDashboardViewerState("x1") },
            "createDashboard" to { api.createDashboard(j.decodeFromString(request("CreateDashboardRequest"))) },
            "createDashboardTable" to { api.createDashboardTable(j.decodeFromString(request("CreateDashboardTableRequest"))) },
            "createKnowledgeCollection" to { api.createKnowledgeCollection(j.decodeFromString(request("CreateKnowledgeCollectionRequest"))) },
            "createKnowledgeDocument" to { api.createKnowledgeDocument(j.decodeFromString(request("CreateKnowledgeDocumentRequest"))) },
            "createKnowledgeTag" to { api.createKnowledgeTag(j.decodeFromString(request("CreateKnowledgeTagRequest"))) },
            "deleteDashboard" to { api.deleteDashboard("x1") },
            "deleteDashboardTable" to { api.deleteDashboardTable("x1") },
            "deleteKnowledgeDocument" to { api.deleteKnowledgeDocument("x1") },
            "deleteKnowledgeSyncedSource" to { api.deleteKnowledgeSyncedSource("x1") },
            "discardUntouchedKnowledgeDocument" to { api.discardUntouchedKnowledgeDocument("x1") },
            "duplicateDashboard" to { api.duplicateDashboard("x1", j.decodeFromString(request("DuplicateDashboardRequest"))) },
            "getDashboard" to { api.getDashboard("x1") },
            "getDashboardBlockCsv" to { api.getDashboardBlockCsv("x1", "x1") },
            "getDashboardBlockData" to { api.getDashboardBlockData("x1", "x1") },
            "getDashboardBlockRows" to { api.getDashboardBlockRows("x1", "x1") },
            "getDashboardBlockRowsCsv" to { api.getDashboardBlockRowsCsv("x1", "x1") },
            "getDashboardFilterOptions" to { api.getDashboardFilterOptions("x1", "x1") },
            "getDashboardPdf" to { api.getDashboardPdf("x1") },
            "getDashboardSharing" to { api.getDashboardSharing("x1") },
            "getDashboardTable" to { api.getDashboardTable("x1") },
            "getDashboardTableSharing" to { api.getDashboardTableSharing("x1") },
            "getDashboardVersion" to { api.getDashboardVersion("x1", "x1") },
            "getDashboardViewerState" to { api.getDashboardViewerState("x1") },
            "getKnowledgeBacklinks" to { api.getKnowledgeBacklinks("x1") },
            "getKnowledgeDocument" to { api.getKnowledgeDocument("x1") },
            "getKnowledgeDocumentSharing" to { api.getKnowledgeDocumentSharing("x1") },
            "getKnowledgeFolderPage" to { api.getKnowledgeFolderPage("x1") },
            "getKnowledgeHome" to { api.getKnowledgeHome() },
            "getKnowledgeSourceLink" to { api.getKnowledgeSourceLink("x1") },
            "getKnowledgeSourcePolicy" to { api.getKnowledgeSourcePolicy("knowledge") },
            "getKnowledgeTrashEntry" to { api.getKnowledgeTrashEntry("x1") },
            "getKnowledgeTree" to { api.getKnowledgeTree() },
            "getKnowledgeVersion" to { api.getKnowledgeVersion("x1", "x1") },
            "listDashboardTableChanges" to { api.listDashboardTableChanges("x1") },
            "listDashboardTableRows" to { api.listDashboardTableRows("x1") },
            "listDashboardTables" to { api.listDashboardTables() },
            "listDashboardVersions" to { api.listDashboardVersions("x1") },
            "listDashboards" to { api.listDashboards() },
            "listKnowledgeCollections" to { api.listKnowledgeCollections() },
            "listKnowledgeDocuments" to { api.listKnowledgeDocuments() },
            "listKnowledgeShareMembers" to { api.listKnowledgeShareMembers() },
            "listKnowledgeShareRoles" to { api.listKnowledgeShareRoles() },
            "listKnowledgeSourceKinds" to { api.listKnowledgeSourceKinds() },
            "listKnowledgeSyncedSources" to { api.listKnowledgeSyncedSources() },
            "listKnowledgeTags" to { api.listKnowledgeTags() },
            "listKnowledgeTrash" to { api.listKnowledgeTrash() },
            "listKnowledgeVersions" to { api.listKnowledgeVersions("x1") },
            "moveKnowledgeDocument" to { api.moveKnowledgeDocument("x1", j.decodeFromString(request("MoveKnowledgeDocumentRequest"))) },
            "pickKnowledgePages" to { api.pickKnowledgePages() },
            "removeFromKnowledgeCollection" to { api.removeFromKnowledgeCollection("x1", j.decodeFromString(request("RemoveFromKnowledgeCollectionRequest"))) },
            "resolveKnowledgePages" to { api.resolveKnowledgePages(j.decodeFromString(request("ResolveKnowledgePagesRequest"))) },
            "restoreKnowledgeDocument" to { api.restoreKnowledgeDocument("x1") },
            "restoreKnowledgeVersion" to { api.restoreKnowledgeVersion("x1", "x1", j.decodeFromString(request("RestoreKnowledgeVersionRequest"))) },
            "saveUnappliedKnowledgeVersion" to { api.saveUnappliedKnowledgeVersion("x1", j.decodeFromString(request("SaveUnappliedKnowledgeVersionRequest"))) },
            "searchDashboardTableLinks" to { api.searchDashboardTableLinks() },
            "searchKnowledge" to { api.searchKnowledge(j.decodeFromString(request("SearchKnowledgeRequest"))) },
            "setDashboardSharing" to { api.setDashboardSharing("x1", j.decodeFromString(request("SetDashboardSharingRequest"))) },
            "setDashboardTableSharing" to { api.setDashboardTableSharing("x1", j.decodeFromString(request("SetDashboardTableSharingRequest"))) },
            "setDashboardViewerState" to { api.setDashboardViewerState("x1", j.decodeFromString(request("SetDashboardViewerStateRequest"))) },
            "setKnowledgeDocumentSharing" to { api.setKnowledgeDocumentSharing("x1", j.decodeFromString(request("SetKnowledgeDocumentSharingRequest"))) },
            "startKnowledgeFolderPage" to { api.startKnowledgeFolderPage("x1", j.decodeFromString(request("StartKnowledgeFolderPageRequest"))) },
            "trashKnowledgeDocument" to { api.trashKnowledgeDocument("x1") },
            "undoDashboardTableChange" to { api.undoDashboardTableChange("x1", "x1") },
            "updateDashboard" to { api.updateDashboard("x1", j.decodeFromString(request("UpdateDashboardRequest"))) },
            "updateDashboardTable" to { api.updateDashboardTable("x1", j.decodeFromString(request("UpdateDashboardTableRequest"))) },
            "updateKnowledgeCollection" to { api.updateKnowledgeCollection("x1", j.decodeFromString(request("UpdateKnowledgeCollectionRequest"))) },
            "updateKnowledgeDocument" to { api.updateKnowledgeDocument("x1", j.decodeFromString(request("UpdateKnowledgeDocumentRequest"))) },
            "updateKnowledgeSyncedSource" to { api.updateKnowledgeSyncedSource("x1", j.decodeFromString(request("UpdateKnowledgeSyncedSourceRequest"))) },
            "verifyKnowledgeDocument" to { api.verifyKnowledgeDocument("x1", j.decodeFromString(request("VerifyKnowledgeDocumentRequest"))) },
            "writeDashboardTableRows" to { api.writeDashboardTableRows("x1", j.decodeFromString(request("WriteDashboardTableRowsRequest"))) },
            "assignRole" to { api.assignRole("x1", j.decodeFromString(request("AssignRoleRequest"))) },
            "createInvite" to { api.createInvite(j.decodeFromString(request("CreateInviteRequest"))) },
            "createRole" to { api.createRole(j.decodeFromString(request("CreateRoleRequest"))) },
            "deactivateUser" to { api.deactivateUser("x1", j.decodeFromString(request("DeactivateUserRequest"))) },
            "deleteRole" to { api.deleteRole("x1") },
            "getAdminUser" to { api.getAdminUser("x1") },
            "getDimensionCatalog" to { api.getDimensionCatalog() },
            "getMediaAnalysisSettings" to { api.getMediaAnalysisSettings() },
            "getOrg" to { api.getOrg() },
            "getRole" to { api.getRole("x1") },
            "getScopeCatalog" to { api.getScopeCatalog() },
            "getUserDimensionGrants" to { api.getUserDimensionGrants("x1") },
            "getUserHiddenApps" to { api.getUserHiddenApps("x1") },
            "getVersionCheck" to { api.getVersionCheck() },
            "grantRoleDimension" to { api.grantRoleDimension("x1", j.decodeFromString(request("GrantRoleDimensionRequest"))) },
            "grantRoleScope" to { api.grantRoleScope("x1", j.decodeFromString(request("GrantRoleScopeRequest"))) },
            "grantUserDimension" to { api.grantUserDimension("x1", j.decodeFromString(request("GrantUserDimensionRequest"))) },
            "grantUserScope" to { api.grantUserScope("x1", j.decodeFromString(request("GrantUserScopeRequest"))) },
            "listAdminUsers" to { api.listAdminUsers() },
            "listRoles" to { api.listRoles() },
            "reactivateUser" to { api.reactivateUser("x1") },
            "removeRoleMember" to { api.removeRoleMember("x1", "x1") },
            "revokeRoleDimension" to { api.revokeRoleDimension("x1", "x1") },
            "revokeRoleScope" to { api.revokeRoleScope("x1", "x1") },
            "revokeUserDimension" to { api.revokeUserDimension("x1", "x1") },
            "revokeUserScope" to { api.revokeUserScope("x1", "x1") },
            "setUserHiddenApps" to { api.setUserHiddenApps("x1", j.decodeFromString(request("SetUserHiddenAppsRequest"))) },
            "getAiModels" to { api.getAiModels() },
            "getCreditBalance" to { api.getCreditBalance() },
            "getCreditUsage" to { api.getCreditUsage("x", "x", "x") },
            "getHistorySettings" to { api.getHistorySettings() },
            "getTranscriptionSettings" to { api.getTranscriptionSettings() },
            "listAiKeys" to { api.listAiKeys() },
            "listAvailableModels" to { api.listAvailableModels() },
            "listCreditTransactions" to { api.listCreditTransactions() },
            "setHistorySettings" to { api.setHistorySettings(j.decodeFromString(request("SetHistorySettingsRequest"))) },
            "setTranscriptionModel" to { api.setTranscriptionModel(j.decodeFromString(request("SetTranscriptionModelRequest"))) },
            "updateAiModels" to { api.updateAiModels(j.decodeFromString(request("UpdateAiModelsRequest"))) },
            "archiveAgent" to { api.archiveAgent("x1") },
            "createAgent" to { api.createAgent(j.decodeFromString(request("CreateAgentRequest"))) },
            "createMemory" to { api.createMemory(j.decodeFromString(request("CreateMemoryRequest"))) },
            "createRoutine" to { api.createRoutine(j.decodeFromString(request("CreateRoutineRequest"))) },
            "createSkill" to { api.createSkill(j.decodeFromString(request("CreateSkillRequest"))) },
            "deleteMemory" to { api.deleteMemory("x1", "x1") },
            "deleteRoutine" to { api.deleteRoutine("x1") },
            "deleteSkill" to { api.deleteSkill("x1") },
            "forkSkill" to { api.forkSkill("x1", j.decodeFromString(request("ForkSkillRequest"))) },
            "getAgent" to { api.getAgent("x1") },
            "getAgentActivity" to { api.getAgentActivity("x1") },
            "getAgentDefinition" to { api.getAgentDefinition("x1") },
            "getAgentKnowledge" to { api.getAgentKnowledge("x1") },
            "getAgentMemoryTree" to { api.getAgentMemoryTree("x1") },
            "getAgentSettings" to { api.getAgentSettings("x1") },
            "getAppSkill" to { api.getAppSkill("x1", "x1") },
            "listAgents" to { api.listAgents() },
            "listAppSkills" to { api.listAppSkills() },
            "listMemories" to { api.listMemories() },
            "listRoutineEvents" to { api.listRoutineEvents() },
            "listRoutineScopeOptions" to { api.listRoutineScopeOptions() },
            "listRoutineTemplates" to { api.listRoutineTemplates() },
            "listRoutines" to { api.listRoutines() },
            "listSkills" to { api.listSkills() },
            "searchAgents" to { api.searchAgents() },
            "toggleAppSkill" to { api.toggleAppSkill("x1", "x1", j.decodeFromString(request("ToggleAppSkillRequest"))) },
            "updateAgent" to { api.updateAgent("x1", j.decodeFromString(request("UpdateAgentRequest"))) },
            "updateMemory" to { api.updateMemory("x1", "x1", j.decodeFromString(request("UpdateMemoryRequest"))) },
            "updateRoutine" to { api.updateRoutine("x1", j.decodeFromString(request("UpdateRoutineRequest"))) },
            "updateSkill" to { api.updateSkill("x1", j.decodeFromString(request("UpdateSkillRequest"))) },
            "abortImportUpload" to { api.abortImportUpload("x1") },
            "completeImportUpload" to { api.completeImportUpload("x1") },
            "createImportUpload" to { api.createImportUpload(j.decodeFromString(request("CreateImportUploadRequest"))) },
            "getImport" to { api.getImport("x1") },
            "getImportUpload" to { api.getImportUpload("x1") },
            "getImportUploadConfig" to { api.getImportUploadConfig() },
            "getOrgExportDownload" to { api.getOrgExportDownload("x1") },
            "listImportKinds" to { api.listImportKinds() },
            "listImportTransforms" to { api.listImportTransforms() },
            "listImports" to { api.listImports() },
            "listOrgExports" to { api.listOrgExports() },
            "previewImport" to { api.previewImport(j.decodeFromString(request("PreviewImportRequest"))) },
            "signImportUploadParts" to { api.signImportUploadParts("x1", j.decodeFromString(request("SignImportUploadPartsRequest"))) },
            "startImport" to { api.startImport(j.decodeFromString(request("StartImportRequest"))) },
            "startImportPreview" to { api.startImportPreview("x1") },
            "startOrgExport" to { api.startOrgExport() },
            "undoImport" to { api.undoImport("x1") },
            "archiveDocumentTemplate" to { api.archiveDocumentTemplate("x1") },
            "createDocumentTemplateRule" to { api.createDocumentTemplateRule(j.decodeFromString(request("CreateDocumentTemplateRuleRequest"))) },
            "deleteDocumentTemplateRule" to { api.deleteDocumentTemplateRule("x1") },
            "getDocumentTemplate" to { api.getDocumentTemplate("x1") },
            "getDocumentTemplateRule" to { api.getDocumentTemplateRule("x1") },
            "getMcpConnectInfo" to { api.getMcpConnectInfo() },
            "listDocumentRecordTypes" to { api.listDocumentRecordTypes() },
            "listDocumentTemplateRules" to { api.listDocumentTemplateRules() },
            "listDocumentTemplates" to { api.listDocumentTemplates() },
            "listRecordDocumentTemplates" to { api.listRecordDocumentTemplates("app1", "item") },
            "printRecordDocuments" to { api.printRecordDocuments(j.decodeFromString(request("PrintRecordDocumentsRequest"))) },
            "previewDocumentTemplate" to { api.previewDocumentTemplate("x1", j.decodeFromString(request("PreviewDocumentTemplateRequest"))) },
            "revokeComputer" to { api.revokeComputer("x1") },
            "updateDocumentTemplateRule" to { api.updateDocumentTemplateRule("x1", j.decodeFromString(request("UpdateDocumentTemplateRuleRequest"))) },
            "disconnectConnectionAccount" to { api.disconnectConnectionAccount("x1") },
            "getOrgUsage" to { api.getOrgUsage() },
            "listConnectionAccounts" to { api.listConnectionAccounts("x1", "x1") },
            "listMcpClientConnections" to { api.listMcpClientConnections() },
            "revokeMcpClientConnection" to { api.revokeMcpClientConnection("x1") },
            "saveConnectionCredentials" to { api.saveConnectionCredentials("x1", "x1", j.decodeFromString(request("SaveConnectionCredentialsRequest"))) },
            "setMediaAnalysisSettings" to { api.setMediaAnalysisSettings(j.decodeFromString(request("SetMediaAnalysisSettingsRequest"))) },
            "addContactGroupMembers" to { api.addContactGroupMembers("gr1", j.decodeFromString(request("AddContactGroupMembersRequest"))) },
            "addTrustedSender" to { api.addTrustedSender(j.decodeFromString(request("AddTrustedSenderRequest"))) },
            "archiveContactAddress" to { api.archiveContactAddress("id1", "ad1") },
            "createCompany" to { api.createCompany(j.decodeFromString(request("CreateCompanyRequest"))) },
            "createContactGroup" to { api.createContactGroup(j.decodeFromString(request("CreateContactGroupRequest"))) },
            "decideClientAction" to { api.decideClientAction(j.decodeFromString(request("DecideClientActionRequest"))) },
            "deleteCompany" to { api.deleteCompany("id1") },
            "deleteContact" to { api.deleteContact("id1") },
            "endPortalAccess" to { api.endPortalAccess("id1", j.decodeFromString(request("EndPortalAccessRequest"))) },
            "getClientActionDocument" to { api.getClientActionDocument(j.decodeFromString(request("GetClientActionDocumentRequest"))) },
            "getCompany" to { api.getCompany("id1") },
            "getCompanyActivity" to { api.getCompanyActivity("id1") },
            "getContact" to { api.getContact("id1") },
            "getContactActivity" to { api.getContactActivity("id1") },
            "getContactSharing" to { api.getContactSharing("id1") },
            "getMyClientActionLink" to { api.getMyClientActionLink("id1") },
            "invitePortalPerson" to { api.invitePortalPerson("id1", j.decodeFromString(request("InvitePortalPersonRequest"))) },
            "linkCompanyContacts" to { api.linkCompanyContacts("id1", j.decodeFromString(request("LinkCompanyContactsRequest"))) },
            "listCompanies" to { api.listCompanies(1, 1) },
            "listContactAddresses" to { api.listContactAddresses("id1") },
            "listContactGroups" to { api.listContactGroups() },
            "listContacts" to { api.listContacts(1, 1) },
            "listGroupsOfContact" to { api.listGroupsOfContact("id1") },
            "listPortalAccessLog" to { api.listPortalAccessLog("id1") },
            "listPortalPeople" to { api.listPortalPeople("id1") },
            "listSimilarCompanies" to { api.listSimilarCompanies() },
            "listTrustedSenders" to { api.listTrustedSenders() },
            "markClientActionSeen" to { api.markClientActionSeen(j.decodeFromString(request("MarkClientActionSeenRequest"))) },
            "markContactAddressStale" to { api.markContactAddressStale("id1", "ad1", j.decodeFromString(request("MarkContactAddressStaleRequest"))) },
            "mergeContacts" to { api.mergeContacts(j.decodeFromString(request("MergeContactsRequest"))) },
            "openClientAction" to { api.openClientAction("to1") },
            "openCompanyDiscussion" to { api.openCompanyDiscussion("id1") },
            "openContactDiscussion" to { api.openContactDiscussion("id1") },
            "removeTrustedSender" to { api.removeTrustedSender("id1") },
            "sendClientActionCode" to { api.sendClientActionCode("to1") },
            "unlinkCompanyContacts" to { api.unlinkCompanyContacts("id1", j.decodeFromString(request("LinkCompanyContactsRequest"))) },
            "updateContact" to { api.updateContact("id1", j.decodeFromString(request("UpdateContactRequest"))) },
            "verifyClientActionCode" to { api.verifyClientActionCode(j.decodeFromString(request("VerifyClientActionCodeRequest"))) },
            "verifyContactAddress" to { api.verifyContactAddress("id1", "ad1", j.decodeFromString(request("VerifyContactAddressRequest"))) },
            "addContactAddress" to { api.addContactAddress("id1", j.decodeFromString(request("AddContactAddressRequest"))) },
            "addProjectStatus" to { api.addProjectStatus("pr1", j.decodeFromString(request("AddProjectStatusRequest"))) },
            "addTaskChecklistItems" to { api.addTaskChecklistItems("pr1", "ta1", j.decodeFromString(request("AddTaskChecklistItemsRequest"))) },
            "archiveProject" to { api.archiveProject("pr1") },
            "createProject" to { api.createProject(j.decodeFromString(request("CreateProjectRequest"))) },
            "createTask" to { api.createTask("pr1", j.decodeFromString(request("CreateTaskRequest"))) },
            "deleteContactGroup" to { api.deleteContactGroup("id1") },
            "deleteProjectStatus" to { api.deleteProjectStatus("pr1", "st1") },
            "deleteTask" to { api.deleteTask("pr1", "ta1") },
            "getClientActionSigning" to { api.getClientActionSigning() },
            "getCompanySharing" to { api.getCompanySharing("id1") },
            "getDealBoard" to { api.getDealBoard("pr1") },
            "getPortalSettings" to { api.getPortalSettings() },
            "getPortalSignIn" to { api.getPortalSignIn("id1") },
            "getProject" to { api.getProject("pr1") },
            "getProjectFields" to { api.getProjectFields("pr1") },
            "getProjectTimePlan" to { api.getProjectTimePlan("pr1") },
            "getTask" to { api.getTask("pr1", "ta1") },
            "getTaskChecklist" to { api.getTaskChecklist("pr1", "ta1") },
            "listCompanyWaitingApprovals" to { api.listCompanyWaitingApprovals("id1") },
            "listContactGroupMembers" to { api.listContactGroupMembers("id1") },
            "listInvolvedTasks" to { api.listInvolvedTasks() },
            "listPortalLogReaders" to { api.listPortalLogReaders("id1") },
            "listPortalShares" to { api.listPortalShares("id1") },
            "listProjectReleases" to { api.listProjectReleases() },
            "listProjectTasks" to { api.listProjectTasks("pr1") },
            "listProjects" to { api.listProjects() },
            "listShareMembers" to { api.listShareMembers() },
            "listShareRoles" to { api.listShareRoles() },
            "migrateProjectStatusTasks" to { api.migrateProjectStatusTasks("pr1", "st1", j.decodeFromString(request("MigrateProjectStatusTasksRequest"))) },
            "moveTask" to { api.moveTask("pr1", "ta1", j.decodeFromString(request("MoveTaskRequest"))) },
            "previewPortalPerson" to { api.previewPortalPerson("id1", "us1") },
            "removeContactGroupMembers" to { api.removeContactGroupMembers("id1", j.decodeFromString(request("RemoveContactGroupMembersRequest"))) },
            "removePortalPerson" to { api.removePortalPerson("id1", "us1") },
            "removeTaskChecklistItem" to { api.removeTaskChecklistItem("pr1", "ta1", "it1") },
            "renameContactGroup" to { api.renameContactGroup("id1", j.decodeFromString(request("RenameContactGroupRequest"))) },
            "reorderProjectStatuses" to { api.reorderProjectStatuses("pr1", j.decodeFromString(request("ReorderProjectStatusesRequest"))) },
            "requestClientActionHelp" to { api.requestClientActionHelp(j.decodeFromString(request("RequestClientActionHelpRequest"))) },
            "resetPortalPersonTotp" to { api.resetPortalPersonTotp("id1", "us1") },
            "resolveContact" to { api.resolveContact(j.decodeFromString(request("ResolveContactRequest"))) },
            "restorePortalAccess" to { api.restorePortalAccess("id1") },
            "restoreProject" to { api.restoreProject("pr1") },
            "restoreTask" to { api.restoreTask("pr1", "ta1") },
            "setCompanySharing" to { api.setCompanySharing("id1", j.decodeFromString(request("SetCompanySharingRequest"))) },
            "setContactSharing" to { api.setContactSharing("id1", j.decodeFromString(request("SetContactSharingRequest"))) },
            "setPortalSettings" to { api.setPortalSettings(j.decodeFromString(request("SetPortalSettingsRequest"))) },
            "setPortalShare" to { api.setPortalShare("id1", j.decodeFromString(request("SetPortalShareRequest"))) },
            "setPortalSignIn" to { api.setPortalSignIn("id1", j.decodeFromString(request("SetPortalSignInRequest"))) },
            "setProjectFields" to { api.setProjectFields("pr1", j.decodeFromString(request("SetProjectFieldsRequest"))) },
            "setProjectValidationLevels" to { api.setProjectValidationLevels("pr1", j.decodeFromString(request("SetProjectValidationLevelsRequest"))) },
            "setTaskChecklistValidations" to { api.setTaskChecklistValidations("pr1", "ta1", j.decodeFromString(request("SetTaskChecklistValidationsRequest"))) },
            "showPortalPersonWholeCompany" to { api.showPortalPersonWholeCompany("id1", "us1") },
            "updateCompany" to { api.updateCompany("id1", j.decodeFromString(request("UpdateCompanyRequest"))) },
            "updateContactAddress" to { api.updateContactAddress("id1", "ai1", j.decodeFromString(request("UpdateContactAddressRequest"))) },
            "updateProject" to { api.updateProject("pr1", j.decodeFromString(request("UpdateProjectRequest"))) },
            "updateProjectStatus" to { api.updateProjectStatus("pr1", "st1", j.decodeFromString(request("UpdateProjectStatusRequest"))) },
            "updateTask" to { api.updateTask("pr1", "ta1", j.decodeFromString(request("UpdateTaskRequest"))) },
            "updateTaskChecklistItem" to { api.updateTaskChecklistItem("pr1", "ta1", "it1", j.decodeFromString(request("UpdateTaskChecklistItemRequest"))) },
            "createKnowledgeSourceLink" to { api.createKnowledgeSourceLink(j.decodeFromString(request("CreateKnowledgeSourceLinkRequest"))) },
            "createKnowledgeSyncedSource" to { api.createKnowledgeSyncedSource(j.decodeFromString(request("CreateKnowledgeSyncedSourceRequest"))) },
            "runKnowledgeSyncedSourceNow" to { api.runKnowledgeSyncedSourceNow("id1") },
            "listFiles" to { api.listFiles() },
            "getFileDelivery" to { api.getFileDelivery() },
            "moveFilesToParent" to { api.moveFilesToParent(j.decodeFromString(request("MoveFilesToParentRequest"))) },
            "enableRoutineTemplate" to { api.enableRoutineTemplate("ap1", "ke1", j.decodeFromString(request("EnableRoutineTemplateRequest"))) },
            "runRoutineNow" to { api.runRoutineNow("id1", j.decodeFromString(request("RunRoutineNowRequest"))) },
            "listRoutineRuns" to { api.listRoutineRuns("id1") },
            "getRoutineRunTranscript" to { api.getRoutineRunTranscript("id1", "ru1") },
            "removeAgentAvatar" to { api.removeAgentAvatar("ag1") },
            "setAgentAvatar" to { api.setAgentAvatar("ag1", byteArrayOf(1, 2, 3), "image/png") },
            "getAgentMemoryFile" to { api.getAgentMemoryFile("ag1") },
            "updateAgentMemoryFile" to { api.updateAgentMemoryFile("ag1", j.decodeFromString(request("UpdateAgentMemoryFileRequest"))) },
            "forgetAgentConversation" to { api.forgetAgentConversation("ag1", j.decodeFromString(request("ForgetAgentConversationRequest"))) },
            "searchAgentMemory" to { api.searchAgentMemory("ag1") },
            "getLiaisonTeamSettings" to { api.getLiaisonTeamSettings() },
            "setLiaisonTeamSettings" to { api.setLiaisonTeamSettings(j.decodeFromString(request("SetLiaisonTeamSettingsRequest"))) },
            "getSystemHealth" to { api.getSystemHealth() },
            "renameAdminUser" to { api.renameAdminUser("id1", j.decodeFromString(request("RenameAdminUserRequest"))) },
            "mergeImportedUser" to { api.mergeImportedUser("id1", j.decodeFromString(request("MergeImportedUserRequest"))) },
            "listExportableApps" to { api.listExportableApps() },
            "updateOrg" to { api.updateOrg(j.decodeFromString(request("UpdateOrgRequest"))) },
            "listOrgApps" to { api.listOrgApps() },
            "setOrgAppAccess" to { api.setOrgAppAccess("ap1", j.decodeFromString(request("SetOrgAppAccessRequest"))) },
            "disableOrgApp" to { api.disableOrgApp("ap1") },
            "enableOrgApp" to { api.enableOrgApp("ap1") },
            "removeOrgApp" to { api.removeOrgApp("ap1") },
            "redeemConnectionHandoff" to { api.redeemConnectionHandoff(j.decodeFromString(request("RedeemConnectionHandoffRequest"))) },
            "authorizeConnection" to { api.authorizeConnection("ap1", "co1", j.decodeFromString(request("AuthorizeConnectionRequest"))) },
            "getConnectionOAuthClient" to { api.getConnectionOAuthClient("ap1", "co1") },
            "setConnectionOAuthClient" to { api.setConnectionOAuthClient("ap1", "co1", j.decodeFromString(request("SetConnectionOAuthClientRequest"))) },
            "reconcileConnection" to { api.reconcileConnection("ap1", "co1") },
            "listAppCatalog" to { api.listAppCatalog() },
            "listAppCatalogConnections" to { api.listAppCatalogConnections() },
            "listAppDimensions" to { api.listAppDimensions() },
            "listAppDimensionValues" to { api.listAppDimensionValues("di1") },
            "listEnabledAppFeatures" to { api.listEnabledAppFeatures() },
            "listAppConnectionViews" to { api.listAppConnectionViews("ap1") },
            "listAppAdminFeatures" to { api.listAppAdminFeatures("ap1") },
            "listMcpManagerConnections" to { api.listMcpManagerConnections() },
            "createMcpManagerConnection" to { api.createMcpManagerConnection(j.decodeFromString(request("CreateMcpManagerConnectionRequest"))) },
            "deleteMcpManagerConnection" to { api.deleteMcpManagerConnection("id1") },
            "getMcpManagerConnection" to { api.getMcpManagerConnection("id1") },
            "updateMcpManagerConnection" to { api.updateMcpManagerConnection("id1", j.decodeFromString(request("UpdateMcpManagerConnectionRequest"))) },
            "getMcpManagerConnectionAccess" to { api.getMcpManagerConnectionAccess("id1") },
            "setMcpManagerConnectionAccess" to { api.setMcpManagerConnectionAccess("id1", j.decodeFromString(request("SetMcpManagerConnectionAccessRequest"))) },
            "listMcpManagerConnectionAudit" to { api.listMcpManagerConnectionAudit("id1") },
            "disableMcpManagerConnection" to { api.disableMcpManagerConnection("id1") },
            "enableMcpManagerConnection" to { api.enableMcpManagerConnection("id1") },
            "startMcpManagerOAuth" to { api.startMcpManagerOAuth("id1", j.decodeFromString(request("StartMcpManagerOAuthRequest"))) },
            "listMcpManagerToolPolicies" to { api.listMcpManagerToolPolicies("id1") },
            "setMcpManagerToolPolicy" to { api.setMcpManagerToolPolicy("id1", j.decodeFromString(request("SetMcpManagerToolPolicyRequest"))) },
            "setMcpManagerToolPolicies" to { api.setMcpManagerToolPolicies("id1", j.decodeFromString(request("SetMcpManagerToolPoliciesRequest"))) },
            "testMcpManagerConnection" to { api.testMcpManagerConnection("id1") },
            "listMcpManagerConnectionTools" to { api.listMcpManagerConnectionTools("id1") },
            "getMcpManagerConnectionUsage" to { api.getMcpManagerConnectionUsage("id1") },
            "redeemMcpManagerOAuthHandoff" to { api.redeemMcpManagerOAuthHandoff(j.decodeFromString(request("RedeemMcpManagerOAuthHandoffRequest"))) },
            "probeMcpServer" to { api.probeMcpServer(j.decodeFromString(request("ProbeMcpServerRequest"))) },
            "saveAiKey" to { api.saveAiKey(j.decodeFromString(request("SaveAiKeyRequest"))) },
            "deleteAiKey" to { api.deleteAiKey("pr1") },
            "revalidateAiKey" to { api.revalidateAiKey("pr1") },
            "removeAiModel" to { api.removeAiModel("ke1") },
            "listOpenRouterCatalogue" to { api.listOpenRouterCatalogue() },
            "addOpenRouterModel" to { api.addOpenRouterModel(j.decodeFromString(request("AddOpenRouterModelRequest"))) },
            "addAiServer" to { api.addAiServer(j.decodeFromString(request("AddAiServerRequest"))) },
            "removeAiServer" to { api.removeAiServer("id1") },
            "getAppSettingsOrg" to { api.getAppSettings("tickets", AppSettingsScope.ORG) },
            "getAppSettingsUser" to { api.getAppSettings("tickets", AppSettingsScope.USER) },
            "getAppSettingsSections" to { api.getAppSettingsSections("tickets") },
            "patchAppSettingsOrg" to { api.patchAppSettings("tickets", AppSettingsScope.ORG, j.parseToJsonElement("""{"path":"a","value":1}""")) },
            "patchAppSettingsUser" to { api.patchAppSettings("tickets", AppSettingsScope.USER, j.parseToJsonElement("""{"path":"a","value":1}""")) },
            "runAppSettingsTool" to { api.runAppSettingsTool("tickets", "categories.list") },
            "listAddonManifests" to { api.listAddonManifests() },
            "listSlotPanels" to { api.listSlotPanels("ticket:detail:panel", forTool = "invoicing:run") },
            "listAppStoreCatalog" to { api.listAppStoreCatalog() },
            "getAppStoreInstallPermission" to { api.getAppStoreInstallPermission() },
            "installAppStoreApp" to { api.installAppStoreApp("ex1") },
            "previewAppStoreUpgrade" to { api.previewAppStoreUpgrade("ex1") },
            "applyAppStoreUpgrade" to { api.applyAppStoreUpgrade("ex1", j.decodeFromString(request("ApplyAppStoreUpgradeRequest"))) },
            "rollbackAppStoreApp" to { api.rollbackAppStoreApp("ex1") },
            "getAppStoreOutbound" to { api.getAppStoreOutbound("ex1") },
            "setAppStoreOutbound" to { api.setAppStoreOutbound("ex1", j.decodeFromString(request("SetAppStoreOutboundRequest"))) },
            "setAppStoreUiApproval" to { api.setAppStoreUiApproval("ex1", j.decodeFromString(request("SetAppStoreUiApprovalRequest"))) },
            "validateInvite" to { api.validateInvite("tok1") },
            "joinWithInvite" to { api.joinWithInvite(j.decodeFromString(request("JoinWithInviteRequest"))) },
            "requestPasswordReset" to { api.requestPasswordReset(j.decodeFromString(request("RequestMagicLinkRequest"))) },
            "confirmPasswordReset" to { api.confirmPasswordReset(j.decodeFromString(request("ConfirmPasswordResetRequest"))) },
            "setupTotp" to { api.setupTotp(j.decodeFromString(request("DeleteAccountRequest"))) },
            "confirmTotp" to { api.confirmTotp(j.decodeFromString(request("ConfirmTotpRequest"))) },
            "getNotificationSettings" to { api.getNotificationSettings() },
            "updateNotificationSettings" to { api.updateNotificationSettings(j.decodeFromString(request("UpdateNotificationSettingsRequest"))) },
            "getNotificationConversations" to { api.getNotificationConversations() },
            "getOnCall" to { api.getOnCall() },
            "setOnCall" to { api.setOnCall(j.decodeFromString(request("SetOnCallRequest"))) },
            "setOwnHiddenApps" to { api.setOwnHiddenApps(j.decodeFromString(request("SetUserHiddenAppsRequest"))) },
            "getConnectionSettings" to { api.getConnectionSettings("ca1") },
            "openEntityDiscussion" to { api.openEntityDiscussion(j.decodeFromString(request("OpenEntityDiscussionRequest"))) },
            "getGoogleIntegration" to { api.getGoogleIntegration() },
            "removeGoogleIntegration" to { api.removeGoogleIntegration() },
        ) + Routes.all.filter { it.path.startsWith("/api/app-tools/") }.associate<RouteSpec, String, suspend () -> Unit> { r ->
            r.operationId to { api.runAppTool(r) }
        }
        assertEquals(Routes.all.map { it.operationId }.toSet(), calls.keys, "one typed call per contract route")
        for (route in Routes.all) {
            val before = server.seen.size
            calls.getValue(route.operationId)()
            val hit = server.seen.drop(before).single()
            assertEquals(route.method, hit.data.method.value, route.operationId)
            val expectAuth = route.auth != RouteAuth.NONE
            assertEquals(expectAuth, hit.header(HttpHeaders.Authorization) != null, "${route.operationId} credential")
        }
    }
}
