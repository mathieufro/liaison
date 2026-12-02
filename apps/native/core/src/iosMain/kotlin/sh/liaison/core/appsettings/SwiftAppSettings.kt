// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.appsettings

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * For Swift: the app settings model with its JSON as text. A Kotlin `JsonObject` or
 * `JsonArray` reaches Swift as a bridged dictionary or list that Swift cannot cast back to a
 * `JsonElement` (nor read a `Map<String, JsonElement>` holding one), so every value, tool
 * answer and tool params crosses as JSON text here. The logic stays the core's: this only
 * parses and prints at the boundary.
 */
object SwiftAppSettings {
    private val json = Json { ignoreUnknownKeys = true }

    private fun parse(text: String?): JsonElement? = text?.let { runCatching { json.parseToJsonElement(it) }.getOrNull() }

    private fun obj(text: String): JsonObject = parse(text) as? JsonObject ?: JsonObject(emptyMap())

    /**
     * The page out of `GET /api/app-settings/:app/sections`'s data, as text; [frames]: an
     * add-on's page, its own custom blocks drawn in its frame ([SettingsBlock.Frame]).
     */
    fun page(app: String, dataText: String, frames: Boolean): SettingsPage =
        SettingsPage.parse(app, parse(dataText) ?: JsonObject(emptyMap()), frames)

    /** The page as the server answers it ([AppSettingsClient.page]); [addOn]: an add-on's page (D28). */
    @Throws(Exception::class)
    suspend fun loadPage(client: AppSettingsClient, app: String, addOn: Boolean): SettingsPage = client.page(app, addOn)

    /**
     * Whether [sections] of [app] (an app needing settings format [requiredSchema]) show the one
     * calm "Update the app to see every setting" row ([SettingsCompat.needsUpdate], S30).
     */
    fun needsUpdate(app: String, sections: List<SettingsSection>, requiredSchema: Int?): Boolean =
        SettingsCompat.needsUpdate(SettingsPage(app, sections), requiredSchema)

    /** One scope's values and read errors: values as a JSON object text. */
    @Throws(Exception::class)
    suspend fun read(client: AppSettingsClient, app: String, scope: SettingsScope): SwiftSettingsRead {
        val read = client.read(app, scope)
        return SwiftSettingsRead(JsonObject(read.values).toString(), read.errors)
    }

    /** Saves one field; [valueText] is its value as JSON. The answer's saved values come back as text. */
    @Throws(Exception::class)
    suspend fun save(client: AppSettingsClient, app: String, scope: SettingsScope, path: String, valueText: String): SwiftSaveOutcome =
        outcome(client.save(app, scope, path, parse(valueText) ?: kotlinx.serialization.json.JsonNull))

    /**
     * Saves a unit [section]: [stagedText] is the person's edits and [storedText] the stored
     * values (JSON objects by field key). Only the edits that change a value go ([UnitChanges]).
     */
    @Throws(Exception::class)
    suspend fun saveUnit(client: AppSettingsClient, app: String, section: SettingsSection, stagedText: String, storedText: String): SwiftSaveOutcome =
        outcome(client.saveUnit(app, section, obj(stagedText), obj(storedText)))

    /** What a unit [section]'s Save would send ([UnitChanges]), as a JSON object text. */
    fun unitChanges(section: SettingsSection, stagedText: String, storedText: String): String =
        JsonObject(UnitChanges.of(section, obj(stagedText), obj(storedText))).toString()

    /** The client of [api]'s signed-in session ([AppSettingsClient.forSession]). */
    fun client(api: sh.liaison.core.api.LiaisonApi): AppSettingsClient = AppSettingsClient.forSession(api)

    /** Runs a tool with [paramsText] (a JSON object); an `Ok` answer's data comes back as text. */
    @Throws(Exception::class)
    suspend fun run(client: AppSettingsClient, app: String, tool: String, paramsText: String, write: Boolean): SwiftToolOutcome =
        when (val out = client.run(app, tool, obj(paramsText), write)) {
            is ToolOutcome.Ok -> SwiftToolOutcome(out.data.toString(), pending = false, failure = null)
            is ToolOutcome.Pending -> SwiftToolOutcome(null, pending = true, failure = null)
            is ToolOutcome.Failed -> SwiftToolOutcome(null, pending = false, failure = out)
        }

    private fun outcome(out: SaveOutcome): SwiftSaveOutcome = when (out) {
        is SaveOutcome.Saved -> SwiftSaveOutcome(JsonObject(out.values).toString(), pending = false)
        is SaveOutcome.Pending -> SwiftSaveOutcome(null, pending = true)
    }

    /** A field's default as JSON text, null when it has none. */
    fun defaultText(field: SettingsField): String? = field.default?.toString()

    /** What [field]'s typed value ([valueText], JSON) would be refused for, or null. */
    fun problem(field: SettingsField, valueText: String?): FieldProblem? = SettingsValues.problem(field, parse(valueText))

    /** The choices an options tool answered ([dataText], JSON). */
    fun options(dataText: String): List<ToolOption> = SettingsValues.optionsOf(parse(dataText))

    /** A tree block's editor out of its list tool's answer ([dataText], JSON). */
    fun tree(dataText: String, maxDepth: Int): TreeEditor = TreeEditor.load(parse(dataText), maxDepth)

    /** The reorder tool's params, as JSON text. */
    fun reorderParams(editor: TreeEditor): String = editor.reorderParams().toString()

    fun idSegment(dataText: String): IdSegmentDraft = IdSegmentDraft.of(parse(dataText))

    fun idSegmentParams(draft: IdSegmentDraft): String = draft.params().toString()

    fun teamValues(dataText: String): List<IdSegmentValue> = IdSegmentDraft.teamValues(parse(dataText))

    fun namedValues(dataText: String): List<IdSegmentValue> = IdSegmentDraft.namedValues(parse(dataText))

    fun inboxes(dataText: String): List<InboxSettings> = InboxSettings.list(parse(dataText))

    fun inboxUpdateParams(inbox: InboxSettings): String = inbox.updateParams().toString()

    fun apiInboxParams(name: String, replyViaInboxId: String?, replyFromEmail: String?, defaultTeam: String?, restricted: Boolean): String =
        InboxSettings.apiInboxParams(name, replyViaInboxId, replyFromEmail, defaultTeam, restricted).toString()
}

/** [SwiftAppSettings.read]: the values as a JSON object text, and the fields that could not be read. */
data class SwiftSettingsRead(val valuesText: String, val errors: Map<String, SettingsReadError>)

/** [SwiftAppSettings.save]: saved (the stored values as a JSON object text) or waiting for approval. */
data class SwiftSaveOutcome(val valuesText: String?, val pending: Boolean)

/** [SwiftAppSettings.run]: the tool's data as text, or parked for approval, or the failure. */
data class SwiftToolOutcome(val dataText: String?, val pending: Boolean, val failure: ToolOutcome.Failed?)
