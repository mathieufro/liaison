// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.knowledge

/**
 * What a read-only page shows under its title. A page imported or synced from a document whose
 * first line is a level-one heading equal to the page's title would show that title twice (the
 * page title, then the same words as a heading): the heading is left out of the reading view.
 * The stored body is never changed, and an editable page keeps it in its editor.
 */
object ReadingBody {
    fun of(title: String, body: String): String {
        val wanted = normalise(title)
        if (wanted.isEmpty()) return body
        val lines = body.lines()
        val first = lines.indexOfFirst { it.isNotBlank() }
        if (first < 0) return body
        val match = HEADING.matchEntire(lines[first].trim()) ?: return body
        if (normalise(match.groupValues[1]) != wanted) return body
        var rest = first + 1
        while (rest < lines.size && lines[rest].isBlank()) rest++
        return lines.drop(rest).joinToString("\n")
    }

    private val HEADING = Regex("^#\\s+(.+?)\\s*#*$")

    private fun normalise(text: String): String =
        text.trim().replace(Regex("\\s+"), " ").trimEnd('.', ':').lowercase()
}
