// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.appsettings

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull

/**
 * The create (or edit) form of a list block's row (web ListBlock's create form and `openEdit`):
 * one TYPED value per declared create field, as the field's own control gives it: a toggle's
 * boolean, a date's `yyyy-MM-dd`, a number, a select's declared value. Never the text of a
 * text box for a field of another type: the app's create tool checks its params' types and
 * refuses `"true"` for a boolean.
 *
 * The form starts from the fields' defaults (a create) or the row's values (an edit); each
 * control sets its field with [with]; [params] are what the create or update tool takes, or
 * null while a field would be refused ([problems]).
 */
data class ListRowForm(
    val fields: List<SettingsField>,
    val values: Map<String, JsonElement>,
    /** The row being edited (its `id` goes with the update), null for a create. */
    val row: JsonObject?,
) {
    /** The value [field]'s control shows ([JsonNull] when none). */
    fun value(field: SettingsField): JsonElement = values[field.key] ?: JsonNull

    /** The form with [field] set to [value] (the control's typed value). */
    fun with(field: SettingsField, value: JsonElement): ListRowForm = copy(values = values + (field.key to value))

    /** What [field]'s value would be refused for, or null ([SettingsValues.problem], plus a date's form). */
    fun problem(field: SettingsField): FieldProblem? {
        val v = value(field)
        SettingsValues.problem(field, v)?.let { return it }
        // A toggle's value is a boolean, never its text.
        if (field.type == SettingsFieldType.TOGGLE && v !is JsonNull) {
            val p = v as? JsonPrimitive
            if (p == null || p.isString || p.booleanOrNull == null) return FieldProblem.PATTERN
        }
        if (field.type == SettingsFieldType.DATE) {
            val text = (v as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            if (text != null && text.isNotEmpty() && !isIsoDate(text)) return FieldProblem.PATTERN
        }
        return null
    }

    /** The fields whose value would be refused, by key. */
    val problems: Map<String, FieldProblem>
        get() = fields.mapNotNull { f -> problem(f)?.let { f.key to it } }.toMap()

    /** An edit whose values are back at the row's: nothing to send (web `stageEdit`). */
    val changesNothing: Boolean
        get() = row != null && fields.all { f -> SettingsValues.same(value(f), row[f.key]) }

    /**
     * The tool's params: every field with a value (an empty optional field of a create is left
     * out), plus the row's `id` for an edit. Null while a field would be refused.
     */
    fun params(): JsonObject? {
        if (problems.isNotEmpty()) return null
        val out = LinkedHashMap<String, JsonElement>()
        for (f in fields) {
            val v = value(f)
            if (v is JsonNull) continue
            if (row == null && (v as? JsonPrimitive)?.isString == true && v.content.isBlank()) continue
            out[f.key] = v
        }
        if (row != null) SettingsValues.rowId(row)?.let { out["id"] = JsonPrimitive(it) }
        return JsonObject(out)
    }

    companion object {
        private val ISO_DATE = Regex("^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$")

        /** Whether [text] is a `yyyy-MM-dd` date (the value a date control saves). */
        fun isIsoDate(text: String): Boolean = ISO_DATE.matches(text)

        /** A create form: each field at its declared default. */
        fun create(fields: List<SettingsField>): ListRowForm =
            ListRowForm(fields, fields.mapNotNull { f -> f.default?.takeIf { it !is JsonNull }?.let { f.key to it } }.toMap(), null)

        /** An edit form of [row]: each field at the row's value. */
        fun edit(fields: List<SettingsField>, row: JsonObject): ListRowForm =
            ListRowForm(fields, fields.mapNotNull { f -> row[f.key]?.takeIf { it !is JsonNull }?.let { f.key to it } }.toMap(), row)
    }
}

/** What a create's answer says about a [SettingsBlock.ListBlock.revealOnCreate] secret. */
sealed interface ListReveal {
    /** Nothing to reveal: the block declares no secret. */
    data object None : ListReveal

    /** The secret, shown once and never kept. */
    data class Secret(val text: String) : ListReveal

    /**
     * Created, but the answer carries no secret (a request sent again after a lost answer is
     * answered with the created id only, never the secret): the person is told the key can't
     * be shown again and to revoke it and create a new one.
     */
    data object Lost : ListReveal

    companion object {
        /** The reveal of [block]'s create answer [data]. */
        fun of(block: SettingsBlock.ListBlock, data: JsonElement?): ListReveal {
            val key = block.revealOnCreate ?: return None
            val secret = ((data as? JsonObject)?.get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content
            return if (secret.isNullOrEmpty()) Lost else Secret(secret)
        }
    }
}
