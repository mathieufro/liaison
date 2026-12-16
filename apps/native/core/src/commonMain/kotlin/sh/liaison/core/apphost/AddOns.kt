// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.ListAddonManifestsResponse
import sh.liaison.core.contract.ListAddonManifestsResponseDataItem
import sh.liaison.core.contract.ListSlotPanelsDataPanelsItem

// The add-ons the signed-in person sees (`GET /api/app-catalog/manifests`, D27) as the native
// apps open them: which add-on view a link names (its tab types' `urlPattern`s, web
// app-registry.ts `matchUrlPattern`), an add-on's detail view (`/detail/<app>/<entity>/<id>`),
// a slot contribution's card, and the Apps index (S32). Only an add-on whose interface bundle
// is served here opens; everything else stays where it was (the web, the browser).

/** The host API this build's container answers, and how an app's range compares (S30). */
object HostCompat {
    /** The host API version the native dispatch table answers (host-sdk `HOST_API_VERSION`). */
    const val HOST_API_VERSION: String = "1.6.0"

    /** An app with no `host` range needs this one (host-sdk `DEFAULT_HOST_API_RANGE`). */
    const val DEFAULT_HOST_RANGE: String = "^1"

    /**
     * Whether [version] satisfies the semver [range] (`^1`, `~1.4`, `>=1.2.0 <2`, `1.x`, `*`,
     * `a || b`). A range this build cannot read counts as not satisfied: the frame still loads
     * and the chrome shows the update row, never a guess that it fits.
     */
    fun satisfies(range: String, version: String = HOST_API_VERSION): Boolean {
        val v = parse(version) ?: return false
        return range.split("||").any { alt ->
            val parts = alt.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
            parts.isNotEmpty() && parts.all { comparator(it, v) ?: return@any false }
        }
    }

    private fun comparator(token: String, v: Triple<Int, Int, Int>): Boolean? {
        if (token == "*" || token == "x" || token == "X") return true
        val op = listOf(">=", "<=", ">", "<", "=", "^", "~").firstOrNull { token.startsWith(it) }
        val body = token.removePrefix(op.orEmpty())
        val parts = body.split('.')
        if (parts.isEmpty() || parts.size > 3) return null
        val nums = parts.map { p -> if (p == "x" || p == "X" || p == "*") null else p.toIntOrNull()?.takeIf { it >= 0 } ?: return null }
        val given = nums.takeWhile { it != null }.map { it!! }
        if (given.size < nums.count { it != null }) return null
        val lo = Triple(given.getOrElse(0) { 0 }, given.getOrElse(1) { 0 }, given.getOrElse(2) { 0 })
        return when (op) {
            ">=" -> cmp(v, lo) >= 0
            ">" -> cmp(v, lo) > 0
            "<=" -> cmp(v, lo) <= 0
            "<" -> cmp(v, lo) < 0
            "^" -> cmp(v, lo) >= 0 && cmp(v, caretUpper(lo, given.size)) < 0
            "~" -> cmp(v, lo) >= 0 && cmp(v, tildeUpper(lo, given.size)) < 0
            else -> when (given.size) {
                0 -> true
                1 -> v.first == lo.first
                2 -> v.first == lo.first && v.second == lo.second
                else -> cmp(v, lo) == 0
            }
        }
    }

    private fun caretUpper(lo: Triple<Int, Int, Int>, given: Int): Triple<Int, Int, Int> = when {
        lo.first > 0 || given <= 1 -> Triple(lo.first + 1, 0, 0)
        lo.second > 0 || given == 2 -> Triple(0, lo.second + 1, 0)
        else -> Triple(0, 0, lo.third + 1)
    }

    private fun tildeUpper(lo: Triple<Int, Int, Int>, given: Int): Triple<Int, Int, Int> =
        if (given <= 1) Triple(lo.first + 1, 0, 0) else Triple(lo.first, lo.second + 1, 0)

    private fun cmp(a: Triple<Int, Int, Int>, b: Triple<Int, Int, Int>): Int =
        compareValuesBy(a, b, { it.first }, { it.second }, { it.third })

    private fun parse(version: String): Triple<Int, Int, Int>? {
        val p = version.substringBefore('-').split('.').map { it.toIntOrNull() ?: return null }
        if (p.size != 3) return null
        return Triple(p[0], p[1], p[2])
    }
}

/** One tab type of an add-on (manifest `views.tabTypes.<type>`). */
data class AddOnTab(
    val type: String,
    val label: String,
    /** The bundle export that draws it. */
    val component: String,
    /** Where it lives on the web (`/invoicing/run/:runId`); null: only a frame's `openTab` opens it. */
    val urlPattern: String?,
) {
    /** A pattern with no `:param`: the view opens with nothing more (an Apps index row). */
    val isStatic: Boolean get() = urlPattern != null && ':' !in urlPattern
}

/** An add-on the person sees, with what its manifest says the container needs. */
data class AddOn(
    val name: String,
    val displayName: String,
    val description: String?,
    /** A name from Liaison's icon set, or null. */
    val iconName: String?,
    /** Checked SVG data, shown only as an image (never as markup). */
    val iconSvg: String?,
    /** Shipped by Liaison (first-party or signed by its publisher key). */
    val byLiaison: Boolean,
    /** The manifest's author, when not Liaison's. */
    val author: String?,
    val version: String,
    val tabs: List<AddOnTab>,
    /** The tab type the app's rail entry opens (manifest `activityBar.tabAction`), and its entity id. */
    val homeTab: Pair<String, String>?,
    /** Entity name to the export of its detail view (manifest `views.detail`). */
    val details: Map<String, String>,
    /** The app's record types (manifest `entities`). */
    val entities: List<String>,
    /** The interface bundle URL (with its `?t=` token), or null: nothing to draw here. */
    val bundleUrl: String?,
    val bundleSha256: String?,
    val externalHosts: List<String>,
    /** The host API range the interface needs. */
    val hostRange: String,
    /** The settings format the app needs (`requires.settingsSchema`), or null. */
    val settingsSchema: Int?,
    /** The app has a declarative settings page. */
    val hasSettings: Boolean,
    /**
     * What this app contributes to other apps' slots (manifest `slots.<host>.<slot>.tabs[]` and
     * `slots.<host>.<slot>.panels[]`): `<host>.<slot>` to the contributions' ids.
     */
    val slotContributions: Map<String, List<String>> = emptyMap(),
) {
    /** The interface is served to this person here. */
    val drawable: Boolean get() = bundleUrl != null

    /** The app needs a newer host API than this build answers: its newer calls answer `unsupported`. */
    val needsNewerHost: Boolean get() = !HostCompat.satisfies(hostRange)
}

/** One view to open in the container: which app, which export, with which props. */
data class AddOnView(
    val app: AddOn,
    /** The bundle export the frame draws. */
    val exportName: String,
    val props: Map<String, JsonElement>,
    /** The web path the frame is told (and the link the view shares). */
    val path: String,
    /** The native title (the tab label, the panel label, the app's name). */
    val title: String,
    /**
     * The contributions to this app's own slots the frame may ask the page to draw (host API 1.6
     * `init.slots`: `<host>.<slot>` to `[{app, id}]`), as the web page lists them.
     */
    val slots: JsonObject = JsonObject(emptyMap()),
    /**
     * A slot panel: the web draws it inside the host card's padding, so the native screen gives
     * its frame the same side margins (a full app view lays out its own).
     */
    val panel: Boolean = false,
)

/**
 * A catalog text as the web shows a registry label (`registryLabel`): the reader's-language string
 * behind [key] when the app's catalog holds it (keys.json), else the manifest's [label]. Never the
 * bare key: a lookup that answers the key itself, or nothing, keeps the label.
 */
fun catalogLabel(label: String, key: String?, lookup: (String) -> String?): String {
    if (key.isNullOrBlank()) return label
    val found = lookup(key)
    return if (found.isNullOrBlank() || found == key) label else found
}

/** A slot contribution the person may open from a kernel screen (D30: a pushed screen). */
data class AddOnSlotCard(
    val app: AddOn,
    val id: String,
    /** The label in the reader's language ([catalogLabel] of the panel's `labelKey`). */
    val label: String,
    val labelKey: String?,
    val component: String,
)

/** A row of the Apps index (S32): an add-on and the views it opens with nothing more. */
data class AddOnIndexEntry(val app: AddOn, val views: List<AddOnView>)

/** The add-ons one person sees on one server, and how links and slots resolve against them. */
class AddOnDirectory(
    val addOns: List<AddOn>,
    /** Apps Off, removed or restricted away from the person (their views read as unavailable). */
    val unavailable: Set<String> = emptySet(),
) {
    private val byName = addOns.associateBy { it.name }

    fun addOn(name: String): AddOn? = byName[name]?.takeIf { it.name !in unavailable }

    private val drawable get() = addOns.filter { it.drawable && it.name !in unavailable }

    /**
     * The add-on view a web path names, as the web resolves it (`urlToTabInfo`): patterns with
     * a `:param` first, then static ones longest first (a static pattern also takes the paths
     * under it). Null: no add-on here draws it.
     */
    fun resolve(path: String): AddOnView? {
        if (!path.startsWith("/") || '#' in path) return null
        // `?query`: an app's own filter in the page URL (`/shipping/shipments?status=in-transit`, set by the
        // app through the host's navigate). The view is matched on the path; the frame reads the query.
        val pathname = path.substringBefore('?')
        if (pathname.length != path.length && !PAGE_QUERY.matches(path.substring(pathname.length + 1))) return null
        val tabs = drawable.flatMap { app -> app.tabs.filter { it.urlPattern != null }.map { app to it } }
        val dynamic = tabs.filter { ':' in it.second.urlPattern!! }
        val static = tabs.filter { ':' !in it.second.urlPattern!! }.sortedByDescending { it.second.urlPattern!!.length }
        for ((app, tab) in dynamic + static) {
            val entityId = match(tab.urlPattern!!, pathname) ?: continue
            return tabView(app, tab, entityId, path)
        }
        return null
    }

    /** An add-on's detail view (web `/detail/<app>/<entity>/<id>`, DetailTab props `{id, orderId}`). */
    fun detail(app: String, entity: String, id: String, orderId: String? = null): AddOnView? {
        val addOn = addOn(app)?.takeIf { it.drawable } ?: return null
        val export = addOn.details[entity] ?: return null
        val props = buildMap<String, JsonElement> {
            put("id", JsonPrimitive(id))
            if (orderId != null) put("orderId", JsonPrimitive(orderId))
        }
        val idSegment = orderId?.let { encode(it) + ":" + encode(id) } ?: encode(id)
        return AddOnView(addOn, export, props, "/detail/$app/$entity/$idSegment", addOn.displayName, frameSlots(addOn.name))
    }

    /** A frame's `openTab(type, entityId, label)`: one of [app]'s tab types, or null. */
    fun tab(app: String, type: String, entityId: String, label: String? = null): AddOnView? {
        val addOn = addOn(app)?.takeIf { it.drawable } ?: return null
        val tab = addOn.tabs.firstOrNull { it.type == type } ?: return null
        val path = tab.urlPattern?.let { patternToPath(it, entityId) } ?: "/${addOn.name}"
        return tabView(addOn, tab, entityId, path).let { v -> if (label.isNullOrBlank()) v else v.copy(title = label) }
    }

    /**
     * A frame's `openTab(type, entityId, label)`: the web names an app's tab type by its registry
     * key `<app>:<type>` (isolated-app `getTabType`); only [app]'s own, else null.
     */
    fun frameTab(app: String, type: String, entityId: String, label: String? = null): AddOnView? {
        val prefix = "$app:"
        if (!type.startsWith(prefix)) return null
        return tab(app, type.substring(prefix.length), entityId, label)
    }

    /** Whether [path] (outside `/<app>`) opens one of [app]'s own tab types (a frame's `navigate`). */
    fun ownsTabPath(app: String, path: String): Boolean = resolve(path)?.app?.name == app

    /**
     * The cards of a slot's panels: those whose app draws here, in the server's order, each
     * labelled in the reader's language through [text] (the platform's catalog: a key it holds,
     * or null), as the web's slot panels are (SlotPanels.tsx).
     */
    fun slotCards(panels: List<ListSlotPanelsDataPanelsItem>, text: (String) -> String? = { null }): List<AddOnSlotCard> =
        panels.mapNotNull { p ->
            val app = addOn(p.app)?.takeIf { it.drawable } ?: return@mapNotNull null
            if (!EXPORT_NAME.matches(p.component)) return@mapNotNull null
            AddOnSlotCard(app, p.id, catalogLabel(p.label, p.labelKey, text), p.labelKey, p.component)
        }

    /**
     * The view of a slot card for the record [entityId] of the host screen; [hostProps] are the
     * props an older host contract also passes (a ticket panel's `ticketId`), as on the web.
     */
    fun slotView(card: AddOnSlotCard, entityId: String, hostProps: Map<String, String> = emptyMap()): AddOnView =
        slotView(card, entityId, hostProps, null)

    /**
     * The same, with [panelProps]: a JSON object of the props the host screen gives this slot's
     * panels beside the record id, as the web does (an approval card's panels get the request:
     * `approvalId`, `status`, `payload`, `payloadHash`, `canDecide`, `viewerScopes`...,
     * ApprovalDetailPanels.tsx). Anything but an object is ignored; `entityId` stays the record's.
     */
    fun slotView(card: AddOnSlotCard, entityId: String, hostProps: Map<String, String>, panelProps: String?): AddOnView {
        val extra = panelProps?.let { runCatching { ContractJson.parseToJsonElement(it) as? JsonObject }.getOrNull() }
        val props = buildMap<String, JsonElement> {
            extra?.forEach { (k, v) -> put(k, v) }
            hostProps.forEach { (k, v) -> put(k, JsonPrimitive(v)) }
            put("entityId", JsonPrimitive(entityId))
        }
        return AddOnView(card.app, card.component, props, "/${card.app.name}", card.label, panel = true)
    }

    /**
     * The card a frame's slot anchor opens (an invoicing document's Shipment tab, D30): [anchor]'s
     * app and contribution among [cards] (the slot's panels for this person), or null when the
     * person may not see it or the app does not draw here.
     */
    fun slotAnchorCard(anchor: SlotAnchor, cards: List<AddOnSlotCard>): AddOnSlotCard? =
        cards.firstOrNull { it.app.name == anchor.app && it.id == anchor.contribution }

    /**
     * The contributions other apps drawn here make to [hostApp]'s own slots (web
     * `slotContributionsOf`): the frame's `init.slots`, so its `mountSlot` resolves them.
     */
    fun frameSlots(hostApp: String): JsonObject {
        val out = LinkedHashMap<String, MutableList<JsonObject>>()
        for (a in drawable) {
            for ((slot, ids) in a.slotContributions) {
                if (!slot.startsWith("$hostApp.")) continue
                ids.forEach { id ->
                    out.getOrPut(slot) { mutableListOf() } += JsonObject(mapOf("app" to JsonPrimitive(a.name), "id" to JsonPrimitive(id)))
                }
            }
        }
        return JsonObject(out.mapValues { JsonArray(it.value) })
    }

    /** The Apps index: add-ons drawn here with at least one view that opens with nothing more. */
    fun index(): List<AddOnIndexEntry> = drawable.mapNotNull { app ->
        val views = buildList {
            app.homeTab?.let { (type, entityId) -> tab(app.name, type, entityId, app.displayName)?.let(::add) }
            app.tabs.filter { it.isStatic }.forEach { t ->
                if (none { it.path == t.urlPattern }) add(tabView(app, t, t.urlPattern!!.removePrefix("/"), t.urlPattern))
            }
        }
        if (views.isEmpty()) null else AddOnIndexEntry(app, views)
    }.sortedBy { it.app.displayName.lowercase() }

    /**
     * Add-ons with a declarative settings page (You > App settings), less the apps whose page
     * the app draws natively ([except]: tickets, mail, calendar, projects), which otherwise
     * read twice in the list (P8 walk: two Calendar rows).
     */
    fun withSettings(except: List<String> = emptyList()): List<AddOn> =
        addOns.filter { it.hasSettings && it.name !in unavailable && it.name !in except }.sortedBy { it.displayName.lowercase() }

    private fun tabView(app: AddOn, tab: AddOnTab, entityId: String, path: String): AddOnView =
        AddOnView(app, tab.component, mapOf("entityId" to JsonPrimitive(entityId)), path, tab.label, frameSlots(app.name))

    companion object {
        /** A page query an app may set: URL-safe characters only, bounded (no `#`, no space). */
        private val PAGE_QUERY = Regex("^[A-Za-z0-9_.~%+,:=&@/-]{1,512}$")

        /** The directory out of the manifests answer (D27). */
        fun of(response: ListAddonManifestsResponse): AddOnDirectory =
            AddOnDirectory(response.data.mapNotNull(::addOnOf), response.unavailableApps.toSet())

        /** web `matchUrlPattern`: the entity id a [pattern] captures from [path], or null. */
        fun match(pattern: String, path: String): String? {
            if (pattern == "/") return if (path == "/") "home" else null
            val p = pattern.trimEnd('/').split('/').drop(1)
            val s = path.trimEnd('/').split('/').drop(1)
            if (p.any { it.startsWith(':') }) {
                if (p.size != s.size) return null
                var captured: String? = null
                for (i in p.indices) {
                    if (p[i].startsWith(':')) {
                        if (s[i].isEmpty()) return null
                        if (captured == null) captured = s[i]
                    } else if (p[i] != s[i]) {
                        return null
                    }
                }
                return captured
            }
            if (s.size < p.size || s.subList(0, p.size) != p) return null
            return pattern.removePrefix("/")
        }

        /** web `patternToUrl`: the first `:param` replaced by [entityId] (one path segment). */
        fun patternToPath(pattern: String, entityId: String): String =
            PARAM.find(pattern)?.let { pattern.replaceRange(it.range, encode(entityId)) } ?: pattern

        private val PARAM = Regex(":[A-Za-z_][A-Za-z0-9_]*")
        private val EXPORT_NAME = Regex("^[A-Za-z_$][A-Za-z0-9_$]{0,127}$")
        private val APP_NAME = Regex("^[a-z][a-z0-9-]{0,63}$")

        private fun encode(segment: String): String = buildString {
            for (b in segment.encodeToByteArray()) {
                val c = b.toInt().toChar()
                if (b >= 0 && (c.isLetterOrDigit() || c in "-_.~")) append(c) else append('%' + (b.toInt() and 0xFF).toString(16).uppercase().padStart(2, '0'))
            }
        }

        private fun addOnOf(item: ListAddonManifestsResponseDataItem): AddOn? {
            if (!APP_NAME.matches(item.name)) return null
            val m = item.manifest
            val views = m.views as? JsonObject
            val tabs = (views?.get("tabTypes") as? JsonObject).orEmpty().mapNotNull { (type, e) ->
                val o = e as? JsonObject ?: return@mapNotNull null
                val component = o.str("component")?.takeIf(EXPORT_NAME::matches) ?: return@mapNotNull null
                val pattern = o.str("urlPattern")?.takeIf { it == "/${item.name}" || it.startsWith("/${item.name}/") }
                AddOnTab(type, o.str("label") ?: type, component, pattern)
            }
            val action = (views?.get("activityBar") as? JsonObject)?.get("tabAction") as? JsonObject
            val home = action?.str("type")?.let { t -> t to (action.str("entityId") ?: t) }
            val details = (views?.get("detail") as? JsonObject).orEmpty().mapNotNull { (entity, e) ->
                (e as? JsonObject)?.str("component")?.takeIf(EXPORT_NAME::matches)?.let { entity to it }
            }.toMap()
            val settings = m.settings as? JsonObject
            return AddOn(
                name = item.name,
                // As the web names an app: its activity-bar label, then displayName, then its id.
                displayName = (views?.get("activityBar") as? JsonObject)?.str("label")?.takeIf { it.isNotBlank() }
                    ?: m.displayName?.takeIf { it.isNotBlank() } ?: item.name,
                description = m.description,
                iconName = m.iconName,
                iconSvg = m.iconSvg,
                byLiaison = item.firstParty == true || item.signed == true,
                author = m.author,
                version = m.version ?: "0.0.0",
                tabs = tabs,
                homeTab = home,
                details = details,
                entities = (m.entities as? JsonObject)?.keys?.toList().orEmpty(),
                bundleUrl = item.uiBundleUrl,
                bundleSha256 = item.uiBundleSha256,
                externalHosts = item.externalHosts.orEmpty(),
                hostRange = m.host ?: HostCompat.DEFAULT_HOST_RANGE,
                settingsSchema = m.requires?.settingsSchema?.toInt(),
                hasSettings = ((settings?.get("sections") as? JsonArray)?.size ?: 0) > 0,
                slotContributions = slotContributionsOf(m.slots as? JsonObject),
            )
        }

        /** web define-app: `slots.<host>.<slot>.{tabs,panels}[].id`, keyed `<host>.<slot>`. */
        private fun slotContributionsOf(slots: JsonObject?): Map<String, List<String>> {
            val out = LinkedHashMap<String, List<String>>()
            for ((host, raw) in slots.orEmpty()) {
                val nested = raw as? JsonObject ?: continue
                for ((slotId, def) in nested) {
                    val d = def as? JsonObject ?: continue
                    val ids = listOf("tabs", "panels").flatMap { k ->
                        (d[k] as? JsonArray).orEmpty().mapNotNull { (it as? JsonObject)?.str("id")?.takeIf { id -> id.isNotBlank() } }
                    }
                    if (ids.isNotEmpty()) out["$host.$slotId"] = ids
                }
            }
            return out
        }

        private fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    }
}

/**
 * The props an approval card gives the panels its tool's app contributes
 * (`approval:detail:panel`), as the web's ApprovalDetailPanels.tsx does: the request itself and
 * whether this viewer may decide it, so a panel shows what the request covers and its own
 * actions only to who holds them.
 */
object ApprovalPanelProps {
    fun json(item: sh.liaison.core.contract.ListApprovalsDataItem, canDecide: Boolean, viewerScopes: List<String>): String =
        JsonObject(
            mapOf(
                "approvalId" to JsonPrimitive(item.id),
                "toolName" to JsonPrimitive(item.toolName),
                "status" to JsonPrimitive(item.status.wire),
                "payload" to JsonObject(item.currentPayload),
                "payloadHash" to JsonPrimitive(item.payloadHash),
                "threadId" to JsonPrimitive(item.threadId),
                "canDecide" to JsonPrimitive(canDecide),
                "viewerScopes" to JsonArray(viewerScopes.map(::JsonPrimitive)),
            ),
        ).toString()
}
