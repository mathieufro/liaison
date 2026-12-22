// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.chat

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals

/** Every name the phone maps is the shared web table's name with the same emoji. */
class EmojiShortcodesWebParityTest {
    private val web: Map<String, String> = run {
        val source = File("../../../packages/shared/src/emoji-shortcodes.ts").readText()
        Regex("^\\s*(?:\"([^\"]+)\"|([A-Za-z0-9_]+)):\\s*\"([^\"]+)\",", RegexOption.MULTILINE)
            .findAll(source)
            .associate { m -> m.groupValues[1].ifEmpty { m.groupValues[2] } to m.groupValues[3] }
    }

    @Test
    fun theCommonTableIsASubsetOfTheWebTable() {
        assertEquals(true, web.size > 500, "read the web table")
        for ((name, emoji) in EmojiShortcodes.COMMON) {
            assertEquals(web[name], emoji, name)
        }
    }
}
