// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.encodeToJsonElement
import sh.liaison.core.api.ApprovalsQuery
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.DecideApprovalRequestApprove
import sh.liaison.core.contract.DecideApprovalRequestDeny
import sh.liaison.core.contract.EditApprovalPayloadData
import sh.liaison.core.contract.EditApprovalPayloadRequest
import sh.liaison.core.contract.ListApprovalsDataItem
import sh.liaison.core.contract.ListDocumentTemplatesDataItem
import sh.liaison.core.contract.PrintRecordDocumentsData
import sh.liaison.core.contract.PrintRecordDocumentsRequest

/**
 * The kernel half of a frame's typed calls, over the session's own client (contract routes,
 * `X-Liaison-Native`), never `/api/apps`. [decide] defaults to the decide route; the app wires
 * it to its decision queue so a frame's decision gets the same Undo window as any other.
 */
class LiaisonAppHostKernel(
    private val api: LiaisonApi,
    private val decideOverride: (suspend (id: String, approve: Boolean, payloadHash: String?, title: String) -> JsonElement)? = null,
) : AppHostKernel {
    private val json = FrameProtocol.json

    override suspend fun listMyApprovals(app: String): List<JsonElement> =
        api.listApprovals(ApprovalsQuery(status = "pending", decidableByMe = true, app = app))
            .map { json.encodeToJsonElement(ListApprovalsDataItem.serializer(), it) }

    override suspend fun getApproval(id: String): HostApproval {
        val row = api.getApproval(id)
        return HostApproval(
            id = row.id,
            toolName = row.toolName,
            status = (json.encodeToJsonElement(row.status) as? JsonPrimitive)?.content,
            payloadHash = row.payloadHash,
            title = row.summary?.title,
            lines = row.summary?.lines.orEmpty(),
        )
    }

    override suspend fun decide(id: String, approve: Boolean, payloadHash: String?, title: String): JsonElement {
        decideOverride?.let { return it(id, approve, payloadHash, title) }
        val answer = api.decideApproval(id, if (approve) DecideApprovalRequestApprove(payloadHash = payloadHash) else DecideApprovalRequestDeny())
        return json.encodeToJsonElement(answer)
    }

    override suspend fun editApproval(id: String, fields: JsonObject): JsonElement =
        json.encodeToJsonElement(EditApprovalPayloadData.serializer(), api.editApprovalPayload(id, EditApprovalPayloadRequest(fields = fields)))

    override suspend fun fileApp(fileId: String): String? = runCatching { api.getFileMetadata(fileId).app }.getOrNull()

    override suspend fun listDocumentTemplates(app: String, entity: String): JsonElement =
        json.encodeToJsonElement(ListSerializer(ListDocumentTemplatesDataItem.serializer()), api.listRecordDocumentTemplates(app, entity))

    override suspend fun printDocuments(app: String, entity: String, id: String, templateIds: List<String>, merge: Boolean): JsonElement =
        json.encodeToJsonElement(
            PrintRecordDocumentsData.serializer(),
            api.printRecordDocuments(PrintRecordDocumentsRequest(app = app, entity = entity, recordId = id, templateIds = templateIds, merge = merge.takeIf { it })),
        )
}
