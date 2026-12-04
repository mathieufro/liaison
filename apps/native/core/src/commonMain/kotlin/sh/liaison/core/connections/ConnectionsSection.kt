// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.connections

import sh.liaison.core.auth.TokenScopes

/**
 * The connections and AI sections of Settings (web `framework/bootstrap.ts`: computers,
 * connected-tools, connectors, ai-models, agent-behavior), in the web's order. Computers and
 * Connected tools are everyone's; Models and Agent behavior need `kernel:org:admin`;
 * Connectors shows for an org admin or someone who can change a connector's section (the
 * caller knows that from the connector list). The server's `requireScope` stays authoritative.
 */
enum class ConnectionsSection(val id: String, val path: String, val scope: String?) {
    COMPUTERS("computers", "/settings/computers", null),
    CONNECTED_TOOLS("connected-tools", "/settings/connected-tools", null),
    AI_MODELS("ai-models", "/settings/ai-models", ConnectionsRights.ORG_ADMIN),
    AGENT_BEHAVIOR("agent-behavior", "/settings/ai/agent-behavior", ConnectionsRights.ORG_ADMIN),
    CONNECTORS("connectors", "/settings/connectors", null),
    ;

    companion object {
        /**
         * The sections [scopes] open, in order. [hasConnectorCards]: the viewer can change at
         * least one connector's section (Connectors also shows for an org admin without one).
         */
        fun visible(scopes: List<String>, hasConnectorCards: Boolean): List<ConnectionsSection> =
            entries.filter { s ->
                when (s) {
                    CONNECTORS -> hasConnectorCards || TokenScopes.granted(ConnectionsRights.ORG_ADMIN, scopes)
                    else -> s.scope == null || TokenScopes.granted(s.scope, scopes)
                }
            }

        fun ofId(id: String): ConnectionsSection? = entries.firstOrNull { it.id == id }
    }
}

/**
 * What the connections screens offer beyond reading: each action shows only to who may take
 * it (checklist 12, P5 item 15); the server refuses the rest anyway.
 */
data class ConnectionsRights(val scopes: List<String>) {
    fun has(scope: String): Boolean = TokenScopes.granted(scope, scopes)

    /** Models, keys, servers, agent behavior, the organization's MCP servers. */
    val orgAdmin: Boolean get() = has(ORG_ADMIN)

    /** Your own MCP servers under Connected tools (web PERSONAL_MCP_SCOPE). */
    val personalMcp: Boolean get() = has(PERSONAL_MCP)

    /** Connect an organization account of [app] (`<app>:accounts:admin`, ConnectAppDialog). */
    fun orgAccounts(app: String): Boolean = has("$app:accounts:admin")

    companion object {
        const val ORG_ADMIN = "kernel:org:admin"
        const val PERSONAL_MCP = "mcp_manager:personal_connection:write"
    }
}
