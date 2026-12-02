// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.connections

import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import sh.liaison.core.cache.LiaisonCache
import sh.liaison.core.contract.GetAiModelsData
import sh.liaison.core.contract.GetHistorySettingsData
import sh.liaison.core.contract.GetMediaAnalysisSettingsData
import sh.liaison.core.contract.GetTranscriptionSettingsData
import sh.liaison.core.contract.ListMcpClientConnectionsDataItem
import sh.liaison.core.contract.ListMcpManagerConnectionsDataItem
import sh.liaison.core.server.SessionScope

/** A cached read and whether it is stale (offline, or older than the cache's max age). */
data class CachedRead<T>(val value: T, val stale: Boolean)

private val CacheJson: Json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    encodeDefaults = true
}

/**
 * The connections screens' offline copies (S17): what was last read of each list, read-only
 * offline (writes refuse). Per server, org and person, wiped at sign-out or a server switch.
 * Only what the server answers is kept, and the server never answers a secret: keys come back
 * masked (`maskedHint`), MCP headers by name only, credentials not at all. What the person
 * types ([SecretText]) has no serializer and cannot land here.
 */
class ConnectionsCache(private val cache: LiaisonCache, private val scope: SessionScope) {
    fun computers() = read("conn:computers", ListSerializer(ComputerRow.serializer()))

    fun putComputers(v: List<ComputerRow>) = write("conn:computers", v, ListSerializer(ComputerRow.serializer()))

    fun clients() = read("conn:mcp-clients", ListSerializer(ListMcpClientConnectionsDataItem.serializer()))

    fun putClients(v: List<ListMcpClientConnectionsDataItem>) = write("conn:mcp-clients", v, ListSerializer(ListMcpClientConnectionsDataItem.serializer()))

    fun servers(ownership: String) = read("conn:mcp-servers:$ownership", ListSerializer(ListMcpManagerConnectionsDataItem.serializer()))

    fun putServers(ownership: String, v: List<ListMcpManagerConnectionsDataItem>) =
        write("conn:mcp-servers:$ownership", v, ListSerializer(ListMcpManagerConnectionsDataItem.serializer()))

    fun connectors() = read("conn:connectors", ListSerializer(ConnectorCard.serializer()))

    fun putConnectors(v: List<ConnectorCard>) = write("conn:connectors", v, ListSerializer(ConnectorCard.serializer()))

    fun aiModels() = read("conn:ai-models", GetAiModelsData.serializer())

    fun putAiModels(v: GetAiModelsData) = write("conn:ai-models", v, GetAiModelsData.serializer())

    fun transcription() = read("conn:transcription", GetTranscriptionSettingsData.serializer())

    fun putTranscription(v: GetTranscriptionSettingsData) = write("conn:transcription", v, GetTranscriptionSettingsData.serializer())

    fun history() = read("conn:history", GetHistorySettingsData.serializer())

    fun putHistory(v: GetHistorySettingsData) = write("conn:history", v, GetHistorySettingsData.serializer())

    fun media() = read("conn:media", GetMediaAnalysisSettingsData.serializer())

    fun putMedia(v: GetMediaAnalysisSettingsData) = write("conn:media", v, GetMediaAnalysisSettingsData.serializer())

    fun protection() = read("conn:protection", String.serializer())

    fun putProtection(v: String) = write("conn:protection", v, String.serializer())

    private fun <T> read(key: String, serializer: KSerializer<T>): CachedRead<T>? {
        val row = cache.snapshot(scope, key) ?: return null
        val value = runCatching { CacheJson.decodeFromString(serializer, row.value) }.getOrNull() ?: return null
        return CachedRead(value, row.stale)
    }

    private fun <T> write(key: String, value: T, serializer: KSerializer<T>) {
        cache.putSnapshot(scope, key, CacheJson.encodeToString(serializer, value))
    }
}
