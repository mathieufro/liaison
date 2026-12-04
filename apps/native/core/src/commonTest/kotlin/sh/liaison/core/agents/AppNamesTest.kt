// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.agents

import kotlin.test.Test
import kotlin.test.assertEquals

/** An app or capability category reads as its catalog name, never its id (walk finding P8-F6). */
class AppNamesTest {
    private val catalog = mapOf(
        "kernel.capabilities.apps.kernel" to "Workspace",
        "kernel.capabilities.apps.mcp-manager" to "Connected services",
        "kernel.capabilities.apps.tickets" to "Tickets",
        "kernel.capabilities.everything" to "Everything this workspace allows",
    )
    private val text: (String) -> String? = { catalog[it] }

    @Test
    fun aCategoryReadsAsTheCatalogNameOfItsApp() {
        assertEquals("Workspace", AppNames.capability("kernel", text))
        assertEquals("Tickets", AppNames.capability("tickets", text))
    }

    @Test
    fun anUnderscoredScopePrefixReadsAsTheHyphenatedApp() {
        assertEquals("Connected services", AppNames.capability("mcp_manager", text))
        assertEquals("Connected services", AppNames.name("mcp-manager", text))
    }

    @Test
    fun theWildcardReadsAsTheCatalogPhrase() {
        assertEquals("Everything this workspace allows", AppNames.capability(AppNames.WILDCARD_CATEGORY, text))
        assertEquals("Everything this workspace allows", AppNames.capability("*", text))
        assertEquals(AppNames.WILDCARD_CATEGORY, AppNames.capability("*") { null })
    }

    @Test
    fun anUnknownAppReadsInWordsNeverAsItsId() {
        assertEquals("Stock watch pro", AppNames.capability("stock_watch-pro", text))
        assertEquals("API connector", AppNames.name("api-connector") { null })
        // A catalog that answers the key itself has no string for it.
        assertEquals("Clevel", AppNames.name("clevel") { it })
    }

    @Test
    fun anAddOnReadsTheCatalogNameInATranslatedLanguageAndItsOwnNameInEnglish() {
        val fr = mapOf("kernel.capabilities.apps.agreements" to "Contrats", "kernel.capabilities.apps.database" to "Base de données")
        assertEquals("Contrats", AppNames.addOn("agreements", "Agreements", english = false) { fr[it] })
        assertEquals("Agreements", AppNames.addOn("agreements", "Agreements", english = true) { fr[it] })
        // A manifest without a name: the catalog's in every language, else the id in words.
        assertEquals("Base de données", AppNames.addOn("database", "database", english = true) { fr[it] })
        assertEquals("Stock watch", AppNames.addOn("stock-watch", "stock-watch", english = false) { null })
        assertEquals("Stock Watch Pro", AppNames.addOn("stock-watch", "Stock Watch Pro", english = false) { null })
    }
}
