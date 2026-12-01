// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.appsettings

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import sh.liaison.core.contract.ContractJson

class ListRowFormTest {
    private val projects = SettingsPage.parse("projects", ContractJson.parseToJsonElement(SettingsFixtures.projects))
    private val daysOff = projects.section("time")!!.blocks.filterIsInstance<SettingsBlock.ListBlock>().single()
    private val tickets = SettingsPage.parse("tickets", ContractJson.parseToJsonElement(SettingsFixtures.tickets))
    private val apiKeys = tickets.section("api-keys")!!.blocks.filterIsInstance<SettingsBlock.ListBlock>().single()

    private fun field(key: String) = daysOff.createFields.single { it.key == key }

    @Test
    fun aYearlyDayOffIsCreatedWithTypedValues() {
        var form = ListRowForm.create(daysOff.createFields)
        assertEquals(setOf("from", "to"), form.problems.keys, "both dates are required")
        assertNull(form.params())
        form = form.with(field("from"), JsonPrimitive("2026-12-24"))
            .with(field("to"), JsonPrimitive("2026-12-26"))
            .with(field("yearly"), JsonPrimitive(true))
        val params = form.params()!!
        assertEquals(JsonPrimitive(true), params["yearly"], "a boolean, never the text \"true\" (the create tool refuses it)")
        assertEquals(JsonPrimitive("2026-12-24"), params["from"])
        assertEquals(setOf("from", "to", "yearly"), params.keys, "an empty optional label is left out")
    }

    @Test
    fun aValueOfTheWrongTypeIsRefusedBeforeItGoes() {
        val form = ListRowForm.create(daysOff.createFields)
            .with(field("from"), JsonPrimitive("24/12/2026"))
            .with(field("to"), JsonPrimitive("2026-12-26"))
            .with(field("yearly"), JsonPrimitive("true"))
        assertEquals(setOf("from", "yearly"), form.problems.keys)
        assertNull(form.params())
    }

    @Test
    fun anEditSendsItsIdAndNothingWhenBackAtTheRow() {
        val row = ContractJson.parseToJsonElement("""{"id":"k1","label":"Website","allowedOrigins":null}""") as JsonObject
        val label = apiKeys.createFields.single { it.key == "label" }
        val edit = ListRowForm.edit(apiKeys.createFields, row)
        assertTrue(edit.changesNothing)
        val renamed = edit.with(label, JsonPrimitive("Shop"))
        assertEquals(false, renamed.changesNothing)
        assertEquals(JsonObject(mapOf("label" to JsonPrimitive("Shop"), "id" to JsonPrimitive("k1"))), renamed.params())
    }

    @Test
    fun aCreatedKeyIsRevealedOnceOrSaidLostWhenTheAnswerHasNone() {
        assertEquals(ListReveal.Secret("lsk_1"), ListReveal.of(apiKeys, ContractJson.parseToJsonElement("""{"id":"k2","key":"lsk_1"}""")))
        // A create sent again after a lost answer is answered with its id only.
        assertIs<ListReveal.Lost>(ListReveal.of(apiKeys, ContractJson.parseToJsonElement("""{"id":"k2"}""")))
        assertIs<ListReveal.None>(ListReveal.of(daysOff, ContractJson.parseToJsonElement("""{"id":"d2"}""")))
    }
}
