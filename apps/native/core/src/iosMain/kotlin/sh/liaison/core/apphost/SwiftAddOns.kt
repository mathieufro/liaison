// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import kotlinx.coroutines.MainScope
import kotlinx.serialization.json.JsonObject
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.ListAddonManifestsResponse
import sh.liaison.core.contract.ListSlotPanelsDataPanelsItem
import sh.liaison.core.realtime.RealtimeSession
import sh.liaison.core.server.ServerOrigin

/**
 * For Swift: the add-ons a person sees ([AddOnDirectory], D27) and what one of their views
 * needs to open in the container (T6.3). JSON crosses as text, a Kotlin `Flow` and scope stay
 * here; the rules (which link opens which view, which slot card shows) are the directory's.
 */
object SwiftAddOns {
    /** The person's add-on list (`GET /api/app-catalog/manifests`) as a directory. */
    @Throws(Exception::class)
    suspend fun load(api: LiaisonApi): AddOnDirectory = AddOnDirectory.of(api.listAddonManifests())

    /** The directory out of a manifests answer as JSON text (stand-ins and tests). */
    fun directory(json: String): AddOnDirectory =
        AddOnDirectory.of(ContractJson.decodeFromString(ListAddonManifestsResponse.serializer(), json))

    /**
     * The cards of [slot]'s contributions for this person (`GET /api/v1/slots/:slot`, outside
     * `/api/apps`), [forTool] keeping an approval's own; none when the read fails.
     */
    @Throws(Exception::class)
    suspend fun slotCards(api: LiaisonApi, directory: AddOnDirectory, slot: String, forTool: String?): List<AddOnSlotCard> =
        try {
            directory.slotCards(api.listSlotPanels(slot, forTool))
        } catch (_: ApiError) {
            emptyList()
        }

    /**
     * [cards] (read with no catalog: the manifest's labels) labelled through [text], the app's
     * catalog (the string behind a key, or null), on the caller's thread.
     */
    fun labelled(cards: List<AddOnSlotCard>, text: (String) -> String?): List<AddOnSlotCard> =
        cards.map { it.copy(label = catalogLabel(it.label, it.labelKey, text)) }

    /**
     * The cards of slot panels given as the route's `panels` JSON array text (stand-ins and tests),
     * labelled through [text] (the app's catalog: the string behind a key, or null).
     */
    fun slotCards(directory: AddOnDirectory, panelsJson: String, text: (String) -> String?): List<AddOnSlotCard> =
        directory.slotCards(ContractJson.decodeFromString(PANELS, panelsJson), text)

    private val PANELS = kotlinx.serialization.builtins.ListSerializer(ListSlotPanelsDataPanelsItem.serializer())

    /** [view]'s props as a JSON object text (the frame's `init`). */
    fun propsText(view: AddOnView): String = JsonObject(view.props).toString()

    /** A view of [app] with no props (a settings page's own block, drawn inline). */
    fun inlineView(app: AddOn, exportName: String, path: String, title: String): AddOnView =
        AddOnView(app, exportName, emptyMap(), path, title)

    /** The contributions to the view's app's own slots, for the frame's `init.slots`. */
    fun slotsText(view: AddOnView): String = view.slots.toString()

    /** The add-on bundles of [server] under [root] (that server's folder, purged at its sign-out). */
    fun bundleCache(server: ServerOrigin, root: String): BundleCache = AddOnBundles.cache(server, root, SwiftAppHost::nowMs)

    /** [app]'s bundle through [cache], checked against the add-on list's digest. */
    fun bundle(cache: BundleCache, app: AddOn): SwiftBundle = SwiftBundle(AddOnBundles.source(cache, app))

    /** Whether the list should be read again: a bundle token about to expire. */
    fun tokensExpireSoon(directory: AddOnDirectory): Boolean =
        directory.addOns.any { a -> a.bundleUrl?.let { BundleCache.tokenExpiresSoon(it, SwiftAppHost.nowMs()) } == true }

    /** Entity changes for frames over [session]'s realtime events (on the main thread). */
    fun entityChanges(session: RealtimeSession): EntityChangeSource = RealtimeEntityChanges(session.events, MainScope())

    /** The app needs a newer host API than this build answers ([AddOn.needsNewerHost]). */
    fun needsNewerHost(app: AddOn): Boolean = app.needsNewerHost

    /** The settings format the app needs, or null (Swift reads `Int?` as `KotlinInt`). */
    fun settingsSchema(app: AddOn): Int? = app.settingsSchema

    /** The view list of an entry, as a Swift array. */
    fun views(entry: AddOnIndexEntry): List<AddOnView> = entry.views
}
