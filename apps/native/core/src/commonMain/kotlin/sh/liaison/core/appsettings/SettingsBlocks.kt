// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.appsettings

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull

// The declarative app settings page (app-sdk app-settings.ts) as the native apps draw it:
// the sections `GET /api/app-settings/:app/sections` answers, parsed DEFENSIVELY. The
// server passes each block as its manifest declares it, so a block or field type this
// build does not know is never guessed at: it becomes [SettingsBlock.Unsupported], drawn
// as the block's fallback line (or the calm "Update Liaison" line), as the web does
// (supported.ts, UnsupportedSettingsPart.tsx). P6 reuses this for add-on apps (S30).

/** Whose settings a section holds: the person's own, or the workspace's. */
enum class SettingsScope(val wire: String) {
    USER("user"),
    ORG("org"),
    ;

    companion object {
        fun of(wire: String?): SettingsScope? = entries.firstOrNull { it.wire == wire }
    }
}

/** A field's control (app-sdk SETTINGS_FIELD_TYPES). */
enum class SettingsFieldType(val wire: String) {
    TEXT("text"),
    TEXTAREA("textarea"),
    NUMBER("number"),
    TOGGLE("toggle"),
    SELECT("select"),
    MULTISELECT("multiselect"),
    URL("url"),
    EMAIL("email"),
    DATE("date"),
    DATES("dates"),
    DURATION("duration"),
    SCHEDULE("schedule"),
    ;

    companion object {
        fun of(wire: String?): SettingsFieldType? = entries.firstOrNull { it.wire == wire }
    }
}

/** Text from the manifest: its English [text], and the catalog [key] that translates it. */
data class SettingsText(val text: String, val key: String?)

/** One choice of a select (or of a list column's `enum` / `status`). */
data class SettingsOption(val value: JsonPrimitive, val label: SettingsText) {
    /** The value as text (`"UTC"`, `"2"`), the form a picker compares. */
    val valueText: String get() = value.contentOrNull ?: value.toString()
}

data class SettingsValidation(
    val min: Double?,
    val max: Double?,
    val pattern: String?,
    val required: Boolean,
)

/** Where a field's value lives. */
sealed interface FieldSource {
    /** `organizations.settings.<app>` / `users.settings.<app>` (the default). */
    data object Settings : FieldSource

    /** The app's config key. */
    data object Config : FieldSource

    /** The app's own get / set tools (an admin's read, an approval-gated write). */
    data class Tool(val get: String, val set: String) : FieldSource
}

/** One declared field: a form row of a section, or of a list block's create form. */
data class SettingsField(
    val key: String,
    val type: SettingsFieldType,
    val label: SettingsText,
    val help: SettingsText?,
    val options: List<SettingsOption>,
    /** A tool of the app whose answer lists the choices (`optionsOf`). */
    val optionsTool: String?,
    val default: JsonElement?,
    val validation: SettingsValidation?,
    val source: FieldSource,
) {
    /** The field's value-or-default, never null for Kotlin callers ([JsonNull] when neither). */
    fun valueOrDefault(stored: JsonElement?): JsonElement =
        if (stored != null && stored !is JsonNull) stored else default ?: JsonNull
}

/** What a client that cannot draw a block shows: a line, and maybe a link on the server. */
data class SettingsFallback(val text: String, val href: String?)

data class ListColumn(
    val key: String,
    val label: SettingsText,
    val format: ListColumnFormat,
    val options: List<SettingsOption>,
    val errorKey: String?,
)

enum class ListColumnFormat(val wire: String) {
    TEXT("text"),
    DATETIME("datetime"),
    ENUM("enum"),
    STATUS("status"),
    BASIS_POINTS("basisPoints"),
    ;

    companion object {
        fun of(wire: String?): ListColumnFormat? = if (wire == null) TEXT else entries.firstOrNull { it.wire == wire }
    }
}

data class ListRowAction(val label: SettingsText, val tool: String)

data class ListOps(
    val list: String,
    val create: String?,
    val update: String?,
    val archive: String?,
    val rowActions: List<ListRowAction>,
)

data class TreeOps(val list: String, val create: String, val update: String, val reorder: String, val archive: String)

/** The custom blocks the native apps draw themselves (the web's bundled components). */
enum class NativeCustomBlock(val component: String) {
    /** Tickets: every inbox with its routing, reply identity, health and API ingest. */
    TICKETS_INBOX_ROUTING("TicketsInboxRouting"),

    /** Tickets: the field whose value prefixes ticket ids, and a code per value. */
    TICKETS_ID_SEGMENTS("TicketsIdSegments"),

    /** Calendar: which calendars of the connected accounts are imported, Retry for a failed import (the native Calendars screen). */
    CALENDAR_CHOICES("CalendarChoices"),

    /** Mail: the mailboxes with their sync state, Sync Now, Re-authorize, Disconnect and Connect (the native mail accounts page). */
    MAIL_ACCOUNTS("MailAccounts"),

    /** Mail: the workspace's Google client, read lines and Remove ([GoogleClientSectionClient]); setting it stays on the web. */
    GOOGLE_CLIENT("GoogleClientCard"),
    ;

    companion object {
        fun of(component: String): NativeCustomBlock? = entries.firstOrNull { it.component == component }
    }
}

/** One block of a section. */
sealed interface SettingsBlock {
    /** What to show instead when the platform cannot draw it after all. */
    val fallback: SettingsFallback?

    data class Field(val field: SettingsField, override val fallback: SettingsFallback?) : SettingsBlock

    /** Accounts of the app's manifest connections ([names] null: all of them). */
    data class Connections(
        val names: List<String>?,
        val statusTool: String?,
        val statusParams: JsonObject?,
        val disconnectBody: SettingsText?,
        override val fallback: SettingsFallback?,
    ) : SettingsBlock

    data class ListBlock(
        val title: SettingsText?,
        val ops: ListOps,
        val columns: List<ListColumn>,
        val createFields: List<SettingsField>,
        val archiveLabel: SettingsText?,
        /** A key of the create answer shown once (a generated secret), never kept. */
        val revealOnCreate: String?,
        override val fallback: SettingsFallback?,
    ) : SettingsBlock

    data class Tree(val ops: TreeOps, val maxDepth: Int, override val fallback: SettingsFallback?) : SettingsBlock

    /** A custom block the native apps draw ([NativeCustomBlock]). */
    data class Custom(val kind: NativeCustomBlock, override val fallback: SettingsFallback?) : SettingsBlock

    /**
     * An add-on's own custom block ([component], an export of its interface bundle): drawn
     * inline in the app's sandboxed frame, sized by the frame's `height` (S3, S30).
     */
    data class Frame(val component: String, override val fallback: SettingsFallback?) : SettingsBlock

    /** A connection's write-only secrets (`appSecrets`). */
    data class AppSecrets(val connection: String, override val fallback: SettingsFallback?) : SettingsBlock

    /**
     * A block this build cannot draw: a newer block, a field type it does not know, a
     * custom component of the web's own bundle, or a malformed declaration. [what] names
     * it for logs (`block:wizard`, `field:color`, `custom:MailAccounts`).
     */
    data class Unsupported(val what: String, override val fallback: SettingsFallback?) : SettingsBlock
}

data class SettingsSection(
    val id: String,
    val title: SettingsText,
    val description: SettingsText?,
    val scope: SettingsScope,
    /** The scope that administers an org section (null on a user section). */
    val adminScope: String?,
    val blocks: List<SettingsBlock>,
) {
    /**
     * The set tool the section saves as ONE unit through (web `unitSetTool`, M1): two or
     * more fields backed by the same setter are saved together (one write, one approval),
     * so their edits wait for a Save button instead of saving on change.
     */
    val unitSetTool: String?
        get() {
            val sets = blocks.filterIsInstance<SettingsBlock.Field>().map { (it.field.source as? FieldSource.Tool)?.set }
            val first = sets.firstOrNull() ?: return null
            return if (sets.size >= 2 && sets.all { it == first }) first else null
        }

    /** The section's own fields (a form's rows), in order. */
    val fields: List<SettingsField> get() = blocks.filterIsInstance<SettingsBlock.Field>().map { it.field }
}

/** An app's settings page: the sections the person sees, in the order to draw them. */
data class SettingsPage(val app: String, val sections: List<SettingsSection>) {
    fun section(id: String): SettingsSection? = sections.firstOrNull { it.id == id }

    companion object {
        /**
         * The page out of `GET /api/app-settings/:app/sections`'s `data`. [frames]: the app is
         * an add-on with an interface bundle, so a custom block of its own is drawn in its
         * frame ([SettingsBlock.Frame]) rather than as an unsupported one.
         */
        fun parse(app: String, data: JsonElement, frames: Boolean = false): SettingsPage {
            val list = ((data as? JsonObject)?.get("sections") as? JsonArray).orEmpty()
            return SettingsPage(app, list.mapNotNull { SettingsParser.section(it, frames) })
        }
    }
}

/** Reads the manifest JSON. Every reader returns null (or Unsupported) rather than throw. */
internal object SettingsParser {
    private val SECTION_ID = Regex("^[a-z][a-z0-9-]*$")
    private val TOOL_REF = Regex("^[a-zA-Z][a-zA-Z0-9_.-]*$")

    /** A bundle export's name (a JavaScript identifier). */
    private val EXPORT_NAME = Regex("^[A-Za-z_$][A-Za-z0-9_$]{0,127}$")
    private const val FALLBACK_TEXT_MAX = 280
    private const val DEFAULT_ADMIN_SCOPE = "kernel:apps:admin"

    fun section(e: JsonElement, frames: Boolean = false): SettingsSection? {
        val o = e as? JsonObject ?: return null
        val id = o.str("id")?.takeIf { SECTION_ID.matches(it) } ?: return null
        val scope = SettingsScope.of(o.str("scope")) ?: return null
        val title = o.text("title", "titleKey") ?: return null
        val blocks = (o["blocks"] as? JsonArray).orEmpty().map { block(it, frames) }
        if (blocks.isEmpty()) return null
        return SettingsSection(
            id = id,
            title = title,
            description = o.text("description", "descriptionKey"),
            scope = scope,
            adminScope = if (scope == SettingsScope.ORG) o.str("adminScope") ?: DEFAULT_ADMIN_SCOPE else null,
            blocks = blocks,
        )
    }

    fun block(e: JsonElement, frames: Boolean = false): SettingsBlock {
        val o = e as? JsonObject ?: return SettingsBlock.Unsupported("block:?", null)
        val fallback = fallback(o["fallback"])
        val kind = o.str("block") ?: return SettingsBlock.Unsupported("block:?", fallback)
        val unsupported = { what: String -> SettingsBlock.Unsupported(what, fallback) }
        return when (kind) {
            "field" -> field(o)?.let { SettingsBlock.Field(it, fallback) } ?: unsupported("field:${o.str("type")}")
            "connections" -> {
                val status = o["status"] as? JsonObject
                SettingsBlock.Connections(
                    names = (o["names"] as? JsonArray)?.mapNotNull { it.str() }?.takeIf { it.isNotEmpty() },
                    statusTool = status?.str("tool")?.takeIf(TOOL_REF::matches),
                    statusParams = status?.get("params") as? JsonObject,
                    disconnectBody = o.text("disconnectBody", "disconnectBodyKey"),
                    fallback = fallback,
                )
            }
            "list" -> list(o, fallback) ?: unsupported("block:list")
            "tree" -> {
                val ops = o["ops"] as? JsonObject
                val tools = listOf("list", "create", "update", "reorder", "archive").map { ops?.str(it)?.takeIf(TOOL_REF::matches) }
                val depth = (o["maxDepth"] as? JsonPrimitive)?.intOrNull
                if (tools.any { it == null } || depth == null || depth !in 1..5) {
                    unsupported("block:tree")
                } else {
                    SettingsBlock.Tree(TreeOps(tools[0]!!, tools[1]!!, tools[2]!!, tools[3]!!, tools[4]!!), depth, fallback)
                }
            }
            "custom" -> {
                val component = o.str("component").orEmpty()
                NativeCustomBlock.of(component)?.let { SettingsBlock.Custom(it, fallback) }
                    ?: if (frames && EXPORT_NAME.matches(component)) SettingsBlock.Frame(component, fallback) else unsupported("custom:$component")
            }
            "appSecrets" -> o.str("connection")?.let { SettingsBlock.AppSecrets(it, fallback) } ?: unsupported("block:appSecrets")
            else -> unsupported("block:$kind")
        }
    }

    fun field(o: JsonObject): SettingsField? {
        val key = o.str("key")?.takeIf { it.isNotEmpty() } ?: return null
        val type = SettingsFieldType.of(o.str("type")) ?: return null
        val label = o.text("label", "labelKey") ?: return null
        val source = when (val s = o["source"]) {
            null, JsonNull -> FieldSource.Settings
            is JsonPrimitive -> when (s.contentOrNull) {
                "settings" -> FieldSource.Settings
                "config" -> FieldSource.Config
                else -> return null
            }
            is JsonObject -> {
                val tool = s["tool"] as? JsonObject ?: return null
                val get = tool.str("get")?.takeIf(TOOL_REF::matches) ?: return null
                val set = tool.str("set")?.takeIf(TOOL_REF::matches) ?: return null
                FieldSource.Tool(get, set)
            }
            else -> return null
        }
        val v = o["validation"] as? JsonObject
        return SettingsField(
            key = key,
            type = type,
            label = label,
            help = o.text("help", "helpKey"),
            options = options(o["options"]),
            optionsTool = o.str("optionsTool")?.takeIf(TOOL_REF::matches),
            default = o["default"],
            validation = v?.let {
                SettingsValidation(
                    min = (it["min"] as? JsonPrimitive)?.doubleOrNull,
                    max = (it["max"] as? JsonPrimitive)?.doubleOrNull,
                    pattern = it.str("pattern"),
                    required = (it["required"] as? JsonPrimitive)?.booleanOrNull == true,
                )
            },
            source = source,
        )
    }

    private fun list(o: JsonObject, fallback: SettingsFallback?): SettingsBlock.ListBlock? {
        val ops = o["ops"] as? JsonObject ?: return null
        fun tool(k: String) = ops.str(k)?.takeIf(TOOL_REF::matches)
        val listTool = tool("list") ?: return null
        val columns = (o["columns"] as? JsonArray).orEmpty().map { c ->
            val co = c as? JsonObject ?: return null
            ListColumn(
                key = co.str("key") ?: return null,
                label = co.text("label", "labelKey") ?: return null,
                format = ListColumnFormat.of(co.str("format")) ?: return null,
                options = options(co["options"]),
                errorKey = co.str("errorKey"),
            )
        }
        if (columns.isEmpty()) return null
        val createFields = (o["createFields"] as? JsonArray).orEmpty().map { f -> field(f as? JsonObject ?: return null) ?: return null }
        return SettingsBlock.ListBlock(
            title = o.text("title", "titleKey"),
            ops = ListOps(
                list = listTool,
                create = tool("create"),
                update = tool("update"),
                archive = tool("archive"),
                rowActions = (ops["rowAction"] as? JsonArray).orEmpty().mapNotNull { a ->
                    val ao = a as? JsonObject ?: return@mapNotNull null
                    val t = ao.str("tool")?.takeIf(TOOL_REF::matches) ?: return@mapNotNull null
                    ListRowAction(ao.text("label", "labelKey") ?: return@mapNotNull null, t)
                },
            ),
            columns = columns,
            createFields = createFields,
            archiveLabel = o.text("archiveLabel", "archiveLabelKey"),
            revealOnCreate = o.str("revealOnCreate"),
            fallback = fallback,
        )
    }

    private fun options(e: JsonElement?): List<SettingsOption> =
        (e as? JsonArray).orEmpty().mapNotNull { opt ->
            val oo = opt as? JsonObject ?: return@mapNotNull null
            val value = oo["value"] as? JsonPrimitive ?: return@mapNotNull null
            if (value is JsonNull) return@mapNotNull null
            SettingsOption(value, oo.text("label", "labelKey") ?: SettingsText(value.contentOrNull ?: value.toString(), null))
        }

    /** A block's fallback (web `settingsBlockFallback`): 1-280 characters, a server path or an anchor. */
    fun fallback(e: JsonElement?): SettingsFallback? {
        val o = e as? JsonObject ?: return null
        val text = o.str("text")?.takeIf { it.isNotEmpty() && it.length <= FALLBACK_TEXT_MAX } ?: return null
        val href = o.str("href")?.takeIf { (it.startsWith("/") && !it.startsWith("//")) || it.startsWith("#") }
        return SettingsFallback(text, href)
    }

    private fun JsonObject.str(key: String): String? = this[key].str()

    private fun JsonElement?.str(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content

    private fun JsonObject.text(key: String, keyKey: String): SettingsText? =
        str(key)?.takeIf { it.isNotEmpty() }?.let { SettingsText(it, str(keyKey)) }
}
