// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.knowledge

import kotlinx.serialization.builtins.ListSerializer
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetKnowledgeDocumentData
import sh.liaison.core.contract.GetKnowledgeFolderPageData
import sh.liaison.core.contract.GetKnowledgeHomeData
import sh.liaison.core.contract.GetKnowledgeTreeDataItem
import sh.liaison.core.contract.ListKnowledgeSyncedSourcesDataItem
import sh.liaison.core.contract.ListKnowledgeTrashDataItem
import sh.liaison.core.contract.PreviewImportData
import sh.liaison.core.knowledge.KnowledgeHomeSnapshot
import sh.liaison.core.knowledge.KnowledgePermissions
import sh.liaison.core.knowledge.KnowledgeTree
import sh.liaison.core.knowledge.NotionImport

/** Knowledge answers in the server's shapes (as the contract decodes them), for the screens' tests. */
object KnowledgeFixtures {
    const val ME = "11111111-1111-4111-8111-111111111111"
    const val DOC = "22222222-2222-4222-8222-222222222222"
    const val FOLDER = "33333333-3333-4333-8333-333333333333"

    val ALL = KnowledgePermissions(read = true, write = true, admin = true, sourcesManage = true, importRun = true, importUndo = true)
    val READER = KnowledgePermissions(read = true, write = false, admin = false, sourcesManage = false, importRun = false, importUndo = false)

    private fun row(id: String, title: String, review: String = "unverified", updated: String = "2026-11-30T10:00:00Z") =
        """{"id":"$id","title":"$title","displayTitle":"$title","body":"","revision":3,"createdAt":"2026-11-01T09:00:00Z","createdBy":"$ME","documentScope":"organization","orgAccess":"viewer","orgId":"o1","reviewStatus":"$review","team":[],"updatedAt":"$updated","updatedBy":"$ME"}"""

    val home: GetKnowledgeHomeData = ContractJson.decodeFromString(
        GetKnowledgeHomeData.serializer(),
        """{"recent":[${row(DOC, "Return policy", "verified")},${row("d2", "Carrier claims", "needs_review", "2026-11-29T15:00:00Z")}],
           "needsReview":[${row("d2", "Carrier claims", "needs_review")}],"personal":[],"sourceHealth":[],"unfiledCount":1}""",
    )

    val tree: List<GetKnowledgeTreeDataItem> = ContractJson.decodeFromString(
        ListSerializer(GetKnowledgeTreeDataItem.serializer()),
        """[
          {"id":"$FOLDER","kind":"folder","name":"Policies","parentId":null,"ownerUserId":null,"children":[
            {"id":"f2","kind":"folder","name":"Shipping","parentId":"$FOLDER","ownerUserId":null,"children":[],"documents":[{"id":"d2","title":"Carrier claims","canEdit":true}]}
          ],"documents":[{"id":"$DOC","title":"Return policy","canEdit":true}]},
          {"id":"f9","kind":"folder","name":"Drive manuals","parentId":null,"ownerUserId":null,"syncedSourceId":"s1","children":[],"documents":[]},
          {"id":"p1","kind":"folder","name":"My drafts","parentId":null,"ownerUserId":"$ME","children":[],"documents":[]},
          {"id":"__personal_notes__","kind":"personal_notes","name":"Personal notes","parentId":null,"ownerUserId":"$ME","virtual":true,"children":[],"documents":[{"id":"n1","title":"Call notes","canEdit":true}]},
          {"id":"__unfiled__","kind":"unfiled","name":"Unfiled","parentId":null,"ownerUserId":null,"virtual":true,"children":[],"documents":[{"id":"u1","title":"Loose page","canEdit":true}]}
        ]""",
    )

    val snapshot = KnowledgeHomeSnapshot(home, tree.map(KnowledgeTree::node))

    const val BODY = "Customers can return an item within **30 days**.\n\n- Keep the receipt\n- [ ] Check the packaging\n\nSee [](knowledge:document:44444444-4444-4444-8444-444444444444) for claims."

    fun document(canEdit: Boolean = true, synced: Boolean = false): GetKnowledgeDocumentData = ContractJson.decodeFromString(
        GetKnowledgeDocumentData.serializer(),
        """{"id":"$DOC","title":"Return policy","body":${kotlinx.serialization.json.JsonPrimitive(BODY)},"revision":4,"canEdit":$canEdit,"createdAt":"2026-11-01T09:00:00Z","createdBy":"$ME",
           "documentScope":"organization","orgAccess":"viewer","orgId":"o1","reviewStatus":"verified","team":[],"updatedAt":"2026-11-30T10:00:00Z","updatedBy":"u2"
           ${if (synced) ""","syncedSourceId":"s1","syncedSourceApp":"google-drive","externalPath":"https://drive.google.com/file/d/abc"""" else ""}}""",
    )

    val folder: GetKnowledgeFolderPageData = ContractJson.decodeFromString(
        GetKnowledgeFolderPageData.serializer(),
        """{"canStartPage":true,"folder":{"id":"$FOLDER","name":"Policies","parentId":null,"ownerUserId":null,"synced":false},
           "folders":[{"id":"f2","name":"Shipping"}],"more":false,"pages":[{"id":"$DOC","title":"Return policy"},{"id":"d3","title":"Warranty"}]}""",
    )

    val trash: List<ListKnowledgeTrashDataItem> = listOf(
        ListKnowledgeTrashDataItem(archivedAt = "2026-11-28T10:00:00Z", daysLeft = 28, id = "t1", title = "Old pricing", trashedAt = "2026-11-28T10:00:00Z", trashedByName = "Ada Lovelace"),
        ListKnowledgeTrashDataItem(archivedAt = "2026-10-01T10:00:00Z", daysLeft = null, id = "t2", title = "Archived memo"),
    )

    val sources: List<ListKnowledgeSyncedSourcesDataItem> = ContractJson.decodeFromString(
        ListSerializer(ListKnowledgeSyncedSourcesDataItem.serializer()),
        """[{"id":"s1","appName":"google-drive","createdAt":"x","createdBy":"$ME","displayName":"Product manuals","folderRef":"0AB-xyz_12345","lastSyncAt":"2026-11-30T09:00:00Z","lastSyncStatus":"ok","orgId":"o1","ownerUserId":"$ME","rootCollectionId":"c1","syncIntervalSeconds":3600,"updatedAt":"x"},
            {"id":"s2","appName":"gitlab","createdAt":"x","createdBy":"u2","displayName":"Engineering handbook","folderRef":"group/handbook","lastSyncStatus":"error","lastError":"401","orgId":"o1","rootCollectionId":"c2","syncIntervalSeconds":3600,"updatedAt":"x"}]""",
    )

    val preview = NotionImport.previewOf(
        ContractJson.decodeFromString(
            PreviewImportData.serializer(),
            """{"previewId":"pv1","counts":{"knowledge.document":{"created":42,"skipped":3,"failed":0},"knowledge.collection":{"created":6,"skipped":0,"failed":0}},"errorRate":0.0,"errors":[],"next":"x","report":{},"transform":"t",
              "named":{"filesToCopy":12,"lossesNotListed":0,"attachmentsMissing":0,"missingFiles":[],"losses":[{"what":"embed (youtube)","where":"Onboarding / Welcome"}],"entries":{"markdown":48,"csv":1,"html":0,"other":2}}}""",
        ),
    )
}
