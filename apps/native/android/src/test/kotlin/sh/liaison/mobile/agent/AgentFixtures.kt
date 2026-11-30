// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import sh.liaison.core.log.NoopLogger
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetSecretRequestData
import sh.liaison.core.contract.ListApprovalsDataItem
import sh.liaison.core.contract.ListBugReportDraftsDataItem
import sh.liaison.core.contract.ListScopeRequestsDataItem
import sh.liaison.core.platform.InMemorySecureStore
import sh.liaison.core.platform.ClientInfo
import sh.liaison.core.platform.ClientPlatform
import sh.liaison.core.server.ServerConnection
import sh.liaison.mobile.FakeLiaison
import sh.liaison.mobile.SERVER
import sh.liaison.mobile.json

/** Sample approvals, access requests, secret cards and reports: test data, not app copy. */
object AgentFixtures {
    const val NOW = 1_764_500_000_000L // 2025-11-30T10:53:20Z, pinned so ages and expiry lines do not drift

    fun iso(ms: Long): String = java.time.Instant.ofEpochMilli(ms).toString()

    fun approvalJson(
        id: String,
        hash: String = "h-$id-1",
        title: String = "Reply to Ada Martin on ticket-1042",
        lines: List<String> = listOf("To: ada.martin@example.com", "We are sending a replacement today; it should arrive on Friday."),
        requester: String = "Claire's agent",
        requesterKind: String = "agent",
        expiresInMin: Long = 600,
        bundle: String? = null,
        position: Int? = null,
        editable: Boolean = true,
        /** As the server serves it: `pending` for a decidable row, `deferred` for a sequence's later step. */
        status: String = "pending",
        body: String = "We are sending a replacement today.",
    ): String {
        val linesJson = lines.joinToString(",") { "\"${it.replace("\"", "\\\"")}\"" }
        val bundleJson = if (bundle != null) ",\"bundleId\":\"$bundle\",\"bundlePosition\":$position" else ""
        val fields = if (editable) """[{"field":"body","label":"Message","widget":"richtext"},{"field":"to","label":"To","widget":"email-list"}]""" else "[]"
        return """{"id":"$id","handle":"ap-$id","status":"$status","toolName":"tickets__reply","payloadHash":"$hash",
          "createdAt":"${iso(NOW - 12 * 60_000)}","expiresAt":"${iso(NOW + expiresInMin * 60_000)}",
          "currentPayload":{"body":"$body","to":["ada.martin@example.com"]},
          "editableFields":$fields,"notifyUserIds":["u1"],"originatingThreadId":"t1","threadId":"t1",
          "requestedBy":{"id":"ag1"},"requester":{"id":"ag1","kind":"$requesterKind","name":"$requester"},
          "summary":{"kind":"reply","title":"$title","lines":[$linesJson]}$bundleJson}"""
    }

    fun approval(
        id: String,
        hash: String = "h-$id-1",
        expiresInMin: Long = 600,
        editable: Boolean = true,
        body: String = "We are sending a replacement today.",
    ): ListApprovalsDataItem =
        ContractJson.decodeFromString(ListApprovalsDataItem.serializer(), approvalJson(id, hash, expiresInMin = expiresInMin, editable = editable, body = body))

    fun accessJson(id: String) =
        """{"id":"$id","orgId":"o1","createdAt":"${iso(NOW - 5 * 60_000)}","updatedAt":"${iso(NOW - 5 * 60_000)}","requestedBy":"ag2",
          "requestedByName":"Lucas Pereira","requestedByType":"agent","agentName":"Lucas's agent","requestedScopes":["shopify:orders:read"],
          "status":"pending","targetUserId":"u2","reason":"To answer the order status questions in Support",
          "summary":{"title":"Shopify","lines":["Read orders"]}}"""

    fun access(id: String): ListScopeRequestsDataItem = ContractJson.decodeFromString(ListScopeRequestsDataItem.serializer(), accessJson(id))

    fun secretJson(id: String, kind: String = "oauth_connect", status: String = "pending", canSubmit: Boolean = true, hint: String? = null) =
        """{"id":"$id","kind":"$kind","target":{"app":"Google Calendar","connection":"default"},"title":"Connect Google Calendar","status":"$status",
          "hint":${hint?.let { "\"$it\"" } ?: "null"},"requestedBy":"u1","agentId":"ag1","threadId":"t1","createdAt":"${iso(NOW)}","expiresAt":"${iso(NOW + 3_600_000)}",
          "completedAt":null,"canSubmit":$canSubmit,"canCancel":true,
          "fields":[{"name":"apiKey","secret":true,"required":true}],
          "destination":[{"name":"app","value":"Google Calendar"},{"name":"mode","value":"Your own"}],"fixed":{},
          "agentName":"Ada's agent","requesterName":"Ada Lovelace","connect":{"provider":"google"},"guide":null}"""

    fun secret(id: String, kind: String = "oauth_connect", status: String = "pending", canSubmit: Boolean = true, hint: String? = null): GetSecretRequestData =
        ContractJson.decodeFromString(GetSecretRequestData.serializer(), secretJson(id, kind, status, canSubmit, hint))

    fun draftJson(id: String, sent: String? = null) =
        """{"draftId":"$id","attachmentsNotSent":[{"filename":"screen-recording.mp4","reason":"too_large"}],"createdAt":"${iso(NOW)}","digest":"dg-$id","sentMessageId":${sent?.let { "\"$it\"" } ?: "null"},
          "data":{"version":"1","edition":"self-hosted","reporter":{"email":"ada@example.com"},
          "report":{"description":"The invoice PDF shows the old company address after I changed it in Settings.","page":"/invoicing/INV-1042",
          "userAgent":"Liaison Android 2.0.0","attachments":[{"filename":"invoice-INV-1042.pdf","index":0,"mimeType":"application/pdf","sha256":"ab","sizeBytes":48211}],"logs":["12:01 GET /api/invoices/INV-1042 200","12:01 render pdf"],"logsTruncated":true,
          "serverErrors":[]}}}"""

    fun draft(id: String): ListBugReportDraftsDataItem = ContractJson.decodeFromString(ListBugReportDraftsDataItem.serializer(), draftJson(id))

    /** A report the card cannot show whole: a long description and more log lines than its preview. */
    fun longDraftJson(id: String): String {
        val description = "The invoice PDF shows the old company address after I changed it in Settings. " +
            "I changed it twice, reloaded the page, signed out and back in, and exported the invoice again from the list and from the detail page. " +
            "Every time the PDF still prints the address we had until October, while the Settings page shows the new one."
        val logs = (1..8).joinToString(",") { "\"12:0$it GET /api/invoices/INV-1042 200 (attempt $it, private-detail-$it)\"" }
        return """{"draftId":"$id","attachmentsNotSent":[],"createdAt":"${iso(NOW)}","digest":"dg-$id","sentMessageId":null,
          "data":{"version":"1","edition":"self-hosted","reporter":{"email":"ada@example.com"},
          "report":{"description":"$description","page":"/invoicing/INV-1042","userAgent":"Liaison Android 2.0.0","attachments":[],
          "logs":[$logs],"logsTruncated":false,"serverErrors":[]}}}"""
    }

    fun longDraft(id: String): ListBugReportDraftsDataItem = ContractJson.decodeFromString(ListBugReportDraftsDataItem.serializer(), longDraftJson(id))
}

/** A desk on a fake server, its own confined thread, a short Undo window unless given. */
class DeskWorld(val server: FakeLiaison = FakeLiaison(), windowMs: Long = 300) {
    private val thread = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
    val scope = CoroutineScope(SupervisorJob() + thread)
    val store = InMemorySecureStore()
    val connection = ServerConnection(SERVER, ClientInfo(ClientPlatform.ANDROID, "2.0.0"), store, NoopLogger, server.engine)
    val desk: AgentDesk

    init {
        runBlocking { connection.auth.saveSession("A0", "R0") }
        runBlocking { connection.loadProfile() }
        desk = AgentDesk(connection, scope, store, windowMs = windowMs)
    }

    fun <T> onDesk(block: () -> T): T = runBlocking(thread) { block() }

    /** The JSON bodies posted to [path], in order. */
    val posted = java.util.Collections.synchronizedList(mutableListOf<Pair<String, String>>())

    fun record(path: String, answer: String) {
        server.routes[path] = { req ->
            posted += path to server.bodyOf(req)
            json(answer)
        }
    }

    /** What this desk's user has stored, undelivered, on this device. */
    fun storedDecisions(): String? {
        val user = connection.sessionScope.value?.userId ?: return null
        return store.get(sh.liaison.core.approvals.DecisionQueue.storageKey(sh.liaison.core.approvals.DecisionOwner(user, connection.origin.origin)))
    }

    fun close() {
        scope.cancel()
        thread.close()
    }

    companion object {
        val json = Json { ignoreUnknownKeys = true }
    }
}
