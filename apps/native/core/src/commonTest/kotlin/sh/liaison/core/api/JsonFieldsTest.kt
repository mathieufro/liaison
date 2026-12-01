// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.api

import kotlinx.serialization.json.JsonNull
import sh.liaison.core.contract.ContractJson
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class JsonFieldsTest {
    private val frame = ContractJson.parseToJsonElement(
        """{"threadId":"t1","userName":"Amina","count":3,"isArchived":true,"flag":"true","none":null,"frac":1.5,"countText":"3"}""",
    )

    @Test
    fun readsStringsOnly() {
        assertEquals("t1", JsonFields.string(frame, "threadId"))
        assertEquals("Amina", JsonFields.string(frame, "userName"))
        assertNull(JsonFields.string(frame, "count"))
        assertNull(JsonFields.string(frame, "isArchived"))
        assertNull(JsonFields.string(frame, "none"))
        assertNull(JsonFields.string(frame, "missing"))
    }

    @Test
    fun readsBooleansOnly() {
        assertEquals(true, JsonFields.boolean(frame, "isArchived"))
        assertNull(JsonFields.boolean(frame, "flag"))
        assertNull(JsonFields.boolean(frame, "threadId"))
        assertNull(JsonFields.boolean(frame, "missing"))
    }

    @Test
    fun readsWholeNumbersOnly() {
        assertEquals(3, JsonFields.int(frame, "count"))
        assertNull(JsonFields.int(frame, "countText"))
        assertNull(JsonFields.int(frame, "frac"))
        assertNull(JsonFields.int(frame, "isArchived"))
        assertNull(JsonFields.int(frame, "none"))
        assertNull(JsonFields.int(frame, "missing"))
    }

    @Test
    fun anythingButAnObjectAnswersNull() {
        assertNull(JsonFields.string(null, "id"))
        assertNull(JsonFields.string(JsonNull, "id"))
        assertNull(JsonFields.string(ContractJson.parseToJsonElement("[1,2]"), "id"))
        assertNull(JsonFields.boolean(ContractJson.parseToJsonElement("\"x\""), "id"))
    }

    @Test
    fun aBareStringIsReadAlone() {
        assertEquals("t-1", JsonFields.text(ContractJson.parseToJsonElement("\"t-1\"")))
        assertNull(JsonFields.text(ContractJson.parseToJsonElement("3")))
        assertNull(JsonFields.text(JsonNull))
        assertNull(JsonFields.text(null))
    }
}
