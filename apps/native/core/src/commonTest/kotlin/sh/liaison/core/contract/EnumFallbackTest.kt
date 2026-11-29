// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.contract

import kotlinx.serialization.Serializable
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlin.test.Test
import kotlin.test.assertEquals

@Serializable(with = ColourSerializer::class)
enum class Colour(val wire: String) { RED("red"), UNKNOWN("") }

object ColourSerializer : EnumFallbackSerializer<Colour>("test.Colour", Colour.entries.toTypedArray(), { it.wire }, Colour.UNKNOWN)

@Serializable
data class Paint(val colour: Colour, val note: String? = null)

class EnumFallbackTest {
    @Test
    fun unknownValueDecodesAsUnknownAndExtraKeysAreIgnored() {
        assertEquals(Colour.UNKNOWN, ContractJson.decodeFromString<Paint>("""{"colour":"teal","extra":1}""").colour)
        assertEquals(Colour.RED, ContractJson.decodeFromString<Paint>("""{"colour":"red"}""").colour)
        assertEquals("""{"colour":"red"}""", ContractJson.encodeToString(Paint(Colour.RED)))
    }
}
