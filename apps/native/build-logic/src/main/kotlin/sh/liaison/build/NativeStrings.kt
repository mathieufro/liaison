// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.build

import groovy.json.JsonSlurper
import java.io.File

/**
 * The native string catalogs, generated at build time from the shared i18n dictionaries.
 *
 * The native apps read their copy from the same JSON the web reads
 * (packages/shared/src/i18n/locales/{en,fr}/<ns>.json), but only the keys the apps use:
 * `apps/native/strings/keys.json` lists them (`keys`, dotted `<ns>.<path>`), plus the iOS
 * Info.plist usage descriptions (`infoPlist`, plist key to dotted key). `androidOnly` names the
 * `keys` entries only the Android app shows: the iOS catalog leaves them out. An `androidOnly`
 * entry ending in `.` is a prefix; any other entry is one exact key.
 *
 * Outputs (never committed; the builds generate them):
 *   Localizable.xcstrings   every `keys` entry but `androidOnly` (iOS, compiled by an Xcode phase)
 *   InfoPlist.xcstrings     every `infoPlist` entry (iOS)
 *   values/strings.xml      `keys`, English (Android generated resources)
 *   values-fr/strings.xml   `keys`, French
 *
 * Naming: the xcstrings key is the dotted key itself; the Android resource name is the dotted
 * key with `.` and `-` turned into `_`.
 * Placeholders: `{{name}}` becomes `%1$@` (iOS) / `%1$s` (Android), numbered by first
 * appearance in the English value; French reuses the English numbers.
 * Plurals: a key listed without suffix whose JSON holds `<key>_one` and `<key>_other` becomes
 * an xcstrings plural variation and an Android `<plurals>`; its count (`{{n}}` or `{{count}}`)
 * is formatted as an integer (`%1$lld` / `%1$d`). JSON `_one` maps to the CLDR `one` category
 * (French: 0 and 1), `_other` to `other`.
 *
 * scripts/native-i18n.ts (`bun run native:i18n:check`) validates the same sources without
 * writing anything, so a bad key fails the static checks before any native build.
 */
/** Per language, per namespace, the parsed locale JSON. */
typealias Dicts = Map<String, Map<String, Any?>>

object NativeStrings {
    val LANGS = listOf("en", "fr")

    data class Manifest(
        val keys: List<String>,
        val infoPlist: Map<String, String>,
        val androidOnly: List<String> = emptyList(),
    )

    data class Outputs(
        val localizable: String,
        val infoPlist: String,
        val androidEn: String,
        val androidFr: String,
    ) {
        fun android(lang: String): String = if (lang == "en") androidEn else androidFr
    }

    private sealed interface Entry {
        val key: String

        data class Str(override val key: String, val values: Map<String, String>) : Entry

        data class Plural(override val key: String, val values: Map<String, Pair<String, String>>) : Entry
    }

    private val PLACEHOLDER = Regex("""\{\{\s*([A-Za-z0-9_]+)\s*\}\}""")
    private val COUNT_PARAMS = listOf("n", "count")

    /** Whether `key` is excluded from the iOS catalog by an `androidOnly` entry (exact or prefix). */
    fun isAndroidOnly(key: String, androidOnly: List<String>): Boolean =
        androidOnly.any { e -> if (e.endsWith(".")) key.startsWith(e) else key == e }

    /** The `{{param}}` names of a value, in order of first appearance. */
    fun placeholderOrder(value: String): List<String> {
        val out = mutableListOf<String>()
        for (m in PLACEHOLDER.findAll(value)) {
            val name = m.groupValues[1]
            if (name !in out) out += name
        }
        return out
    }

    /** `{{param}}` to positional platform specifiers; a literal `%` doubles when the string has args. */
    fun toPlatformFormat(value: String, order: List<String>, ios: Boolean, countParam: String? = null): String {
        val hasArgs = placeholderOrder(value).isNotEmpty()
        fun lit(s: String) = if (hasArgs) s.replace("%", "%%") else s
        val out = StringBuilder()
        var last = 0
        for (m in PLACEHOLDER.findAll(value)) {
            val name = m.groupValues[1]
            val idx = order.indexOf(name)
            require(idx >= 0) { "placeholder {{$name}} not in $order" }
            out.append(lit(value.substring(last, m.range.first)))
            val pos = idx + 1
            out.append(
                when {
                    name == countParam && ios -> "%$pos\$lld"
                    name == countParam -> "%$pos\$d"
                    ios -> "%$pos\$@"
                    else -> "%$pos\$s"
                },
            )
            last = m.range.last + 1
        }
        out.append(lit(value.substring(last)))
        return out.toString()
    }

    /** Escape a value for an Android string resource (aapt rules + XML). */
    fun escapeAndroid(value: String): String {
        var s = value
            .replace("\\", "\\\\")
            .replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
            .replace("'", "\\'")
            .replace("\"", "\\\"")
            .replace("\n", "\\n")
            .replace("\t", "\\t")
        if (s.startsWith("@") || s.startsWith("?")) s = "\\$s"
        return s
    }

    /** Dotted key to Android resource name. */
    fun androidName(key: String): String {
        val name = key.replace(Regex("[.-]"), "_")
        require(Regex("^[A-Za-z_][A-Za-z0-9_]*$").matches(name)) {
            "$key: not a valid Android resource name once mapped ($name)"
        }
        return name
    }

    private fun lookup(dicts: Dicts, lang: String, dotted: String): Any? {
        val parts = dotted.split(".")
        require(parts.size >= 2 && parts[0].isNotEmpty()) { "$dotted: key must be <namespace>.<path>" }
        var node: Any? = dicts.getValue(lang)[parts[0]]
        for (part in parts.drop(1)) {
            node = (node as? Map<*, *>)?.get(part) ?: return null
        }
        return node
    }

    private fun resolve(dicts: Dicts, key: String): Entry {
        fun read(lang: String, k: String) = lookup(dicts, lang, k) as? String
        if (read("en", key) != null) {
            return Entry.Str(key, LANGS.associateWith { read(it, key) ?: error("$key: missing in $it") })
        }
        if (read("en", "${key}_one") != null || read("en", "${key}_other") != null) {
            return Entry.Plural(
                key,
                LANGS.associateWith { lang ->
                    val one = read(lang, "${key}_one")
                    val other = read(lang, "${key}_other")
                    if (one == null || other == null) error("$key: plural needs ${key}_one and ${key}_other in $lang")
                    one to other
                },
            )
        }
        error("$key: not found in en (neither a string nor _one/_other)")
    }

    private fun texts(e: Entry, lang: String): List<String> = when (e) {
        is Entry.Str -> listOf(e.values.getValue(lang))
        is Entry.Plural -> e.values.getValue(lang).toList()
    }

    private fun orderFor(e: Entry): Pair<List<String>, String?> {
        val order = mutableListOf<String>()
        for (t in texts(e, "en")) for (p in placeholderOrder(t)) if (p !in order) order += p
        val enSet = order.sorted().joinToString(",")
        for (lang in LANGS) {
            val got = texts(e, lang).flatMap(::placeholderOrder).toSortedSet().joinToString(",")
            require(got == enSet) { "${e.key}: $lang placeholders {$got} differ from en {$enSet}" }
        }
        if (e is Entry.Plural) {
            val count = COUNT_PARAMS.firstOrNull { it in order }
                ?: error("${e.key}: a plural needs a {{n}} or {{count}} count")
            return order to count
        }
        return order to null
    }

    /** JSON.stringify of a string, byte for byte (Xcode's own escaping is the same). */
    private fun jsonString(s: String): String {
        val b = StringBuilder("\"")
        for (c in s) {
            when (c) {
                '"' -> b.append("\\\"")
                '\\' -> b.append("\\\\")
                '\n' -> b.append("\\n")
                '\r' -> b.append("\\r")
                '\t' -> b.append("\\t")
                '\b' -> b.append("\\b")
                '\u000C' -> b.append("\\f")
                else -> if (c < ' ') b.append(String.format("\\u%04x", c.code)) else b.append(c)
            }
        }
        return b.append('"').toString()
    }

    // Xcode writes String Catalogs as JSON with `" : "` separators, two-space indentation and
    // sorted keys; emitting the same keeps a save from Xcode a no-op.
    private fun xcodeJson(value: Any?, indent: String = ""): String {
        val next = "$indent  "
        return when (value) {
            is Map<*, *> -> {
                val keys = value.keys.map { it as String }.sorted()
                if (keys.isEmpty()) "{\n\n}"
                else keys.joinToString(",\n", "{\n", "\n$indent}") { k -> "$next${jsonString(k)} : ${xcodeJson(value[k], next)}" }
            }
            is String -> jsonString(value)
            else -> error("unexpected catalog value $value")
        }
    }

    private fun unit(value: String) = mapOf("stringUnit" to mapOf("state" to "translated", "value" to value))

    private fun xcstringsEntry(e: Entry): Map<String, Any> {
        val (order, count) = orderFor(e)
        val localizations = LANGS.associateWith { lang ->
            when (e) {
                is Entry.Str -> unit(toPlatformFormat(e.values.getValue(lang), order, ios = true))
                is Entry.Plural -> {
                    val (one, other) = e.values.getValue(lang)
                    mapOf(
                        "variations" to mapOf(
                            "plural" to mapOf(
                                "one" to unit(toPlatformFormat(one, order, ios = true, countParam = count)),
                                "other" to unit(toPlatformFormat(other, order, ios = true, countParam = count)),
                            ),
                        ),
                    )
                }
            }
        }
        return mapOf("extractionState" to "manual", "localizations" to localizations)
    }

    private fun xcstrings(strings: Map<String, Any>): String =
        xcodeJson(mapOf("sourceLanguage" to "en", "strings" to strings, "version" to "1.0")) + "\n"

    private fun androidXml(entries: List<Entry>, lang: String): String {
        val lines = mutableListOf(
            """<?xml version="1.0" encoding="utf-8"?>""",
            "<!-- GENERATED at build time from packages/shared/src/i18n/locales/$lang and apps/native/strings/keys.json (build-logic NativeStrings). Not committed: change the JSON. -->",
            "<resources>",
        )
        val seen = mutableMapOf<String, String>()
        for (e in entries) {
            val name = androidName(e.key)
            seen[name]?.let { error("${e.key} and $it map to the same Android name $name") }
            seen[name] = e.key
            val (order, count) = orderFor(e)
            when (e) {
                is Entry.Str -> {
                    val v = escapeAndroid(toPlatformFormat(e.values.getValue(lang), order, ios = false))
                    lines += """    <string name="$name">$v</string>"""
                }
                is Entry.Plural -> {
                    val (one, other) = e.values.getValue(lang)
                    lines += """    <plurals name="$name">"""
                    for ((q, text) in listOf("one" to one, "other" to other)) {
                        lines += """        <item quantity="$q">${escapeAndroid(toPlatformFormat(text, order, ios = false, countParam = count))}</item>"""
                    }
                    lines += "    </plurals>"
                }
            }
        }
        lines += listOf("</resources>", "")
        return lines.joinToString("\n")
    }

    /** Every catalog's content. Throws with the offending key on any source error. */
    fun build(manifest: Manifest, dicts: Dicts): Outputs {
        val dupes = manifest.keys.groupingBy { it }.eachCount().filterValues { it > 1 }.keys
        require(dupes.isEmpty()) { "keys.json lists twice: ${dupes.joinToString(", ")}" }
        val only = manifest.androidOnly
        val unlisted = only.filter { e -> manifest.keys.none { isAndroidOnly(it, listOf(e)) } }
        require(unlisted.isEmpty()) { "androidOnly names keys not in keys: ${unlisted.joinToString(", ")}" }
        val entries = manifest.keys.sorted().map { resolve(dicts, it) }
        val localizable = entries.filterNot { isAndroidOnly(it.key, only) }.associate { it.key to xcstringsEntry(it) }
        val info = manifest.infoPlist.entries.associate { (plistKey, key) ->
            val e = resolve(dicts, key)
            require(e is Entry.Str) { "$plistKey: a usage description cannot be a plural" }
            require(orderFor(e).first.isEmpty()) { "$plistKey: Info.plist text takes no args" }
            plistKey to xcstringsEntry(e)
        }
        return Outputs(
            localizable = xcstrings(localizable),
            infoPlist = xcstrings(info),
            androidEn = androidXml(entries, "en"),
            androidFr = androidXml(entries, "fr"),
        )
    }

    @Suppress("UNCHECKED_CAST")
    fun loadManifest(file: File): Manifest {
        val raw = JsonSlurper().parse(file) as? Map<String, Any?> ?: error("$file: not a JSON object")
        val keys = raw["keys"] as? List<*>
        require(keys != null && keys.all { it is String }) { "$file: \"keys\" must be an array of strings" }
        val only = raw["androidOnly"]
        require(only == null || (only is List<*> && only.all { it is String })) {
            "$file: \"androidOnly\" must be an array of strings"
        }
        return Manifest(
            keys = keys as List<String>,
            infoPlist = (raw["infoPlist"] as? Map<String, String>) ?: emptyMap(),
            androidOnly = (only as? List<String>) ?: emptyList(),
        )
    }

    /** The `<locales>/<lang>/<ns>.json` dictionaries of the namespaces the manifest names. */
    @Suppress("UNCHECKED_CAST")
    fun loadDicts(localesDir: File, manifest: Manifest): Dicts {
        val namespaces = (manifest.keys + manifest.infoPlist.values).map { it.substringBefore(".") }.toSortedSet()
        return LANGS.associateWith { lang ->
            namespaces.associateWith { ns ->
                val f = File(localesDir, "$lang/$ns.json")
                require(f.isFile) { "${f.path} does not exist" }
                JsonSlurper().parse(f, "UTF-8") as Map<String, Any?>
            }
        }
    }
}
