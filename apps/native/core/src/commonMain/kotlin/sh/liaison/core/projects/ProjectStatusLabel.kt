// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

/**
 * A project status as a person reads it, the web's rule (`apps/web/src/modules/projects/
 * status-label.ts`): the five columns every new project is seeded with are stored as tokens
 * ("in_progress") and read as the product's word in the reader's language ("In progress"); a
 * column someone named is data and is only tidied ("needs_review" -> "Needs review").
 */
object ProjectStatusLabel {
    /** The seeded columns, stored as these tokens. */
    val SEEDED: List<String> = listOf("backlog", "todo", "in_progress", "done", "cancelled")

    /** The string-catalog key of a seeded column ("projects.statusDefault.in_progress"), else null. */
    fun catalogKey(label: String): String? = if (label in SEEDED) "projects.statusDefault.$label" else null

    /** A named column tidied: separators to spaces, first letter upper case. */
    fun tidy(label: String): String {
        val cleaned = label.replace(Regex("[_-]+"), " ")
        return cleaned.replaceFirstChar { it.uppercaseChar() }
    }
}
