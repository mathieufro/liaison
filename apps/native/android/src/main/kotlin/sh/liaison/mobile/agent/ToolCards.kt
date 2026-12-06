// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.view.View
import android.view.WindowManager
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalAutofillManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import sh.liaison.core.api.ApiError
import sh.liaison.core.approvals.DecisionKind
import sh.liaison.core.approvals.DecisionLabel
import sh.liaison.core.approvals.DecisionQueue
import sh.liaison.core.contract.AuthorizeSecretRequestRequest
import sh.liaison.core.contract.AuthorizeSecretRequestRequestDisplay
import sh.liaison.core.contract.GetSecretRequestData
import sh.liaison.core.contract.GetSecretRequestDataConnectProvider
import sh.liaison.core.contract.ListApprovalsDataItem
import sh.liaison.core.contract.ListApprovalsDataItemStatus
import sh.liaison.core.contract.SubmitSecretRequestRequest
import sh.liaison.core.realtime.ToolCallState
import sh.liaison.mobile.R
import sh.liaison.mobile.platform.BrowserPages

/** The card a tool row raised, drawn from the signed-in workspace's desk (none in previews). */
@Composable
fun ToolCardFor(ref: ToolCardRef, @Suppress("UNUSED_PARAMETER") tc: ToolCallState) {
    val desk = LocalAgentDesk.current ?: return
    when (ref) {
        is ToolCardRef.Approval -> InlineApprovalCard(desk, ref.id)
        is ToolCardRef.ScopeRequest -> InlineAccessRequestCard(desk, ref.id)
        is ToolCardRef.SecretRequest -> SecretRequestCard(desk, ref.id)
        is ToolCardRef.BugDraft -> BugDraftCard(desk, ref.id)
    }
}

/** Pushes the Edit screen of an approval (set by the shell; null where editing is not offered). */
val LocalEditApproval = androidx.compose.runtime.staticCompositionLocalOf<((String) -> Unit)?> { null }

/**
 * The approval a tool call raised, under its row: "Waiting for approval. Nothing ran yet."
 * and the same card as Approvals; the decide row only for a person the server lists as
 * able to decide it (decidable-by-me), never for anyone else.
 */
@Composable
fun InlineApprovalCard(desk: AgentDesk, id: String) {
    var item by remember(id) { mutableStateOf<ListApprovalsDataItem?>(null) }
    val state by desk.approvals.state.collectAsStateWithLifecycle()
    val inFlight by desk.queue.inFlight.collectAsStateWithLifecycle()
    LaunchedEffect(id) {
        item = desk.approvals.load(id)
        desk.changes.collect { c -> if (c.entity == "approval_request" && (c.id == null || c.id == id)) item = desk.approvals.load(id) }
    }
    if (id in state.decided) return
    val listed = state.approvals?.firstOrNull { it.id == id }
    val current = listed ?: item ?: return
    if (current.status != ListApprovalsDataItemStatus.PENDING && current.status != ListApprovalsDataItemStatus.APPROVING) return
    if (DecisionQueue.keyOf(DecisionKind.APPROVAL, id) in inFlight) return
    val edit = LocalEditApproval.current
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(stringResource(R.string.kernel_toolCard_waitingApproval), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        ApprovalDecideCard(desk, state, current, onEdit = edit?.let { e -> { e(id) } }, decidable = listed != null)
    }
}

/** An access request the agent filed, for a person who may grant it, while it is pending. */
@Composable
fun InlineAccessRequestCard(desk: AgentDesk, id: String) {
    val state by desk.approvals.state.collectAsStateWithLifecycle()
    val inFlight by desk.queue.inFlight.collectAsStateWithLifecycle()
    val notSent by desk.queue.notSent.collectAsStateWithLifecycle()
    // Only the grant-access list holds it: a person who may not grant never sees the card.
    val request = state.access.firstOrNull { it.id == id } ?: return
    val key = DecisionQueue.keyOf(DecisionKind.SCOPE_REQUEST, id)
    if (key in inFlight) return
    val title = request.summary?.title ?: stringResource(R.string.kernel_decisionToast_scopeRequestFallback)
    AccessRequestCard(
        request = request,
        onGrant = { desk.approvals.grant(request, DecisionLabel(title)) },
        onDeny = { desk.approvals.denyAccess(request, DecisionLabel(title)) },
        failure = state.failures[id],
        notSent = key in notSent,
    )
}

internal tailrec fun Context.activity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.activity()
    else -> null
}

/**
 * Counts, per activity, the secret cards that hold the window secure: the flag goes only when
 * the last of them leaves, and never when the window was already secure before the first.
 */
internal object SecureWindowHolds {
    private class Hold(var count: Int, val wasSecure: Boolean)

    private val holds = java.util.WeakHashMap<Activity, Hold>()

    fun acquire(activity: Activity) {
        val flag = WindowManager.LayoutParams.FLAG_SECURE
        val hold = holds.getOrPut(activity) { Hold(0, activity.window.attributes.flags and flag != 0) }
        if (hold.count == 0 && !hold.wasSecure) activity.window.addFlags(flag)
        hold.count += 1
    }

    fun release(activity: Activity) {
        val hold = holds[activity] ?: return
        hold.count -= 1
        if (hold.count > 0) return
        holds.remove(activity)
        if (!hold.wasSecure) activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
}

/**
 * Counts, per view, the secret cards that keep the view's content out of autofill (no
 * suggestion offered for a typed secret, no "save to your password manager" prompt): the
 * view's own setting comes back when the last of them leaves. Held on the composition's
 * parent view: the Compose host itself always answers "important" (it overrides the
 * getter), while the platform leaves out every descendant of an excluding parent.
 */
internal object AutofillHolds {
    private class Hold(var count: Int, val before: Int)

    private val holds = java.util.WeakHashMap<View, Hold>()

    fun acquire(view: View) {
        val hold = holds.getOrPut(view) { Hold(0, view.importantForAutofill) }
        if (hold.count == 0) view.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        hold.count += 1
    }

    fun release(view: View) {
        val hold = holds[view] ?: return
        hold.count -= 1
        if (hold.count > 0) return
        holds.remove(view)
        view.importantForAutofill = hold.before
    }
}

/**
 * While a secret can be typed: the window is secure (no screenshot, a blank app-switcher
 * card) and the screen is out of autofill; when the fields leave, any autofill session that
 * saw them is cancelled, so nothing offers to keep the value.
 */
@Composable
private fun SecretEntryGuard() {
    val activity = LocalContext.current.activity()
    val view = LocalView.current.let { (it.parent as? View) ?: it }
    val autofill = LocalAutofillManager.current
    DisposableEffect(activity, view) {
        activity?.let(SecureWindowHolds::acquire)
        AutofillHolds.acquire(view)
        onDispose {
            autofill?.cancel()
            AutofillHolds.release(view)
            activity?.let(SecureWindowHolds::release)
        }
    }
}

/**
 * A refused submit in the person's words (never its code): what happened, that nothing was
 * stored, and for a refused value the server's own reason (worded without the value).
 */
internal fun secretRefusal(e: ApiError): List<Say> {
    val http = e as? ApiError.Http ?: return listOf(
        if (e is ApiError.Offline) Say.Res(R.string.native_agent_secretOffline) else Say.Res(R.string.secret_request_failed),
    )
    val reason = http.serverMessage.trim().takeIf { it.isNotEmpty() && it != http.code }
    return when {
        http.status == 409 && http.code == "secret_request_busy" -> listOf(Say.Res(R.string.native_agent_secretBusy))
        http.status == 409 -> listOf(Say.Res(R.string.native_agent_secretSettled))
        http.status == 403 -> listOf(Say.Res(R.string.native_agent_secretNoPermission))
        http.status == 404 -> listOf(Say.Res(R.string.native_agent_secretGone))
        http.status == 422 && http.code == "host_not_allowed" -> listOf(Say.Res(R.string.native_agent_secretHostNotAllowed))
        http.status == 400 || http.status == 422 -> listOfNotNull(Say.Res(R.string.native_agent_secretRefused), reason?.let { Say.Raw(it) })
        http.status == 502 -> listOf(Say.Res(R.string.native_agent_secretUnreachable))
        else -> listOf(Say.Res(R.string.secret_request_failed))
    }
}

/** A save that met a member's personal account: what was typed waits here for "Replace it". */
private class Takeover(val entered: Map<String, String>, val member: String?)

/** A model provider by its own name ("OpenRouter", "OpenAI"), as iOS and the web name it. */
@Composable
internal fun providerName(provider: String): String = when (provider) {
    "anthropic" -> stringResource(R.string.secret_request_provider_anthropic)
    "google" -> stringResource(R.string.secret_request_provider_google)
    "mistral" -> stringResource(R.string.secret_request_provider_mistral)
    "openai" -> stringResource(R.string.secret_request_provider_openai)
    "openrouter" -> stringResource(R.string.secret_request_provider_openrouter)
    else -> provider.replaceFirstChar { it.uppercase() }
}

/** The card's title for its kind (web SecretRequestToolCard `title`). */
@Composable
internal fun secretTitle(row: GetSecretRequestData): String {
    fun t(key: String) = (row.target[key] as? JsonPrimitive)?.content.orEmpty()
    val app = t("app").ifEmpty { row.title }
    val connection = t("connection")
    return when (row.kind) {
        "byok" -> t("provider").takeIf { it.isNotEmpty() }?.let { stringResource(R.string.secret_request_title_byok, providerName(it)) } ?: row.title
        "connection_credentials" -> if (connection.isEmpty()) stringResource(R.string.secret_request_titleOneConnection_connection_credentials, app) else stringResource(R.string.secret_request_title_connection_credentials, app, connection)
        "oauth_client" -> if (connection.isEmpty()) stringResource(R.string.secret_request_titleOneConnection_oauth_client, app) else stringResource(R.string.secret_request_title_oauth_client, app, connection)
        "google_integration_client" -> stringResource(R.string.secret_request_title_google_integration_client)
        "oauth_connect" -> if (connection.isEmpty()) stringResource(R.string.secret_request_titleOneConnection_oauth_connect, app) else stringResource(R.string.secret_request_title_oauth_connect, app, connection)
        "api_key" -> stringResource(R.string.secret_request_title_api_key, t("label"))
        "app_secret" -> if (connection.isEmpty()) stringResource(R.string.secret_request_titleOneConnection_app_secret, app) else stringResource(R.string.secret_request_title_app_secret, app, connection)
        else -> row.title
    }
}

@Composable
private fun destinationName(name: String): String =
    when (name) {
        "provider" -> stringResource(R.string.secret_request_destination_provider)
        "app" -> stringResource(R.string.secret_request_destination_app)
        "connection" -> stringResource(R.string.secret_request_destination_connection)
        "identifier" -> stringResource(R.string.secret_request_destination_identifier)
        "baseUrl" -> stringResource(R.string.secret_request_destination_baseUrl)
        "authType" -> stringResource(R.string.secret_request_destination_authType)
        "label" -> stringResource(R.string.secret_request_destination_label)
        "email" -> stringResource(R.string.secret_request_destination_email)
        "username" -> stringResource(R.string.secret_request_destination_username)
        "mode" -> stringResource(R.string.secret_request_destination_mode)
        "field" -> stringResource(R.string.secret_request_destination_field)
        else -> name
    }

@Composable
private fun fieldLabel(name: String, label: String?): String =
    label?.takeIf { it.isNotBlank() } ?: when (name) {
        "apiKey" -> stringResource(R.string.secret_request_field_apiKey)
        "token" -> stringResource(R.string.secret_request_field_token)
        "username" -> stringResource(R.string.secret_request_field_username)
        "password" -> stringResource(R.string.secret_request_field_password)
        "clientId" -> stringResource(R.string.secret_request_field_clientId)
        "clientSecret" -> stringResource(R.string.secret_request_field_clientSecret)
        "email" -> stringResource(R.string.secret_request_field_email)
        "shop" -> stringResource(R.string.secret_request_field_shop)
        else -> name
    }

@Composable
private fun providerName(p: GetSecretRequestDataConnectProvider?): String? =
    when (p) {
        GetSecretRequestDataConnectProvider.GOOGLE -> stringResource(R.string.secret_request_connectProvider_google)
        GetSecretRequestDataConnectProvider.SHOPIFY -> stringResource(R.string.secret_request_connectProvider_shopify)
        GetSecretRequestDataConnectProvider.MICROSOFT -> stringResource(R.string.secret_request_connectProvider_microsoft)
        GetSecretRequestDataConnectProvider.META -> stringResource(R.string.secret_request_connectProvider_meta)
        else -> null
    }

/**
 * The secret the agent asked for (web SecretRequestToolCard), under its tool row: what it
 * is, who asked for whom, where it goes (named read-only rows), and for the person it is
 * for the entry itself. Secret fields are password fields with no suggestions and no
 * autofill; the values live only in this card's memory (never saved state, never logged)
 * and are cleared once saved or cancelled; the window is secure while they can be typed.
 * Save sends them in one call to the card's own route (`submitSecretRequest`), which stores
 * them where the card names and settles it; a double tap sends once. An API key card is
 * still finished on the web or desktop app: its key is created through the app routes,
 * which a native session cannot call.
 * A connect card opens the provider's consent in the system browser (Custom Tab, D15) and
 * updates by itself from the server's event.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SecretRequestCard(desk: AgentDesk, id: String) {
    var row by remember(id) { mutableStateOf<GetSecretRequestData?>(null) }
    var error by remember(id) { mutableStateOf<String?>(null) }
    var connecting by remember(id) { mutableStateOf(false) }
    var busy by remember(id) { mutableStateOf(false) }
    var refusal by remember(id) { mutableStateOf<List<Say>>(emptyList()) }
    var takeover by remember(id) { mutableStateOf<Takeover?>(null) }
    var reconnectToMove by remember(id) { mutableStateOf(0L) }
    // Never rememberSaveable: a saved instance state is written to disk.
    val values = remember(id) { mutableStateMapOf<String, String>() }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val failedCopy = stringResource(R.string.secret_request_failed)
    LaunchedEffect(id) {
        row = runCatching { desk.api.getSecretRequest(id).data }.getOrNull()
        desk.changes.collect { c ->
            if (c.entity == "secret_request" && (c.id == null || c.id == id)) {
                runCatching { desk.api.getSecretRequest(id).data }.getOrNull()?.let {
                    row = it
                    if (it.status != "pending") {
                        connecting = false
                        values.clear()
                        takeover = null
                    }
                }
            }
        }
    }
    val r = row ?: return
    Card(
        modifier = Modifier.fillMaxWidth().testTag(AgentTags.secret(id)),
        shape = MaterialTheme.shapes.large,
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerHigh),
    ) {
        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(secretTitle(r), style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
            Text(stringResource(R.string.secret_request_subtitle), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            val requester = r.requesterName?.takeIf { it.isNotBlank() }
            if (requester != null) {
                Text(
                    if (r.agentName != null) stringResource(R.string.secret_request_askedByFor, r.agentName!!, requester) else stringResource(R.string.secret_request_askedFor, requester),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            for (d in r.destination) {
                Column {
                    Text(destinationName(d.name), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(d.value, style = MaterialTheme.typography.bodyMedium)
                }
            }
            val status = when (r.status) {
                "saved" -> {
                    val connect = r.kind == "oauth_connect"
                    val hint = r.hint?.takeIf { it.isNotBlank() }
                    when {
                        connect && hint != null -> stringResource(R.string.secret_request_connectedWithHint, hint)
                        connect -> stringResource(R.string.secret_request_connected)
                        hint != null -> stringResource(R.string.secret_request_savedWithHint, hint)
                        else -> stringResource(R.string.secret_request_saved)
                    }
                }
                "cancelled" -> stringResource(R.string.secret_request_cancelled)
                "expired" -> stringResource(R.string.secret_request_expired)
                else -> if (!r.canSubmit) {
                    when {
                        r.kind == "oauth_connect" && requester != null -> stringResource(R.string.secret_request_waitingForRequester, requester)
                        r.kind == "oauth_connect" -> stringResource(R.string.secret_request_waitingForConnect)
                        else -> stringResource(R.string.secret_request_waiting)
                    }
                } else {
                    null
                }
            }
            if (status != null) {
                Text(status, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.testTag(AgentTags.secretStatus(id)))
            }
            if (r.status == "pending" && r.canSubmit) {
                if (r.kind == "oauth_connect") {
                    val shopify = r.connect?.provider == GetSecretRequestDataConnectProvider.SHOPIFY
                    if (shopify) {
                        OutlinedTextField(
                            value = values["shop"].orEmpty(),
                            onValueChange = { values["shop"] = it },
                            label = { Text(stringResource(R.string.secret_request_field_shop)) },
                            placeholder = { Text(stringResource(R.string.secret_request_shopPlaceholder)) },
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false),
                            modifier = Modifier.fillMaxWidth().testTag(AgentTags.secretField(id, "shop")),
                        )
                    }
                    if (connecting) {
                        Text(stringResource(R.string.secret_request_connecting), style = MaterialTheme.typography.bodyMedium)
                    }
                    val provider = providerName(r.connect?.provider)
                    val connectFailedCopy = stringResource(R.string.secret_request_connectFailed)
                    val refusals = mapOf(
                        "connect_missing_value" to stringResource(R.string.secret_request_connectRefused_connect_missing_value),
                        "connect_invalid_value" to stringResource(R.string.secret_request_connectRefused_connect_invalid_value),
                        "connect_no_client" to stringResource(R.string.secret_request_connectRefused_connect_no_client),
                    )
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        sh.liaison.mobile.designsystem.PrimaryButton(
                            when {
                                connecting -> stringResource(R.string.secret_request_connectRetry)
                                provider != null -> stringResource(R.string.secret_request_connectWith, provider)
                                else -> stringResource(R.string.secret_request_connect)
                            },
                            {
                                error = null
                                busy = true
                                scope.launch {
                                    try {
                                        val started = desk.api.authorizeSecretRequest(
                                            id,
                                            AuthorizeSecretRequestRequest(display = AuthorizeSecretRequestRequestDisplay.TAB, shop = values["shop"]?.trim()?.ifEmpty { null }),
                                        ).data
                                        // Only an https consent page, in the system browser (never an embedded view).
                                        if (started.redirectUrl.startsWith("https://") && BrowserPages.open(context, started.redirectUrl)) connecting = true else error = connectFailedCopy
                                    } catch (e: CancellationException) {
                                        throw e
                                    } catch (e: ApiError) {
                                        error = refusals[(e as? ApiError.Http)?.code] ?: connectFailedCopy
                                    } finally {
                                        busy = false
                                    }
                                }
                            },
                            enabled = !busy,
                            testTag = AgentTags.secretConnect(id),
                        )
                        if (r.canCancel) CancelButton(desk, id, onDone = { row = it; values.clear() }, onError = { error = failedCopy })
                    }
                } else if (r.kind != "api_key") {
                    SecretEntryGuard()
                    for (f in r.fields) {
                        OutlinedTextField(
                            value = values[f.name].orEmpty(),
                            onValueChange = { values[f.name] = it },
                            label = { Text(fieldLabel(f.name, f.label)) },
                            singleLine = true,
                            visualTransformation = if (f.secret) PasswordVisualTransformation() else VisualTransformation.None,
                            keyboardOptions = KeyboardOptions(
                                keyboardType = if (f.secret) KeyboardType.Password else KeyboardType.Text,
                                autoCorrectEnabled = false,
                            ),
                            modifier = Modifier.fillMaxWidth().testTag(AgentTags.secretField(id, f.name)),
                        )
                    }
                    val missingCopy = stringResource(R.string.secret_request_missing)
                    // One call per Save: [busy] is set before the call starts, so a second tap
                    // in the same frame finds it (the button's enabled state follows a frame later).
                    fun submit(entered: Map<String, String>, takeOver: Boolean) {
                        if (busy) return
                        busy = true
                        refusal = emptyList()
                        takeover = null
                        scope.launch {
                            try {
                                val done = desk.api.submitSecretRequest(id, SubmitSecretRequestRequest(values = entered, takeOver = takeOver.takeIf { it })).data
                                values.clear()
                                reconnectToMove = done.reconnectToMove
                                row = done.request
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: ApiError) {
                                val http = e as? ApiError.Http
                                if (!takeOver && http?.status == 409 && http.code == "connection_held_by_member") {
                                    takeover = Takeover(entered, http.details["memberName"]?.takeIf { it.isNotBlank() })
                                } else {
                                    refusal = secretRefusal(e)
                                    // Settled or gone: nothing typed is kept, and the card shows its state.
                                    if (http != null && (http.status == 404 || (http.status == 409 && http.code != "secret_request_busy"))) {
                                        values.clear()
                                        runCatching { desk.api.getSecretRequest(id).data }.getOrNull()?.let { row = it }
                                    }
                                }
                            } finally {
                                busy = false
                            }
                        }
                    }
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        sh.liaison.mobile.designsystem.PrimaryButton(
                            stringResource(R.string.secret_request_save),
                            {
                                val entered = r.fields.associate { f -> f.name to (values[f.name].orEmpty().let { v -> if (f.secret) v else v.trim() }) }
                                if (r.fields.any { it.required && entered[it.name].isNullOrEmpty() }) {
                                    error = missingCopy
                                    return@PrimaryButton
                                }
                                error = null
                                submit(entered, takeOver = false)
                            },
                            enabled = !busy,
                            testTag = AgentTags.secretSave(id),
                        )
                        if (r.canCancel) CancelButton(desk, id, onDone = { row = it; values.clear(); takeover = null }, onError = { error = failedCopy })
                    }
                    takeover?.let { pending ->
                        Column(Modifier.testTag(AgentTags.secretTakeover(id)), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                pending.member?.let { stringResource(R.string.secret_request_takeoverNotice, it) }
                                    ?: stringResource(R.string.native_agent_secretTakeoverUnnamed),
                                style = MaterialTheme.typography.bodyMedium,
                            )
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                sh.liaison.mobile.designsystem.PrimaryButton(
                                    stringResource(R.string.secret_request_takeoverConfirm),
                                    { submit(pending.entered, takeOver = true) },
                                    enabled = !busy,
                                    testTag = AgentTags.secretTakeoverConfirm(id),
                                )
                                TextButton(
                                    onClick = { takeover = null },
                                    modifier = Modifier.heightIn(min = 48.dp).testTag(AgentTags.secretTakeoverCancel(id)),
                                ) { Text(stringResource(R.string.secret_request_cancel)) }
                            }
                        }
                    }
                } else {
                    // An API key is created through the app routes, which a native session
                    // cannot call: this card is finished on the web or desktop app.
                    Text(stringResource(R.string.native_agent_secretOnWeb), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (r.canCancel) CancelButton(desk, id, onDone = { row = it; values.clear() }, onError = { error = failedCopy })
                }
            }
            if (r.status == "saved" && reconnectToMove > 0) {
                Text(
                    stringResource(R.string.secret_request_reconnectToMove, reconnectToMove),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.testTag(AgentTags.secretReconnect(id)),
                )
            }
            if (refusal.isNotEmpty()) {
                Text(refusal.map { it.text() }.joinToString(" "), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.testTag(AgentTags.secretError(id)))
            }
            error?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
        }
    }
}

@Composable
private fun CancelButton(desk: AgentDesk, id: String, onDone: (GetSecretRequestData) -> Unit, onError: () -> Unit) {
    val scope = rememberCoroutineScope()
    TextButton(
        onClick = {
            scope.launch {
                try {
                    onDone(desk.api.cancelSecretRequest(id).data)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: ApiError) {
                    onError()
                }
            }
        },
        modifier = Modifier.heightIn(min = 48.dp).testTag(AgentTags.secretCancel(id)),
    ) { Text(stringResource(R.string.secret_request_cancel)) }
}
