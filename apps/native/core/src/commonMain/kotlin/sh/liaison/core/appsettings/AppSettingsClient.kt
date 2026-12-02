// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.appsettings

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.AppSettingsScope
import sh.liaison.core.api.AppToolAnswer
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.api.RequestKeys
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.Routes
import sh.liaison.core.contract.RunAppSettingsToolRequest

/** Field values of one scope (`GET /api/app-settings/:app/<scope>`), and the ones that could not be read. */
data class SettingsRead(val values: Map<String, JsonElement>, val errors: Map<String, SettingsReadError>)

/** Why a tool-backed value could not be read; `pending` when its get waits for approval. */
data class SettingsReadError(val code: String, val message: String) {
    val isPending: Boolean get() = code == "pending"
}

/**
 * What a unit section's Save sends (web SectionView `changed()`): the fields the person edited
 * ([staged], by field key) whose value differs from the one shown (the [stored] value, by field
 * key, or the field's default). A field nobody edited is never sent, in particular one whose
 * value could not be read: the server reads the whole object, sets the sent paths and writes it
 * back, so an unread field sent as null or its default would overwrite the stored value.
 */
object UnitChanges {
    fun of(section: SettingsSection, staged: Map<String, JsonElement>, stored: Map<String, JsonElement>): Map<String, JsonElement> {
        val fields = section.fields.associateBy { it.key }
        return staged.filter { (key, value) ->
            val field = fields[key] ?: return@filter false
            !SettingsValues.same(value, field.valueOrDefault(stored[key]))
        }
    }
}

/** What a save did. */
sealed interface SaveOutcome {
    /** Saved: [values] by field path, as the server stored them. */
    data class Saved(val values: Map<String, JsonElement>) : SaveOutcome

    /** Waits for approval: nothing changed yet (never shown as saved). */
    data class Pending(val approvalRequestId: String?) : SaveOutcome
}

/** What one app tool call did, never thrown (web `ToolOutcome`). */
sealed interface ToolOutcome {
    data class Ok(val data: JsonElement) : ToolOutcome

    data class Pending(val approvalRequestId: String?) : ToolOutcome

    /** Refused or failed; [status] 0 = no answer (offline), 200 = a tool's own `{ error }`. */
    data class Failed(val status: Int, val code: String, val message: String) : ToolOutcome {
        val isOffline: Boolean get() = status == 0
    }
}

/**
 * An app's declarative settings as the native apps reach them: the page
 * (`/api/app-settings/:app/sections`), its values and saves (`/api/app-settings/:app/<scope>`)
 * and the app's tools behind list, tree, options and custom blocks
 * (`/api/app-tools/<app>/<tool>`, the person's scopes and approvals). One app's saves run
 * one at a time (web `saveQueues`): a tool-backed field is written by reading the whole
 * object and writing it back, so two saves in flight lose the first.
 */
class AppSettingsClient(private val api: LiaisonApi) {
    private val saveLocks = HashMap<String, Mutex>()
    private val keys = RequestKeys()

    /** Per add-on: the tools its settings page names, run through the ops route (D28). */
    private val opsTools = HashMap<String, Set<String>>()

    @Throws(ApiError::class, CancellationException::class)
    suspend fun page(app: String, addOn: Boolean = false): SettingsPage {
        val data = api.getAppSettingsSections(app)
        val page = SettingsPage.parse(app, ContractJson.encodeToJsonElement(sh.liaison.core.contract.GetAppSettingsSectionsData.serializer(), data), frames = addOn)
        // An add-on has no in-tree tool routes: the tools its page names run through the
        // settings ops route (D28), which refuses any other.
        if (addOn) opsTools[app] = SettingsCompat.namedTools(page)
        return page
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun read(app: String, scope: SettingsScope): SettingsRead {
        val data = api.getAppSettings(app, scope.api)
        return SettingsRead(
            values = data.values,
            errors = data.errors.orEmpty().mapValues { (_, e) -> SettingsReadError(e.code, e.message) },
        )
    }

    /**
     * Saves one field ([path] = its key). Throws [ApiError] on a refusal (403, 409, 422 with the
     * message). The save carries a request key kept per content until it has an answer, so a
     * Retry after a lost answer answers the first save (a gated one parks one approval).
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun save(app: String, scope: SettingsScope, path: String, value: JsonElement): SaveOutcome =
        serialized(app, scope) {
            val answer = patch(app, scope, JsonObject(mapOf("path" to JsonPrimitive(path), "value" to value)))
            pendingOf(answer) ?: SaveOutcome.Saved(
                mapOf(path to ((answer as? JsonObject)?.let { if ("value" in it) it["value"] else null } ?: value)),
            )
        }

    /**
     * Saves a tool-backed [section] as one unit (one set call, one approval), keyed as [save].
     * Only the [staged] edits whose value differs from the [stored] one go ([UnitChanges]):
     * never a field the person did not change, so a field that could not be read is never
     * written over. Nothing changed: nothing is sent, and the answer is an empty [SaveOutcome.Saved].
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun saveUnit(
        app: String,
        section: SettingsSection,
        staged: Map<String, JsonElement>,
        stored: Map<String, JsonElement>,
    ): SaveOutcome {
        val values = UnitChanges.of(section, staged, stored)
        if (values.isEmpty()) return SaveOutcome.Saved(emptyMap())
        return serialized(app, section.scope) {
            val answer = patch(app, section.scope, JsonObject(mapOf("values" to JsonObject(values))))
            pendingOf(answer) ?: SaveOutcome.Saved(((answer as? JsonObject)?.get("values") as? JsonObject) ?: values)
        }
    }

    /** One settings PATCH with its request key: kept while the save may have run (see [RequestKeys]). */
    private suspend fun patch(app: String, scope: SettingsScope, body: JsonObject): JsonElement {
        val action = "settings/$app/${scope.wire}:$body"
        val key = keys.key(action)
        return try {
            api.patchAppSettings(app, scope.api, body, idempotencyKey = key).also { keys.answered(action) }
        } catch (e: ApiError) {
            keys.failed(action, e)
            throw e
        }
    }

    /** Whether this build has a route for [app]'s [tool] (else the block draws its fallback). */
    fun hasTool(app: String, tool: String): Boolean = routeOf(app, tool) != null || opsTools[app]?.contains(tool) == true

    /**
     * Runs one of [app]'s tools as the person. A write ([write]) carries a request key kept
     * per call content (tool and params) until that call has an answer, so pressing again after a lost answer
     * answers the first call instead of creating twice (SES-2).
     */
    suspend fun run(app: String, tool: String, params: JsonObject = JsonObject(emptyMap()), write: Boolean = false): ToolOutcome {
        val route = routeOf(app, tool)
        val viaOps = route == null && opsTools[app]?.contains(tool) == true
        if (route == null && !viaOps) return ToolOutcome.Failed(404, NO_ROUTE, "$app:$tool")
        // One key per call content (tool + params), never one per tool: two different creates
        // of one Save each keep their own key, and resending one reuses only its own.
        val action = "$app/$tool:$params"
        val key = if (write) keys.key(action) else null
        return try {
            val answer = if (route != null) {
                api.runAppTool(route, params, idempotencyKey = key)
            } else {
                api.runAppSettingsTool(app, tool, RunAppSettingsToolRequest(params = params), idempotencyKey = key)
            }
            if (write) keys.answered(action)
            when (answer) {
                is AppToolAnswer.Blocked -> ToolOutcome.Pending(
                    ((answer.blocked as? JsonObject)?.get("approvalRequestId") as? JsonPrimitive)?.contentOrNull,
                )
                is AppToolAnswer.Done -> {
                    val err = (answer.data as? JsonObject)?.get("error") as? JsonObject
                    val code = (err?.get("code") as? JsonPrimitive)?.contentOrNull
                    if (code != null) {
                        ToolOutcome.Failed(200, code, (err["message"] as? JsonPrimitive)?.contentOrNull ?: code)
                    } else {
                        ToolOutcome.Ok(answer.data)
                    }
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError) {
            if (write) keys.failed(action, e)
            failure(e)
        }
    }

    /** Sign-out / server switch: nothing kept. */
    fun clear() {
        keys.clear()
        opsTools.clear()
    }

    /** Whether this client talks to [api] (the session it was made for). */
    fun isFor(api: LiaisonApi): Boolean = this.api === api

    private suspend fun <T> serialized(app: String, scope: SettingsScope, block: suspend () -> T): T {
        val lock = saveLocks.getOrPut("$app/${scope.wire}") { Mutex() }
        return lock.withLock { block() }
    }

    private fun pendingOf(answer: JsonElement): SaveOutcome.Pending? {
        val pending = (answer as? JsonObject)?.get("pending") as? JsonObject ?: return null
        return SaveOutcome.Pending((pending["approvalRequestId"] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull)
    }

    companion object {
        /** A tool this build has no route for. */
        const val NO_ROUTE: String = "no_native_route"

        private var current: AppSettingsClient? = null

        /**
         * The one client of [api]'s signed-in session: the request keys of saves and
         * creates whose answer was lost outlive the screen, so leaving the settings and coming
         * back to press again answers the first write instead of making it twice. Another
         * [api] (a sign-out, a server switch) starts a new client: nothing is kept across.
         */
        fun forSession(api: LiaisonApi): AppSettingsClient =
            current?.takeIf { it.isFor(api) } ?: AppSettingsClient(api).also {
                current?.clear()
                current = it
            }

        private fun routeOf(app: String, tool: String) =
            Routes.all.firstOrNull { it.method == "POST" && it.path == "/api/app-tools/$app/$tool" }

        /** An [ApiError] as a tool outcome: offline = status 0. */
        fun failure(e: ApiError): ToolOutcome.Failed = when (e) {
            is ApiError.Http -> ToolOutcome.Failed(e.status, e.code ?: "error", e.serverMessage)
            is ApiError.RateLimited -> ToolOutcome.Failed(429, e.code ?: "rate_limited", e.message ?: "")
            is ApiError.Offline -> ToolOutcome.Failed(0, "offline", e.message ?: "")
            else -> ToolOutcome.Failed(-1, "error", e.message ?: "")
        }
    }
}

internal val SettingsScope.api: AppSettingsScope
    get() = if (this == SettingsScope.ORG) AppSettingsScope.ORG else AppSettingsScope.USER
