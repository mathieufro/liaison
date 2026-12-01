// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlinx.serialization.json.Json

class SwiftProjectsTest {
    private fun j(s: String) = Json.parseToJsonElement(s)

    @Test
    fun fieldValuesReadAsText() {
        assertEquals("iOS", SwiftProjects.fieldText(j("\"iOS\"")))
        assertEquals("12.5", SwiftProjects.fieldText(j("12.5")))
        assertEquals("true", SwiftProjects.fieldText(j("true")))
        assertEquals("iOS, Android", SwiftProjects.fieldText(j("[\"iOS\",\"Android\"]")))
        assertEquals("Acme", SwiftProjects.fieldText(j("{\"id\":\"c1\",\"name\":\"Acme\"}")))
        assertNull(SwiftProjects.fieldText(j("null")))
        assertNull(SwiftProjects.fieldText(j("[]")))
    }

    @Test
    fun anEditClearsOnlyWhatItIsAskedTo() {
        val e = SwiftProjects.edit(null, null, null, "high", null, null, true, "2026-12-04", false, null, false)
        assertEquals("""{"priority":"high","assigneeId":null,"dueDate":"2026-12-04"}""", e.fingerprint)
        val none = SwiftProjects.edit(null, null, null, null, true, null, false, null, false, null, true)
        assertEquals("""{"blocked":true,"release":null}""", none.fingerprint)
    }
}
