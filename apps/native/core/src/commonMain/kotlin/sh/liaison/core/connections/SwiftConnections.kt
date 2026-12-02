// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.connections

import sh.liaison.core.contract.GetAiModelsData
import sh.liaison.core.contract.GetHistorySettingsData
import sh.liaison.core.contract.GetMediaAnalysisSettingsData
import sh.liaison.core.contract.ListAppCatalogConnectionsDataValueItem
import sh.liaison.core.contract.ListConnectionAccountsDataItem
import sh.liaison.core.contract.ListMcpManagerConnectionsDataItem
import sh.liaison.core.contract.ListMcpManagerConnectionsDataItemOwnershipScope
import sh.liaison.core.contract.ProbeMcpServerData

/**
 * The connections core in shapes Swift reads without default arguments, generics or JSON types
 * crossing: sections by scope, snippets, statuses, the MCP add draft, connect forms, the AI
 * models view, history and media analysis helpers, and the handoff link check. Android reads
 * the Kotlin types directly and does not need it.
 */
object SwiftConnections {
    fun sections(scopes: List<String>, hasConnectorCards: Boolean): List<ConnectionsSection> = ConnectionsSection.visible(scopes, hasConnectorCards)

    fun section(id: String): ConnectionsSection? = ConnectionsSection.ofId(id)

    fun rights(scopes: List<String>): ConnectionsRights = ConnectionsRights(scopes)

    fun secret(text: String): SecretText = SecretText(text)

    fun snippets(baseUrl: String): ConnectSnippets = ConnectSnippets.of(baseUrl)

    fun mcpStatus(row: ListMcpManagerConnectionsDataItem): McpStatus = McpStatus.of(row)

    fun isUrl(url: String): Boolean = McpNames.isUrl(url)

    fun suggestedName(url: String): String = McpNames.suggested(url)

    fun personal(): ListMcpManagerConnectionsDataItemOwnershipScope = ListMcpManagerConnectionsDataItemOwnershipScope.PERSONAL

    fun organization(): ListMcpManagerConnectionsDataItemOwnershipScope = ListMcpManagerConnectionsDataItemOwnershipScope.ORG

    /** A draft from its parts; headers as parallel name and value lists (values write-only). */
    fun mcpDraft(
        url: String,
        probe: ProbeMcpServerData,
        name: String,
        token: SecretText,
        clientId: String,
        clientSecret: SecretText,
        headerNames: List<String>,
        headerValues: List<SecretText>,
    ): McpAddDraft = McpAddDraft(url, probe, name, token, clientId, clientSecret, headerNames.zip(headerValues) { n, v -> HeaderDraft(n, v) })

    fun mcpProblem(draft: McpAddDraft): McpAddProblem? = draft.problem()

    fun connectForm(app: String, connection: ListAppCatalogConnectionsDataValueItem): ConnectForm = ConnectForm(app, connection)

    fun credentialProblem(form: ConnectForm, plain: Map<String, String>, secrets: Map<String, SecretText>): CredentialProblem? = form.problem(plain, secrets)

    fun accountState(a: ListConnectionAccountsDataItem): AccountState = Accounts.state(a)

    fun accountName(a: ListConnectionAccountsDataItem): String = Accounts.name(a)

    fun cardState(accounts: List<ListConnectionAccountsDataItem>?, off: Boolean): ConnectorState = Accounts.cardState(accounts, off)

    fun aiModels(data: GetAiModelsData, ownServerLabel: String): AiModelsView = AiModelsView(data, ownServerLabel)

    fun lockedProviders(view: AiModelsView, managed: Boolean): List<LockedProvider> = view.lockedProviders(managed)

    fun contextLabel(tokens: Long): String = AiModelsView.contextLabel(tokens)

    fun history(s: GetHistorySettingsData): HistoryBudget = HistoryBudget(s)

    /** The tokens [typed] thousands make, or -1 when out of range (Swift has no nullable Long here). */
    fun historyTokens(b: HistoryBudget, typed: String): Long = b.tokensOf(typed) ?: -1

    fun addBlockedHost(hosts: List<String>, host: String): List<String>? = BlockedHosts.add(hosts, host)

    fun removeBlockedHost(hosts: List<String>, host: String): List<String> = BlockedHosts.remove(hosts, host)

    fun media(s: GetMediaAnalysisSettingsData, surface: MediaSurface, kind: MediaKind): Boolean = MediaAnalysis.value(s, surface, kind)

    fun mediaFlipped(s: GetMediaAnalysisSettingsData, surface: MediaSurface, kind: MediaKind): GetMediaAnalysisSettingsData = MediaAnalysis.flipped(s, surface, kind)

    /** Whether [link] is an OAuth handoff link (the app gives it to [ConnectionsClient.completeOAuth], never to the Router). */
    fun isOAuthLink(link: String): Boolean = link.startsWith(OAuthLink.PREFIX)
}
