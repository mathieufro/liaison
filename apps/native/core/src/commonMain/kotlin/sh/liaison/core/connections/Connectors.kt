// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.connections

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import sh.liaison.core.contract.ListAppCatalogConnectionsDataValueItem
import sh.liaison.core.contract.ListAppCatalogConnectionsDataValueItemCredentialFieldsItem
import sh.liaison.core.contract.ListAppCatalogConnectionsDataValueItemType
import sh.liaison.core.contract.ListConnectionAccountsDataItem

/** A connector's card state (web ConnectorCard): Off (read only), connected, needs attention, not connected. */
enum class ConnectorState { OFF, CONNECTED, ATTENTION, MISSING, UNKNOWN }

/**
 * One connector card (settings:kernel:connectors): a `kind: "connector"` app whose settings
 * page has a section the viewer can change, or, for an admin, one turned Off (read only, A7).
 */
@Serializable
data class ConnectorCard(val app: String, val name: String, val off: Boolean)

/** An account of a connection, as its row shows it. */
enum class AccountState { CONNECTED, ATTENTION }

object Accounts {
    /** An account's state: active is connected; anything else (error, expired, revoked) needs attention. */
    fun state(a: ListConnectionAccountsDataItem): AccountState = if (a.status == "active") AccountState.CONNECTED else AccountState.ATTENTION

    /** The card's state from every account of the app's connections (web `status()`). */
    fun cardState(accounts: List<ListConnectionAccountsDataItem>?, off: Boolean): ConnectorState = when {
        off -> ConnectorState.OFF
        accounts == null -> ConnectorState.UNKNOWN
        accounts.any { state(it) == AccountState.CONNECTED } -> ConnectorState.CONNECTED
        accounts.isNotEmpty() -> ConnectorState.ATTENTION
        else -> ConnectorState.MISSING
    }

    /** The name an account row shows: its label, display name or identifier. */
    fun name(a: ListConnectionAccountsDataItem): String = a.label ?: a.displayName ?: a.identifier
}

/** One field of a credentials connection's form. Secret ones are write-only. */
data class CredentialField(
    val name: String,
    val label: String,
    val type: String,
    val required: Boolean,
    val secret: Boolean,
    val refuse: Regex?,
    val refuseMessage: String?,
    val refuseKey: String?,
) {
    companion object {
        fun of(f: ListAppCatalogConnectionsDataValueItemCredentialFieldsItem): CredentialField =
            CredentialField(
                name = f.name,
                label = f.label,
                type = f.type,
                required = f.required != false,
                secret = SecretFields.isSecret(f.type, f.readable),
                refuse = f.refusePattern?.let { runCatching { Regex(it.pattern) }.getOrNull() },
                refuseMessage = f.refusePattern?.message,
                refuseKey = f.refusePattern?.messageKey,
            )
    }
}

/** Why a credentials form cannot be sent yet. */
sealed interface CredentialProblem {
    data class Missing(val label: String) : CredentialProblem

    /** A value the connection refuses (its `refusePattern`): the server's words, or its catalog key. */
    data class Refused(val label: String, val message: String?, val key: String?) : CredentialProblem
}

/**
 * The connect form of one connection (web ConnectAppDialog): credentials fields, or an OAuth
 * sign-in with its template variables. Values are typed in; secret ones as [SecretText].
 */
data class ConnectForm(
    val app: String,
    val connection: ListAppCatalogConnectionsDataValueItem,
) {
    val isOAuth: Boolean get() = connection.type == ListAppCatalogConnectionsDataValueItemType.OAUTH2
    val fields: List<CredentialField> get() = connection.credentialFields.orEmpty().map(CredentialField::of)
    val templateVars: List<String> get() = connection.templateVars.orEmpty()

    /** What blocks Connect: a required field empty, or a value its pattern refuses. */
    fun problem(plain: Map<String, String>, secrets: Map<String, SecretText>): CredentialProblem? {
        for (f in fields) {
            val value = if (f.secret) secrets[f.name]?.reveal().orEmpty() else plain[f.name].orEmpty().trim()
            if (f.required && value.isEmpty()) return CredentialProblem.Missing(f.label)
            if (value.isNotEmpty() && f.refuse?.containsMatchIn(value) == true) return CredentialProblem.Refused(f.label, f.refuseMessage, f.refuseKey)
        }
        return null
    }

    /** A missing template variable (a Shopify `shop`), else null. */
    fun missingVar(vars: Map<String, String>): String? = templateVars.firstOrNull { vars[it].isNullOrBlank() }

    /** The credentials body (web: `{mode, displayName, credentials}`), secrets revealed here only. */
    internal fun credentialsBody(orgMode: Boolean, displayName: String, plain: Map<String, String>, secrets: Map<String, SecretText>): Map<String, JsonElement> {
        val creds = fields.mapNotNull { f ->
            val v = if (f.secret) secrets[f.name]?.reveal() else plain[f.name]?.trim()
            v?.takeIf { it.isNotEmpty() }?.let { f.name to JsonPrimitive(it) }
        }.toMap()
        return buildMap {
            put("mode", JsonPrimitive(if (orgMode) "org" else "personal"))
            displayName.trim().takeIf { it.isNotEmpty() }?.let { put("displayName", JsonPrimitive(it)) }
            put("credentials", JsonObject(creds))
        }
    }

    override fun toString(): String = "ConnectForm($app/${connection.name})"
}

/** What a connect or disconnect answered. */
sealed interface ConnectOutcome {
    data object Connected : ConnectOutcome

    /** Open [url] in the system browser; the handoff link completes [flow]. */
    data class SignIn(val url: String, val flow: OAuthFlow) : ConnectOutcome

    /** The server said no: its words (never a value that was typed). */
    data class Refused(val code: String?, val message: String) : ConnectOutcome
}
