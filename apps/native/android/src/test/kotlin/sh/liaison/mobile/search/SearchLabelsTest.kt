// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.search

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Test

/** Every record type the web's catalogue names has its chip and its name here: none reads as its raw type ("finding", P8-F7). */
class SearchLabelsTest {
    private val catalog = Json.parseToJsonElement(File("../../../packages/shared/src/i18n/locales/en/kernel.json").readText())
        .jsonObject.getValue("searchUi").jsonObject

    @Test
    fun everyCatalogTypeHasAChipLabel() {
        assertEquals(catalog.getValue("entityTypeChips").jsonObject.keys, TYPE_CHIPS.keys)
    }

    @Test
    fun everyCatalogTypeHasAName() {
        assertEquals(catalog.getValue("entityTypes").jsonObject.keys, TYPE_NAMES.keys)
    }
}
