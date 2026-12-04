// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.admin

import platform.Foundation.NSFileHandle
import platform.Foundation.fileHandleForReadingAtPath
import sh.liaison.core.files.SwiftBytes
import platform.Foundation.closeFile
import platform.Foundation.readDataOfLength
import platform.Foundation.seekToFileOffset
import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetAdminUserData
import sh.liaison.core.contract.GetCreditBalanceData
import sh.liaison.core.contract.GetCreditUsageData
import sh.liaison.core.contract.GetDimensionCatalogDataItem
import sh.liaison.core.contract.GetDocumentTemplateData
import sh.liaison.core.contract.GetOrgData
import sh.liaison.core.contract.GetOrgUsageData
import sh.liaison.core.contract.GetRoleData
import sh.liaison.core.contract.GetScopeCatalogDataItem
import sh.liaison.core.contract.GetSystemHealthResponse
import sh.liaison.core.contract.GetVersionCheckData
import sh.liaison.core.contract.ListAdminUsersDataItem
import sh.liaison.core.contract.ListCreditTransactionsDataItemsItem
import sh.liaison.core.contract.ListDocumentTemplateRulesDataItem
import sh.liaison.core.contract.ListDocumentTemplatesDataItem
import sh.liaison.core.contract.ListImportTransformsDataItem
import sh.liaison.core.contract.ListImportsDataItem
import sh.liaison.core.contract.ListOrgExportsDataItem
import sh.liaison.core.contract.ListRolesDataItem
import sh.liaison.core.contract.MergeImportedUserData
import sh.liaison.core.contract.PreviewImportData

/**
 * For Swift: an [ImportSource] over a file the app copied into its own folder (a picked
 * file's security scope does not outlive the pick), read a slice at a time, never whole.
 */
class PathImportSource(
    private val path: String,
    override val name: String,
    override val size: Long,
    override val mimeType: String,
) : ImportSource {
    override suspend fun read(offset: Long, length: Int): ByteArray {
        val handle = NSFileHandle.fileHandleForReadingAtPath(path) ?: throw IllegalStateException("The file could not be read.")
        try {
            handle.seekToFileOffset(offset.toULong())
            return SwiftBytes.of(handle.readDataOfLength(length.toULong()))
        } finally {
            handle.closeFile()
        }
    }
}

/** For Swift: the core values Swift cannot reach by name (objects nested in sealed interfaces). */
object SwiftAdminCalls {
    /** The import uploader with its default retries (Swift cannot pass the suspend sleep). */
    fun uploader(api: sh.liaison.core.api.LiaisonApi, transport: sh.liaison.core.files.FileTransport): ImportUploader = ImportUploader(api, transport)

    fun accountsToPerson(userId: String): AccountsTo = AccountsTo.Person(userId)

    fun accountsToNobody(): AccountsTo = AccountsTo.Nobody

    /** The stopped upload's id when [e] is an interrupted upload (picking the file again continues it). */
    fun interruptedUploadId(e: Throwable): String? = (e as? ImportUploadInterrupted)?.uploadId

    /** The org form's problem: its catalog key, or null ([validZone] checks a time zone id). */
    fun orgProblem(draft: OrgDraft, validZone: (String) -> Boolean): String? = draft.problem(validZone)
}

/**
 * For Swift: admin answers decoded from the server's JSON (the stand-in server of the debug
 * builds and the tests reads the contract's own shapes, never hand-built objects).
 */
object SwiftAdminJson {
    private fun <T> one(s: KSerializer<T>, json: String): T = ContractJson.decodeFromString(s, json)

    private fun <T> many(s: KSerializer<T>, json: String): List<T> = ContractJson.decodeFromString(ListSerializer(s), json)

    fun users(json: String): List<ListAdminUsersDataItem> = many(ListAdminUsersDataItem.serializer(), json)

    fun user(json: String): GetAdminUserData = one(GetAdminUserData.serializer(), json)

    fun roles(json: String): List<ListRolesDataItem> = many(ListRolesDataItem.serializer(), json)

    fun role(json: String): GetRoleData = one(GetRoleData.serializer(), json)

    fun scopeCatalog(json: String): List<GetScopeCatalogDataItem> = many(GetScopeCatalogDataItem.serializer(), json)

    fun dimensionCatalog(json: String): List<GetDimensionCatalogDataItem> = many(GetDimensionCatalogDataItem.serializer(), json)

    fun org(json: String): GetOrgData = one(GetOrgData.serializer(), json)

    fun usage(json: String): GetOrgUsageData = one(GetOrgUsageData.serializer(), json)

    fun exports(json: String): List<ListOrgExportsDataItem> = many(ListOrgExportsDataItem.serializer(), json)

    fun imports(json: String): List<ListImportsDataItem> = many(ListImportsDataItem.serializer(), json)

    fun transforms(json: String): List<ListImportTransformsDataItem> = many(ListImportTransformsDataItem.serializer(), json)

    fun preview(json: String): PreviewImportData = one(PreviewImportData.serializer(), json)

    fun balance(json: String): GetCreditBalanceData = one(GetCreditBalanceData.serializer(), json)

    fun creditUsage(json: String): GetCreditUsageData = one(GetCreditUsageData.serializer(), json)

    fun transactions(json: String): List<ListCreditTransactionsDataItemsItem> = many(ListCreditTransactionsDataItemsItem.serializer(), json)

    fun version(json: String): GetVersionCheckData = one(GetVersionCheckData.serializer(), json)

    fun health(json: String): GetSystemHealthResponse = one(GetSystemHealthResponse.serializer(), json)

    fun templates(json: String): List<ListDocumentTemplatesDataItem> = many(ListDocumentTemplatesDataItem.serializer(), json)

    fun template(json: String): GetDocumentTemplateData = one(GetDocumentTemplateData.serializer(), json)

    fun rules(json: String): List<ListDocumentTemplateRulesDataItem> = many(ListDocumentTemplateRulesDataItem.serializer(), json)

    fun merge(json: String): MergeImportedUserData = one(MergeImportedUserData.serializer(), json)
}
