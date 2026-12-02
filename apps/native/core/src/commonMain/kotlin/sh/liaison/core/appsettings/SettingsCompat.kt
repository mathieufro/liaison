// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.appsettings

/**
 * What a settings page needs that this build may not know (S30): an app declaring a newer
 * settings format (`requires.settingsSchema`) than [SETTINGS_SCHEMA_VERSION], or a block or
 * field kind this build cannot draw and the app gave no fallback for. The page then draws
 * what it knows plus ONE calm "Update the app to see every setting" row: never a
 * compatibility mode, never a blank page.
 */
object SettingsCompat {
    /** The settings page format this build draws (app-sdk `SETTINGS_SCHEMA_VERSION`). */
    const val SETTINGS_SCHEMA_VERSION: Int = 1

    /** Whether [page] (of an app needing settings format [requiredSchema]) shows the update row. */
    fun needsUpdate(page: SettingsPage, requiredSchema: Int?): Boolean =
        (requiredSchema ?: 1) > SETTINGS_SCHEMA_VERSION || page.sections.any { s -> s.blocks.any(::unknownWithoutFallback) }

    /**
     * A block this build does not know at all and the app said nothing to show instead. A
     * known web-only block (a custom component of the web's own bundle, app secrets) is not
     * one: it opens on the web, and updating the app would not draw it.
     */
    fun unknownWithoutFallback(block: SettingsBlock): Boolean =
        block is SettingsBlock.Unsupported && block.fallback == null && !block.what.startsWith("custom:")

    /**
     * Every tool [page] names (fields' options and get/set tools, lists' and trees' ops and
     * row actions, connections' status): the only tools of an add-on the settings page may run
     * (`POST /api/app-settings/:app/ops/:tool` refuses any other, D28).
     */
    fun namedTools(page: SettingsPage): Set<String> = buildSet {
        fun field(f: SettingsField) {
            f.optionsTool?.let(::add)
            (f.source as? FieldSource.Tool)?.let { add(it.get); add(it.set) }
        }
        for (block in page.sections.flatMap { it.blocks }) {
            when (block) {
                is SettingsBlock.Field -> field(block.field)
                is SettingsBlock.ListBlock -> {
                    add(block.ops.list)
                    listOfNotNull(block.ops.create, block.ops.update, block.ops.archive).forEach(::add)
                    block.ops.rowActions.forEach { add(it.tool) }
                    block.createFields.forEach(::field)
                }
                is SettingsBlock.Tree -> with(block.ops) { addAll(listOf(list, create, update, reorder, archive)) }
                is SettingsBlock.Connections -> block.statusTool?.let(::add)
                is SettingsBlock.Custom, is SettingsBlock.Frame, is SettingsBlock.AppSecrets, is SettingsBlock.Unsupported -> Unit
            }
        }
    }
}
