// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.api

import io.ktor.client.plugins.cookies.HttpCookies
import io.ktor.client.plugins.pluginOrNull
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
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

    /** Calls every contract route once against answers synthesised from its schema. */
    @Test
    fun everyContractRouteHasATypedCallThatHitsIt() = runTest {
        val samples = GeneratedSamples.all.associateBy { it.name }
        fun response(op: String): String? = samples["${op.replaceFirstChar { it.uppercase() }}Response#0"]?.json
        fun request(type: String): String = samples["$type#0"]!!.json
        val server = FakeServer { seen ->
            val route = Routes.all.first { r ->
                r.method == seen.data.method.value &&
                    Regex("^" + r.path.replace(Regex("\\{[^}]+}"), "[^/]+") + "$").matches(seen.path)
            }
            when {
                route.successStatuses == listOf(204) -> noContent()
                route.operationId == "followAgentTurn" ->
                    json("event: done\ndata: {}\n\n", HttpStatusCode.OK, HttpHeaders.ContentType to "text/event-stream")
                else -> json(response(route.operationId)!!, HttpStatusCode.fromValue(route.successStatuses.first()))
            }
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val j = ContractJson
        val calls: Map<String, suspend () -> Unit> = mapOf(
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
            "applyCallFollowup" to { api.applyCallFollowup("c1", 0, j.decodeFromString(request("ApplyCallFollowupRequest"))) },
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
        )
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
