// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.connections

import sh.liaison.core.contract.CreateMcpManagerConnectionRequest
import sh.liaison.core.contract.CreateMcpManagerConnectionRequestAuthFlavor
import sh.liaison.core.contract.CreateMcpManagerConnectionRequestTransport
import sh.liaison.core.contract.ListMcpManagerConnectionsDataItem
import sh.liaison.core.contract.ListMcpManagerConnectionsDataItemOwnershipScope
import sh.liaison.core.contract.ProbeMcpServerData
import sh.liaison.core.contract.ProbeMcpServerDataMode

/**
 * How to connect an AI client to Liaison over MCP (web `McpSettings`): the server address and
 * the two snippets the person copies. No secret in them: the client signs in itself.
 */
data class ConnectSnippets(val serverUrl: String, val claudeCode: String, val claudeDesktop: String) {
    companion object {
        fun of(baseUrl: String): ConnectSnippets {
            val url = "${baseUrl.trimEnd('/')}/mcp"
            return ConnectSnippets(
                serverUrl = url,
                claudeCode = "claude mcp add --transport http liaison $url",
                claudeDesktop = "{\n  \"mcpServers\": {\n    \"liaison\": {\n      \"type\": \"http\",\n      \"url\": \"$url\"\n    }\n  }\n}",
            )
        }
    }
}

/** An MCP server's state as its list row says it (web `McpConnectionStatus`). */
enum class McpStatus(val wire: String) {
    CONNECTED("connected"),
    CONNECTING("connecting"),
    OAUTH_PENDING("oauth_pending"),
    NEEDS_REAUTH("needs_reauth"),
    FAILED("failed"),
    DISABLED("disabled"),
    IDLE("idle"),
    ;

    /** The row offers Sign in (never signed in) or Sign in again (the token was refused). */
    val signIn: Boolean get() = this == OAUTH_PENDING || this == NEEDS_REAUTH

    companion object {
        fun of(row: ListMcpManagerConnectionsDataItem): McpStatus =
            if (row.disabled) DISABLED else entries.firstOrNull { it.wire == row.status } ?: IDLE
    }
}

/** How the add flow's second step signs in, from what the probe found (web McpAddFlow). */
enum class McpSignIn {
    /** Automatic registration (DCR, CIMD): one Sign in button. */
    AUTOMATIC,

    /** A client the admin creates at the provider: client id, secret, the exact redirect URL. */
    CLIENT,

    /** A token (secure field), plus optional custom headers. */
    TOKEN,

    /** Nothing: an open server, plus optional custom headers. */
    OPEN,
    ;

    val isOAuth: Boolean get() = this == AUTOMATIC || this == CLIENT

    companion object {
        fun of(mode: ProbeMcpServerDataMode): McpSignIn = when (mode) {
            ProbeMcpServerDataMode.DCR, ProbeMcpServerDataMode.CIMD -> AUTOMATIC
            ProbeMcpServerDataMode.PREREGISTERED -> CLIENT
            ProbeMcpServerDataMode.BEARER -> TOKEN
            ProbeMcpServerDataMode.NONE, ProbeMcpServerDataMode.UNKNOWN -> OPEN
        }
    }
}

/** One custom header of the add flow: a name and its value, write-only once saved. */
data class HeaderDraft(val name: String, val value: SecretText)

/**
 * What the add flow has gathered (web McpAddFlow steps 1 and 2). Secrets are [SecretText]:
 * the draft's text never carries them, and nothing of it is kept on the device.
 */
data class McpAddDraft(
    val url: String,
    val probe: ProbeMcpServerData,
    val name: String = "",
    val token: SecretText = SecretText.EMPTY,
    val clientId: String = "",
    val clientSecret: SecretText = SecretText.EMPTY,
    val headers: List<HeaderDraft> = emptyList(),
) {
    val signIn: McpSignIn get() = McpSignIn.of(probe.mode)

    /** What blocks the Connect / Sign in button, else null. */
    fun problem(): McpAddProblem? = when {
        signIn == McpSignIn.TOKEN && token.isBlank -> McpAddProblem.NO_TOKEN
        signIn == McpSignIn.CLIENT && clientId.isBlank() -> McpAddProblem.NO_CLIENT_ID
        signIn == McpSignIn.CLIENT && probe.requiresClientSecret && clientSecret.isBlank -> McpAddProblem.NO_CLIENT_SECRET
        !signIn.isOAuth && headers.any { it.name.isNotBlank() && !HEADER_NAME.matches(it.name.trim()) } -> McpAddProblem.BAD_HEADER
        else -> null
    }

    /** The create request (web `body(attempt)`): the next free handle on a slug conflict. */
    internal fun request(ownership: ListMcpManagerConnectionsDataItemOwnershipScope, attempt: Int): CreateMcpManagerConnectionRequest {
        val display = name.trim().ifEmpty { McpNames.suggested(url) }.ifEmpty { url }
        val custom = if (signIn.isOAuth) null else headers.filter { it.name.isNotBlank() && !it.value.isBlank }
            .associate { it.name.trim() to it.value.reveal() }.takeIf { it.isNotEmpty() }
        return CreateMcpManagerConnectionRequest(
            slug = McpNames.slug(display, attempt),
            displayName = display,
            transport = CreateMcpManagerConnectionRequestTransport.HTTP,
            httpUrl = url,
            ownershipScope = ownership,
            authFlavor = when (signIn) {
                McpSignIn.AUTOMATIC -> CreateMcpManagerConnectionRequestAuthFlavor.OAUTH_DCR
                McpSignIn.CLIENT -> CreateMcpManagerConnectionRequestAuthFlavor.OAUTH_STATIC
                McpSignIn.TOKEN -> CreateMcpManagerConnectionRequestAuthFlavor.BEARER
                McpSignIn.OPEN -> CreateMcpManagerConnectionRequestAuthFlavor.NONE
            },
            bearerToken = if (signIn == McpSignIn.TOKEN) token.reveal() else null,
            oauthClientId = if (signIn == McpSignIn.CLIENT) clientId.trim() else null,
            oauthClientSecret = if (signIn == McpSignIn.CLIENT && !clientSecret.isBlank) clientSecret.reveal() else null,
            customHeaders = custom,
        )
    }

    override fun toString(): String = "McpAddDraft($url, ${probe.mode})"

    companion object {
        private val HEADER_NAME = Regex("^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$")
    }
}

enum class McpAddProblem { NO_TOKEN, NO_CLIENT_ID, NO_CLIENT_SECRET, BAD_HEADER }

/** Names the add flow derives (web `suggestedName`, `slugFrom`). */
object McpNames {
    private const val SLUG_MAX = 32
    private val SKIPPED = setOf("mcp", "www", "api", "app")

    /** A name from the server's host: `https://mcp.example.com/mcp` -> "Example". */
    fun suggested(url: String): String {
        val host = url.trim().substringAfter("://", "").substringBefore('/').substringBefore('?').substringBefore('#')
            .substringAfterLast('@').let { if (it.startsWith("[")) it else it.substringBefore(':') }.lowercase()
        if (host.isEmpty()) return ""
        if (host.all { it.isDigit() || it == '.' } || host.startsWith("[")) return host
        val labels = host.split('.')
        val meaningful = labels.dropLast(1).filter { it !in SKIPPED }
        val word = meaningful.lastOrNull() ?: labels.first()
        return word.replaceFirstChar { it.uppercase() }
    }

    /** The handle the API wants (`^[a-z0-9-]{1,32}$`). */
    fun slug(name: String, attempt: Int = 0): String {
        val base = buildString {
            for (c in name.lowercase()) append(if (c in 'a'..'z' || c in '0'..'9') c else '-')
        }.replace(Regex("-+"), "-").trim('-').ifEmpty { "mcp-server" }
        val suffix = if (attempt > 0) "-${attempt + 1}" else ""
        return base.take(SLUG_MAX - suffix.length).trimEnd('-') + suffix
    }

    /** A URL the probe can take: http(s) with a host. */
    fun isUrl(url: String): Boolean = Regex("^https?://[^\\s/?#]+[^\\s]*$").matches(url.trim())
}

/** What adding a server came to (web McpAddFlow outcomes). */
sealed interface McpAddOutcome {
    /** Saved and dialled: on to the tools review. */
    data class Ready(val id: String, val toolCount: Int) : McpAddOutcome

    /** Saved; the provider's sign-in page is to open in the system browser. */
    data class SignIn(val id: String, val authorizationUrl: String, val flow: OAuthFlow) : McpAddOutcome

    /** Nothing kept (a server that never worked is removed): [message] says why. */
    data class Failed(val message: String) : McpAddOutcome
}

/** A test's answer: tools found, or the server's error words. */
sealed interface McpTestOutcome {
    data class Ok(val toolCount: Int) : McpTestOutcome

    data class Failed(val message: String) : McpTestOutcome
}
