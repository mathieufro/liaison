// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.chat

/**
 * What a reaction chip shows. Reactions are stored as the emoji itself, but some arrive as a
 * shortcode (`thumbsup`, `:tada:`, `+1`, Slack's `thumbsup::skin-tone-2`): a chip drawing that
 * name with an emoji font shows an empty box. The common names map to their emoji; an unknown
 * name shows as `:name:` text, never a box. The table is a subset of the shared web table
 * (`packages/shared/src/emoji-shortcodes.ts`), the same pairs (a JVM test reads them back).
 */
object EmojiShortcodes {
    /** The common gemoji / Slack names, base forms only. */
    val COMMON: Map<String, String> = mapOf(
        "+1" to "👍",
        "-1" to "👎",
        "thumbsup" to "👍",
        "thumbsdown" to "👎",
        "100" to "💯",
        "tada" to "🎉",
        "heart" to "❤️",
        "joy" to "😂",
        "smile" to "😄",
        "smiley" to "😃",
        "grin" to "😁",
        "grinning" to "😀",
        "laughing" to "😆",
        "satisfied" to "😆",
        "slightly_smiling_face" to "🙂",
        "wink" to "😉",
        "blush" to "😊",
        "heart_eyes" to "😍",
        "thinking" to "🤔",
        "thinking_face" to "🤔",
        "eyes" to "👀",
        "fire" to "🔥",
        "rocket" to "🚀",
        "white_check_mark" to "✅",
        "heavy_check_mark" to "✔️",
        "x" to "❌",
        "warning" to "⚠️",
        "clap" to "👏",
        "raised_hands" to "🙌",
        "pray" to "🙏",
        "ok_hand" to "👌",
        "muscle" to "💪",
        "wave" to "👋",
        "sparkles" to "✨",
        "star" to "⭐",
        "zap" to "⚡",
        "cry" to "😢",
        "sob" to "😭",
        "sweat_smile" to "😅",
        "rofl" to "🤣",
        "sunglasses" to "😎",
        "partying_face" to "🥳",
        "star_struck" to "🤩",
        "exploding_head" to "🤯",
        "see_no_evil" to "🙈",
        "hugging_face" to "🤗",
        "upside_down_face" to "🙃",
        "scream" to "😱",
        "confused" to "😕",
        "bulb" to "💡",
        "memo" to "📝",
        "point_up" to "☝️",
        "point_right" to "👉",
        "handshake" to "🤝",
        "trophy" to "🏆",
        "checkered_flag" to "🏁",
        "coffee" to "☕",
        "ok" to "🆗",
        "heavy_plus_sign" to "➕",
        "question" to "❓",
        "exclamation" to "❗",
    )

    /** A name as a shortcode may spell it: letters, digits, `_`, `+`, `-`. */
    private val NAME = Regex("^[A-Za-z0-9_+-]+$")

    /** Slack's skin-tone suffix (`thumbsup::skin-tone-2`): the base emoji stands for it. */
    private val SKIN_TONE = Regex("::skin-tone-[1-6]$")

    /** The emoji for an exact shortcode name (no colons, any case), or null. */
    fun emojiFor(name: String): String? = COMMON[name.lowercase()]

    /**
     * What to draw for a stored reaction: an emoji as it is; a known shortcode (with or without
     * colons) as its emoji; an unknown one as `:name:`. Anything else (`:)`, a symbol) as it is.
     */
    fun display(reaction: String): String {
        val raw = reaction.trim()
        if (raw.isEmpty() || raw.any { it.code > 0x7F }) return reaction
        val name = raw.removeSurrounding(":").replace(SKIN_TONE, "")
        if (!NAME.matches(name)) return reaction
        return emojiFor(name) ?: ":$name:"
    }
}
