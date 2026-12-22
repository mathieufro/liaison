// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.chat

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class EmojiShortcodesTest {
    @Test
    fun anEmojiShowsAsItIs() {
        assertEquals("👍", EmojiShortcodes.display("👍"))
        assertEquals("❤️", EmojiShortcodes.display("❤️"))
        assertEquals("👍🏽", EmojiShortcodes.display("👍🏽"))
    }

    @Test
    fun aKnownShortcodeShowsItsEmojiWithOrWithoutColons() {
        assertEquals("👍", EmojiShortcodes.display("thumbsup"))
        assertEquals("👍", EmojiShortcodes.display("+1"))
        assertEquals("👎", EmojiShortcodes.display("-1"))
        assertEquals("🎉", EmojiShortcodes.display(":tada:"))
        assertEquals("🎉", EmojiShortcodes.display(" :TADA: "))
        assertEquals("💯", EmojiShortcodes.display("100"))
        assertEquals("✅", EmojiShortcodes.display("white_check_mark"))
    }

    @Test
    fun slacksSkinToneSuffixFallsBackToTheBaseEmoji() {
        assertEquals("👍", EmojiShortcodes.display("thumbsup::skin-tone-2"))
        assertEquals("👍", EmojiShortcodes.display(":+1::skin-tone-6:"))
    }

    @Test
    fun anUnknownShortcodeShowsItsNameNeverABox() {
        assertEquals(":party_parrot:", EmojiShortcodes.display("party_parrot"))
        assertEquals(":shipit:", EmojiShortcodes.display(":shipit:"))
    }

    @Test
    fun otherTextIsLeftAlone() {
        assertEquals(":)", EmojiShortcodes.display(":)"))
        assertEquals("", EmojiShortcodes.display(""))
    }

    @Test
    fun theCommonTableCoversTheUsualReactions() {
        for (name in listOf("+1", "thumbsup", "tada", "heart", "joy", "eyes", "fire", "rocket", "pray", "clap", "white_check_mark", "100")) {
            assertTrue(EmojiShortcodes.emojiFor(name) != null, name)
        }
        assertTrue(EmojiShortcodes.COMMON.size >= 30)
        assertTrue(EmojiShortcodes.COMMON.values.all { v -> v.any { it.code > 0x7F } }, "every value is an emoji")
    }
}
