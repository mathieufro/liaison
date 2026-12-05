// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.contract.CreateRoutineRequest
import sh.liaison.core.contract.CreateRoutineRequestKind
import sh.liaison.core.contract.ListRoutineTemplatesDataItem
import sh.liaison.core.contract.ListRoutinesDataItem

/**
 * A place a template left empty because the project has no status of that label (web
 * flow-model `TemplateHole`): the value's path (object keys as strings, array indexes as
 * numbers), and what the prefill put there ("" for a whole placeholder, or an array's length
 * once the empty entry was dropped).
 */
data class AutomationHole(val label: String, val path: List<JsonPathKey>, val filled: JsonPrimitive)

/** One step of a JSON path: an object key or an array index. */
sealed interface JsonPathKey {
    data class Key(val name: String) : JsonPathKey
    data class Index(val at: Int) : JsonPathKey
}

/** A "New automation" draft from one of the projects app's flow templates. */
data class AutomationDraft(
    val templateKey: String,
    /** The routine's identifier (kebab-case, never shown). */
    val name: String,
    /** Its human name, "<template> · <project>", editable. */
    val title: String,
    val description: String,
    val event: String,
    val prompt: String,
    val scopes: List<String>,
    val flow: JsonObject,
    val eventFilter: JsonObject?,
    val holes: List<AutomationHole>,
)

/** Why the draft cannot be created yet (each app says it with its `projects.automations.*` string). */
enum class AutomationProblem { NAME_REQUIRED, DESCRIPTION_REQUIRED, MISSING_STATUSES }

/** When an automation last ran and how it ended. */
data class AutomationLastRun(val at: String, val status: String)

/** A status of the project, as the template filler reads it. */
data class AutomationStatus(val id: String, val label: String)

/**
 * A project's Automations (app-tab:projects:automations, web ProjectAutomations.tsx), the rules
 * both apps share: which routines are the project's, the flow templates, the prefill of a
 * template for the project, and the routine the draft creates (through the routines create
 * path, so the routine approval rules apply).
 */
object ProjectAutomations {
    /**
     * The project's automations from the caller's own and the shared routines (the server's
     * `?projectId=` list: own or shared, whose event filter names the project), by name.
     */
    fun forProject(mine: List<ListRoutinesDataItem>, shared: List<ListRoutinesDataItem>, projectId: String): List<ListRoutinesDataItem> {
        val id = projectId.lowercase()
        val seen = mutableSetOf<String>()
        return (mine + shared)
            .filter { seen.add(it.id) }
            .filter { (it.eventFilter?.get("projectId") as? JsonPrimitive)?.contentOrNull?.lowercase() == id }
            .sortedBy { it.name }
    }

    /** The projects app's flow templates (the ones "New automation" offers). */
    fun templates(all: List<ListRoutineTemplatesDataItem>): List<ListRoutineTemplatesDataItem> =
        all.filter { it.appName == "projects" && it.flow != null && it.event != null }

    /** The template title's string key (`projects.automations.template_<key>`). */
    fun templateTitleKey(templateKey: String): String = "projects.automations.template_" + templateKey.replace('-', '_')

    private fun norm(s: String) = s.trim().lowercase().replace(Regex("[\\s_-]+"), "_")

    private val PROJECT = Regex("\\{\\{\\s*projectId\\s*\\}\\}")
    private val STATUS = Regex("\\{\\{\\s*status:([^}]+)\\}\\}")

    /**
     * The draft of [template] for the project: `{{projectId}}` and `{{status:<label>}}` filled
     * leniently (a status the project lacks becomes "" and a hole the person fills by choosing a
     * status), as the web's `fillTemplate`. [templateTitle] is the template's localized title.
     */
    fun draft(
        template: ListRoutineTemplatesDataItem,
        projectId: String,
        projectName: String,
        statuses: List<AutomationStatus>,
        templateTitle: String,
        nowMs: Long,
    ): AutomationDraft {
        val byLabel = statuses.associate { norm(it.label) to it.id }
        val holes = mutableListOf<AutomationHole>()
        fun fill(s: String, lacking: MutableList<String>): String =
            STATUS.replace(PROJECT.replace(s, projectId)) { m ->
                val label = m.groupValues[1]
                val id = byLabel[norm(label)]
                if (id == null) lacking += label.trim()
                id ?: ""
            }

        fun walk(v: JsonElement, path: List<JsonPathKey>): JsonElement = when (v) {
            is JsonPrimitive -> if (v.isString) {
                val lacking = mutableListOf<String>()
                val out = fill(v.content, lacking)
                for (label in lacking) holes += AutomationHole(label, path, JsonPrimitive(out))
                JsonPrimitive(out)
            } else v
            is JsonArray -> {
                val before = holes.size
                val kept = v.mapIndexed { i, x -> walk(x, path + JsonPathKey.Index(i)) }
                    .filter { !(it is JsonPrimitive && it.isString && it.content == "") }
                if (kept.size < v.size) {
                    val mine = holes.subList(before, holes.size).toList()
                    while (holes.size > before) holes.removeAt(holes.size - 1)
                    for (h in mine) {
                        val dropped = h.path.size == path.size + 1 && h.filled.isString && h.filled.content == ""
                        holes += if (dropped) AutomationHole(h.label, path, JsonPrimitive(kept.size)) else h
                    }
                }
                JsonArray(kept)
            }
            is JsonObject -> JsonObject(v.mapValues { (k, x) -> walk(x, path + JsonPathKey.Key(k)) })
        }

        val flow = walk(JsonObject(template.flow ?: emptyMap()), listOf(JsonPathKey.Key("flow"))) as JsonObject
        val filter = template.eventFilter?.let { walk(JsonObject(it), listOf(JsonPathKey.Key("eventFilter"))) as JsonObject }
        return AutomationDraft(
            templateKey = template.templateKey,
            name = name(template.templateKey, projectName, nowMs),
            title = "$templateTitle · $projectName".take(TITLE_MAX),
            description = template.description,
            event = template.event.orEmpty(),
            prompt = template.prompt ?: template.description,
            scopes = template.scopes.orEmpty(),
            flow = flow,
            eventFilter = filter,
            holes = holes,
        )
    }

    const val TITLE_MAX = 120

    /** A routine identifier (kebab-case, at most 60) from the template and project, with a short time suffix. */
    fun name(templateKey: String, projectName: String, nowMs: Long): String {
        val slug = fold("$templateKey-$projectName").lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-')
        val suffix = nowMs.toString(36).takeLast(5)
        val base = slug.take(60 - suffix.length - 1).trimEnd('-').ifEmpty { templateKey }
        return "$base-$suffix"
    }

    private fun fold(s: String): String = buildString {
        for (c in s) append(
            when (c.lowercaseChar()) {
                in "àáâãäå" -> 'a'; in "çć" -> 'c'; in "èéêë" -> 'e'; in "ìíîï" -> 'i'; 'ñ' -> 'n'
                in "òóôõöø" -> 'o'; in "ùúûü" -> 'u'; in "ýÿ" -> 'y'; else -> c
            },
        )
    }

    private fun root(d: AutomationDraft): JsonObject =
        JsonObject(buildMap { put("flow", d.flow); d.eventFilter?.let { put("eventFilter", it) } })

    private fun valueAt(root: JsonElement, path: List<JsonPathKey>): JsonElement? {
        var at: JsonElement? = root
        for (k in path) at = when (k) {
            is JsonPathKey.Key -> (at as? JsonObject)?.get(k.name)
            is JsonPathKey.Index -> (at as? JsonArray)?.getOrNull(k.at)
        }
        return at
    }

    /** The status labels still to choose: those whose place is still as the prefill left it. */
    fun missingStatuses(d: AutomationDraft): List<String> {
        val r = root(d)
        val out = linkedSetOf<String>()
        for (h in d.holes) {
            val v = valueAt(r, h.path)
            val open = if (!h.filled.isString) (v as? JsonArray)?.size?.toString() == h.filled.content else v == h.filled
            if (open) out += h.label
        }
        return out.toList()
    }

    /** The draft with [statusId] chosen for every place left empty for [label]. */
    fun choose(d: AutomationDraft, label: String, statusId: String): AutomationDraft {
        var r: JsonElement = root(d)
        for (h in d.holes.filter { it.label == label }) {
            val v = valueAt(r, h.path)
            val replacement: JsonElement = if (!h.filled.isString) {
                val arr = v as? JsonArray ?: continue
                if (arr.size.toString() != h.filled.content) continue
                JsonArray(arr + JsonPrimitive(statusId))
            } else {
                if (v != h.filled) continue
                JsonPrimitive(if (h.filled.content.isEmpty()) statusId else h.filled.content + statusId)
            }
            r = setAt(r, h.path, replacement)
        }
        val obj = r as JsonObject
        return d.copy(flow = obj["flow"] as JsonObject, eventFilter = obj["eventFilter"] as? JsonObject)
    }

    private fun setAt(root: JsonElement, path: List<JsonPathKey>, value: JsonElement): JsonElement {
        if (path.isEmpty()) return value
        val head = path.first()
        val rest = path.drop(1)
        return when (head) {
            is JsonPathKey.Key -> {
                val o = root as? JsonObject ?: return root
                JsonObject(o + (head.name to setAt(o[head.name] ?: JsonObject(emptyMap()), rest, value)))
            }
            is JsonPathKey.Index -> {
                val a = root as? JsonArray ?: return root
                if (head.at !in a.indices) return root
                JsonArray(a.mapIndexed { i, x -> if (i == head.at) setAt(x, rest, value) else x })
            }
        }
    }

    /** What still stops "Create the automation" (the server checks the flow itself). */
    fun problem(d: AutomationDraft): AutomationProblem? = when {
        d.title.isBlank() -> AutomationProblem.NAME_REQUIRED
        d.description.isBlank() -> AutomationProblem.DESCRIPTION_REQUIRED
        missingStatuses(d).isNotEmpty() -> AutomationProblem.MISSING_STATUSES
        else -> null
    }

    /** The routine the draft creates (an event routine, on). */
    fun request(d: AutomationDraft): CreateRoutineRequest = CreateRoutineRequest(
        name = d.name,
        title = d.title.trim(),
        description = d.description.trim().take(200),
        kind = CreateRoutineRequestKind.EVENT,
        event = d.event,
        prompt = d.prompt,
        scopes = d.scopes,
        enabled = true,
        eventFilter = d.eventFilter,
        flow = d.flow,
    )

    /** The switch's write: only `enabled`. */
    fun enabledRequest(on: Boolean): sh.liaison.core.contract.UpdateRoutineRequest = sh.liaison.core.contract.UpdateRoutineRequest(enabled = on)

    /** The row's "Last run {when}: {status}" parts, or null for "Has not run yet". */
    fun lastRun(row: ListRoutinesDataItem): AutomationLastRun? {
        val run = row.lastRun
        if (run != null) return AutomationLastRun(run.ranAt, run.status)
        val at = row.lastRunAt ?: return null
        return AutomationLastRun(at, row.lastRunStatus ?: "")
    }

    /** The draft with its human name edited (Swift has no `copy` with defaults). */
    fun withTitle(d: AutomationDraft, title: String): AutomationDraft = d.copy(title = title.take(TITLE_MAX))

    /** The draft with its description edited. */
    fun withDescription(d: AutomationDraft, description: String): AutomationDraft = d.copy(description = description)

    private val json = kotlinx.serialization.json.Json { ignoreUnknownKeys = true }

    /** A routine row in the server's JSON (the apps' stand-in servers and tests decode, never hand-build). */
    fun rowOfJson(text: String): ListRoutinesDataItem = json.decodeFromString(ListRoutinesDataItem.serializer(), text)

    /** A routine template in the server's JSON. */
    fun templateOfJson(text: String): ListRoutineTemplatesDataItem = json.decodeFromString(ListRoutineTemplatesDataItem.serializer(), text)

    /** The name a row shows: its title, else its identifier made readable (never the template key alone). */
    fun label(row: ListRoutinesDataItem): String = row.title?.takeIf { it.isNotBlank() } ?: row.name
}
