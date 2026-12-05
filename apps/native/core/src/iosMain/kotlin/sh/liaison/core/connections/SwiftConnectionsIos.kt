// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.connections

import io.ktor.client.engine.darwin.Darwin
import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import platform.Foundation.NSURLSessionConfiguration
import sh.liaison.core.api.ApiError
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetAiModelsData
import sh.liaison.core.contract.GetHistorySettingsData
import sh.liaison.core.contract.GetMcpManagerConnectionUsageData
import sh.liaison.core.contract.GetMediaAnalysisSettingsData
import sh.liaison.core.contract.GetTranscriptionSettingsData
import sh.liaison.core.contract.ListAppCatalogConnectionsDataValueItem
import sh.liaison.core.contract.ListConnectionAccountsDataItem
import sh.liaison.core.contract.ListMcpClientConnectionsDataItem
import sh.liaison.core.contract.ListMcpManagerConnectionAuditDataItem
import sh.liaison.core.contract.ListMcpManagerConnectionToolsDataItem
import sh.liaison.core.contract.ListMcpManagerConnectionsDataItem
import sh.liaison.core.contract.ProbeMcpServerData
import sh.liaison.core.log.Logger
import sh.liaison.core.platform.ClientInfo
import sh.liaison.core.platform.ClientPlatform
import sh.liaison.core.platform.InMemorySecureStore
import sh.liaison.core.server.ServerConnection
import sh.liaison.core.server.ServerOrigin

/** What the add flow's probe answered, for Swift (a Kotlin `Result` does not cross): the data, or the server's words. */
class ProbeAnswer(val data: ProbeMcpServerData?, val message: String?)

/** For Swift: the connections calls and values Swift cannot reach as they are. */
object SwiftConnectionsCalls {
    /** [ConnectionsClient.probe] without its `Result`: a refusal comes back as its words. */
    @Throws(ApiError::class, kotlin.coroutines.cancellation.CancellationException::class)
    suspend fun probe(client: ConnectionsClient, url: String): ProbeAnswer =
        client.probe(url).fold(
            onSuccess = { ProbeAnswer(it, null) },
            onFailure = { ProbeAnswer(null, (it as? ApiError.Http)?.serverMessage.orEmpty()) },
        )

    /** The MCP server id [target] signs in, else null. */
    fun mcpServerId(target: OAuthTarget): String? = (target as? OAuthTarget.McpServer)?.id

    /**
     * A connection to [origin] whose requests go through [configure]'s session settings (the
     * iOS tests' URL protocol): the live client over a recorded transport, with a fresh session
     * that holds nothing on the device.
     */
    fun recordedConnection(origin: ServerOrigin, logger: Logger, configure: (NSURLSessionConfiguration) -> Unit): ServerConnection =
        ServerConnection(
            origin,
            ClientInfo(ClientPlatform.IOS, "1.0.0"),
            InMemorySecureStore(),
            logger,
            Darwin.create { configureSession { configure(this) } },
            sh.liaison.core.api.RetryPolicy(),
        )
}

/**
 * For Swift: connections answers decoded from the server's JSON (the stand-in server of the
 * debug builds and the tests reads the contract's own shapes, never hand-built objects).
 */
object SwiftConnectionsJson {
    private fun <T> one(s: KSerializer<T>, json: String): T = ContractJson.decodeFromString(s, json)

    private fun <T> many(s: KSerializer<T>, json: String): List<T> = ContractJson.decodeFromString(ListSerializer(s), json)

    fun clients(json: String): List<ListMcpClientConnectionsDataItem> = many(ListMcpClientConnectionsDataItem.serializer(), json)

    fun servers(json: String): List<ListMcpManagerConnectionsDataItem> = many(ListMcpManagerConnectionsDataItem.serializer(), json)

    fun tools(json: String): List<ListMcpManagerConnectionToolsDataItem> = many(ListMcpManagerConnectionToolsDataItem.serializer(), json)

    fun usage(json: String): GetMcpManagerConnectionUsageData = one(GetMcpManagerConnectionUsageData.serializer(), json)

    fun audit(json: String): List<ListMcpManagerConnectionAuditDataItem> = many(ListMcpManagerConnectionAuditDataItem.serializer(), json)

    fun probe(json: String): ProbeMcpServerData = one(ProbeMcpServerData.serializer(), json)

    fun connections(json: String): List<ListAppCatalogConnectionsDataValueItem> = many(ListAppCatalogConnectionsDataValueItem.serializer(), json)

    fun accounts(json: String): List<ListConnectionAccountsDataItem> = many(ListConnectionAccountsDataItem.serializer(), json)

    fun mailAccounts(json: String): List<sh.liaison.core.contract.ListMailAccountsDataItem> =
        many(sh.liaison.core.contract.ListMailAccountsDataItem.serializer(), json)

    fun aiModels(json: String): GetAiModelsData = one(GetAiModelsData.serializer(), json)

    fun transcription(json: String): GetTranscriptionSettingsData = one(GetTranscriptionSettingsData.serializer(), json)

    fun history(json: String): GetHistorySettingsData = one(GetHistorySettingsData.serializer(), json)

    fun media(json: String): GetMediaAnalysisSettingsData = one(GetMediaAnalysisSettingsData.serializer(), json)
}
