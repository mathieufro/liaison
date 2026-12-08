// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.admin

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.contract.ListDocumentRecordTypesDataItem
import sh.liaison.core.contract.ListDocumentTemplateRulesDataItem
import sh.liaison.core.contract.ListDocumentTemplatesDataItem

/**
 * A template rule's form (web documents RulesTab): a record matches when it meets every
 * filled condition (SKUs, countries, carriers). Values are typed as one text each, split on
 * spaces, commas and semicolons; countries upper-cased (web `whenFrom`).
 */
data class RuleDraft(val name: String = "", val sku: String = "", val countryIso2: String = "", val carrier: String = "", val note: String = "") {
    /** The catalog key of what stops a save, or null. */
    fun problem(): String? = if (name.isBlank()) "kernel.documentsUi.ruleName" else null

    /** The `when` the server stores: only the conditions that hold a value. */
    fun whenJson(): Map<String, JsonElement> = buildMap {
        split(sku).takeIf { it.isNotEmpty() }?.let { put("sku", array(it)) }
        split(countryIso2).map { it.uppercase() }.takeIf { it.isNotEmpty() }?.let { put("countryIso2", array(it)) }
        split(carrier).takeIf { it.isNotEmpty() }?.let { put("carrier", array(it)) }
    }

    val trimmedNote: String? get() = note.trim().ifEmpty { null }

    companion object {
        fun of(rule: ListDocumentTemplateRulesDataItem): RuleDraft = RuleDraft(
            name = rule.name,
            sku = values(rule.`when`, "sku").joinToString(", "),
            countryIso2 = values(rule.`when`, "countryIso2").joinToString(", "),
            carrier = values(rule.`when`, "carrier").joinToString(", "),
            note = rule.note.orEmpty(),
        )

        /** One condition's values of a stored `when`. */
        fun values(whenJson: Map<String, JsonElement>, key: String): List<String> =
            (whenJson[key] as? JsonArray)?.mapNotNull { it.jsonPrimitive.contentOrNull }.orEmpty()

        private fun split(text: String): List<String> = text.split(Regex("[\\s,;]+")).map { it.trim() }.filter { it.isNotEmpty() }

        private fun array(values: List<String>) = JsonArray(values.map(::JsonPrimitive))
    }
}

/** A rule's conditions in words: each filled one as (catalog key, values joined), web order. */
object RuleWords {
    fun parts(rule: ListDocumentTemplateRulesDataItem): List<Pair<String, String>> = listOfNotNull(
        RuleDraft.values(rule.`when`, "sku").takeIf { it.isNotEmpty() }?.let { "kernel.documentsUi.ruleWhenSku" to it.joinToString(", ") },
        RuleDraft.values(rule.`when`, "countryIso2").takeIf { it.isNotEmpty() }?.let { "kernel.documentsUi.ruleWhenCountry" to it.joinToString(", ") },
        RuleDraft.values(rule.`when`, "carrier").takeIf { it.isNotEmpty() }?.let { "kernel.documentsUi.ruleWhenCarrier" to it.joinToString(", ") },
    )
}

/** The templates list: in use first, then by name; archived templates are not listed. */
object TemplateList {
    fun rows(all: List<ListDocumentTemplatesDataItem>): List<ListDocumentTemplatesDataItem> =
        all.filter { it.archivedAt == null }.sortedWith(compareBy<ListDocumentTemplatesDataItem> { !it.enabled }.thenBy { it.name.lowercase() })

    /**
     * A record type in words: its label from the record types the server lists (web documents
     * settings); a type the server does not list (one that does not print, an agreement) reads
     * as the entity of its `app:entity` key in words ("agreements:agreement" -> "Agreement"),
     * never the raw key (web `recordTypeWords`).
     */
    fun recordTypeLabel(recordType: String?, types: List<ListDocumentRecordTypesDataItem>): String? =
        recordType?.let { key -> types.firstOrNull { it.recordType == key }?.label?.takeIf { it.isNotBlank() } ?: entityWords(key) }

    private fun entityWords(key: String): String {
        val entity = key.substringAfterLast(':').replace(Regex("[_-]+"), " ").trim()
        return if (entity.isEmpty()) key else entity.replaceFirstChar { it.uppercaseChar() }
    }

    /** The rules that ask for [template] (its record type, naming it). */
    fun rulesOf(template: ListDocumentTemplatesDataItem, rules: List<ListDocumentTemplateRulesDataItem>): List<ListDocumentTemplateRulesDataItem> =
        rules.filter { it.recordType == template.recordType && template.id in it.templateIds }
}
