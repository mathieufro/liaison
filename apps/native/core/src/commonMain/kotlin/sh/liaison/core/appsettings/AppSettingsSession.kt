// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.appsettings

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.JsonElement
import sh.liaison.core.api.ApiError

/** A field's save state beside its label (web FieldBlock): Saved, Waiting for approval, Not saved. */
enum class FieldStatus { IDLE, SAVING, SAVED, PENDING, FAILED }

/** One field's state: [attempt] is the value being saved, waiting or refused, shown in place of the stored one. */
data class FieldState(val status: FieldStatus, val attempt: JsonElement?, val error: String?) {
    companion object {
        val IDLE: FieldState = FieldState(FieldStatus.IDLE, null, null)
    }
}

/** Why the page could not be shown: each has its own calm line, never an empty page. */
enum class PageFailure {
    /** No answer: offline, and nothing cached. */
    OFFLINE,

    /** 410: the app is Off in this workspace. */
    APP_OFF,

    /** 404 / 403: no settings here for this person (or the app is restricted away from them). */
    UNAVAILABLE,

    /** 429. */
    RATE_LIMITED,

    /** Anything else (5xx, an unreadable answer). */
    FAILED,
}

/** Where a section's edits wait before one Save (a unit section, web `unitSetTool`). */
data class UnitDraft(val values: Map<String, JsonElement>, val state: FieldState)

data class AppSettingsState(
    val loading: Boolean,
    val page: SettingsPage?,
    val failure: PageFailure?,
    /** Values by `<scope>:<key>`. */
    val values: Map<String, JsonElement>,
    /** Read errors by `<scope>:<key>`. */
    val readErrors: Map<String, SettingsReadError>,
    /** Field save states by `<scope>:<key>`. */
    val fields: Map<String, FieldState>,
    /** Unit sections' staged edits by section id. */
    val units: Map<String, UnitDraft>,
) {
    /** The value a field shows: the attempt being saved, else the stored value, else its default. */
    fun value(section: SettingsSection, field: SettingsField): JsonElement {
        val k = keyOf(section.scope, field.key)
        units[section.id]?.values?.get(field.key)?.let { return it }
        fields[k]?.attempt?.let { return it }
        return field.valueOrDefault(values[k])
    }

    fun field(section: SettingsSection, field: SettingsField): FieldState = fields[keyOf(section.scope, field.key)] ?: FieldState.IDLE

    fun readError(section: SettingsSection, field: SettingsField): SettingsReadError? = readErrors[keyOf(section.scope, field.key)]

    /** The stored values of [section]'s fields, by field key (a field not read is absent). */
    fun stored(section: SettingsSection): Map<String, JsonElement> =
        section.fields.mapNotNull { f -> values[keyOf(section.scope, f.key)]?.let { f.key to it } }.toMap()

    /** What the unit section's Save would send: its staged edits that change a value ([UnitChanges]). */
    fun unitChanges(section: SettingsSection): Map<String, JsonElement> =
        units[section.id]?.let { UnitChanges.of(section, it.values, stored(section)) }.orEmpty()

    companion object {
        val INITIAL: AppSettingsState = AppSettingsState(true, null, null, emptyMap(), emptyMap(), emptyMap(), emptyMap())

        fun keyOf(scope: SettingsScope, key: String): String = "${scope.wire}:$key"
    }
}

/**
 * The state machine of one app's settings page, shared by both apps: load the sections and
 * both scopes' values; save a field on change (Saving -> Saved | Waiting for approval |
 * Not saved with the server's message and Retry); stage a unit section's edits for one Save.
 * A save of the same value as stored is skipped; a failed one keeps the typed value on
 * screen so nothing is lost.
 */
class AppSettingsSession(
    private val client: AppSettingsClient,
    val app: String,
    /** An add-on's page: its custom blocks draw in its frame, its tools run through the ops route. */
    val addOn: Boolean = false,
) {
    private val _state = MutableStateFlow(AppSettingsState.INITIAL)
    val state: StateFlow<AppSettingsState> = _state.asStateFlow()

    /**
     * Loads (or reloads) the page and its values. The page is the server's answer as is: it is
     * the authority on which org sections the person administers (its scope check honours the
     * family wildcards a role grants, `tickets:*`), so the app never filters it again.
     */
    suspend fun load() {
        _state.update { it.copy(loading = true) }
        val page = try {
            client.page(app, addOn)
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError) {
            _state.update { it.copy(loading = false, failure = failureOf(e)) }
            return
        }
        val values = HashMap<String, JsonElement>()
        val errors = HashMap<String, SettingsReadError>()
        var failure: PageFailure? = null
        for (scope in page.sections.map { it.scope }.distinct()) {
            try {
                val read = client.read(app, scope)
                read.values.forEach { (k, v) -> values[AppSettingsState.keyOf(scope, k)] = v }
                read.errors.forEach { (k, v) -> errors[AppSettingsState.keyOf(scope, k)] = v }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                failure = failureOf(e)
            }
        }
        _state.update {
            // A field still saving or refused keeps its attempt; the rest are fresh.
            val kept = it.fields.filterValues { f -> f.status == FieldStatus.SAVING || f.status == FieldStatus.FAILED }
            it.copy(loading = false, page = if (failure == null) page else it.page, failure = failure, values = values, readErrors = errors, fields = kept)
        }
    }

    /** Saves [value] for [field] of [section] (a unit section stages it instead). */
    suspend fun commit(section: SettingsSection, field: SettingsField, value: JsonElement) {
        if (section.unitSetTool != null) {
            stage(section, field, value)
            return
        }
        val k = AppSettingsState.keyOf(section.scope, field.key)
        val now = _state.value
        val current = now.fields[k]
        if (current?.status == FieldStatus.SAVING) return
        if (current?.attempt == null && current?.status != FieldStatus.FAILED && SettingsValues.same(value, field.valueOrDefault(now.values[k]))) return
        setField(k, FieldState(FieldStatus.SAVING, value, null))
        try {
            when (val out = client.save(app, section.scope, field.key, value)) {
                is SaveOutcome.Pending -> setField(k, FieldState(FieldStatus.PENDING, value, null))
                is SaveOutcome.Saved -> _state.update {
                    it.copy(
                        values = it.values + (k to (out.values[field.key] ?: value)),
                        fields = it.fields + (k to FieldState(FieldStatus.SAVED, null, null)),
                        readErrors = it.readErrors - k,
                    )
                }
            }
        } catch (e: CancellationException) {
            setField(k, FieldState(FieldStatus.FAILED, value, null))
            throw e
        } catch (e: ApiError) {
            setField(k, FieldState(FieldStatus.FAILED, value, messageOf(e)))
        }
    }

    /** Sends a refused field's value again. */
    suspend fun retry(section: SettingsSection, field: SettingsField) {
        val attempt = _state.value.fields[AppSettingsState.keyOf(section.scope, field.key)]?.attempt ?: return
        commit(section, field, attempt)
    }

    /** Stages an edit of a unit section (shown at once, saved with [saveUnit]). */
    fun stage(section: SettingsSection, field: SettingsField, value: JsonElement) {
        _state.update {
            val d = it.units[section.id] ?: UnitDraft(emptyMap(), FieldState.IDLE)
            it.copy(units = it.units + (section.id to UnitDraft(d.values + (field.key to value), FieldState.IDLE)))
        }
    }

    /** The unit section's staged changes, 0 when none. */
    fun unsavedCount(section: SettingsSection): Int = _state.value.unitChanges(section).size

    /** Saves the unit section's changed fields in one write (one approval when gated); only those ([UnitChanges]). */
    suspend fun saveUnit(section: SettingsSection) {
        val d = _state.value.units[section.id] ?: return
        if (d.state.status == FieldStatus.SAVING || d.values.isEmpty()) return
        setUnit(section.id, d.copy(state = FieldState(FieldStatus.SAVING, null, null)))
        try {
            when (val out = client.saveUnit(app, section, d.values, _state.value.stored(section))) {
                is SaveOutcome.Pending -> setUnit(section.id, d.copy(state = FieldState(FieldStatus.PENDING, null, null)))
                is SaveOutcome.Saved -> _state.update {
                    it.copy(
                        values = it.values + out.values.mapKeys { (key, _) -> AppSettingsState.keyOf(section.scope, key) },
                        units = it.units - section.id,
                    )
                }
            }
        } catch (e: CancellationException) {
            setUnit(section.id, d.copy(state = FieldState(FieldStatus.FAILED, null, null)))
            throw e
        } catch (e: ApiError) {
            setUnit(section.id, d.copy(state = FieldState(FieldStatus.FAILED, null, messageOf(e))))
        }
    }

    /** Drops the unit section's staged edits. */
    fun discardUnit(section: SettingsSection) {
        _state.update { it.copy(units = it.units - section.id) }
    }

    private fun setField(k: String, f: FieldState) = _state.update { it.copy(fields = it.fields + (k to f)) }

    private fun setUnit(id: String, d: UnitDraft) = _state.update { it.copy(units = it.units + (id to d)) }

    companion object {
        fun failureOf(e: ApiError): PageFailure = when (e) {
            is ApiError.Offline -> PageFailure.OFFLINE
            is ApiError.RateLimited -> PageFailure.RATE_LIMITED
            is ApiError.Http -> when (e.status) {
                410 -> PageFailure.APP_OFF
                403, 404 -> PageFailure.UNAVAILABLE
                429 -> PageFailure.RATE_LIMITED
                else -> PageFailure.FAILED
            }
            else -> PageFailure.FAILED
        }

        /** The server's own message for a refusal (shown as is, as the web does); null offline. */
        fun messageOf(e: ApiError): String? = when (e) {
            is ApiError.Http -> e.serverMessage.ifBlank { null }
            is ApiError.Offline -> null
            else -> e.message
        }
    }
}
