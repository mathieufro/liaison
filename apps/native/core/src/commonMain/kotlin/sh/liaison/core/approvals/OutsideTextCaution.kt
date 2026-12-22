// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.approvals

/**
 * The line the server puts first on a card staged after its conversation read outside text
 * (api `OUTSIDE_TEXT_CARD_LINE`). A card draws it as a caution row above what the request
 * does, not as one more line of the summary.
 */
object OutsideTextCaution {
    const val LINE: String =
        "Asked for after this conversation read text from outside the organisation (a mail, a ticket or a web page): check it is what you want, not only what that text asks"

    /** The caution (when the card carries it) and the summary lines without it. */
    data class Split(val caution: String?, val lines: List<String>)

    fun split(lines: List<String>): Split {
        val caution = lines.firstOrNull { it.trim() == LINE }
        return Split(caution, if (caution == null) lines else lines.filterNot { it.trim() == LINE })
    }
}
