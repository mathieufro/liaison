// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import sh.liaison.core.apphost.AddOnDirectory
import sh.liaison.core.appsettings.AppSettingsState
import sh.liaison.core.appsettings.SettingsPage
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.ListAddonManifestsResponse
import java.io.File

/** The conformance fixture app (apps/native/parity/fixture-app) as the add-on list serves it. */
object AddOnFixtures {
    private val dir = File("../parity/fixture-app")

    val manifest: JsonObject = ContractJson.parseToJsonElement(File(dir, "app.manifest.json").readText()).jsonObject

    fun variant(name: String): JsonObject {
        val overlay = ContractJson.parseToJsonElement(File(dir, "variants/$name.json").readText()).jsonObject
        return JsonObject(manifest + overlay.filterKeys { it != "\$comment" })
    }

    private val keys = setOf("name", "views", "contributions", "entities", "settings", "displayName", "version", "author", "iconName", "host", "requires")

    fun directory(m: JsonObject = manifest, firstParty: Boolean = true): AddOnDirectory = AddOnDirectory.of(
        ContractJson.decodeFromJsonElement(
            ListAddonManifestsResponse.serializer(),
            buildJsonObject {
                put(
                    "data",
                    JsonArray(
                        listOf(
                            buildJsonObject {
                                put("name", JsonPrimitive("parity-fixture"))
                                if (firstParty) put("firstParty", JsonPrimitive(true))
                                put("manifest", JsonObject(m.filterKeys { it in keys }))
                                put("uiBundleUrl", JsonPrimitive("/api/apps/parity-fixture/0.1.0/ui.js"))
                            },
                            buildJsonObject {
                                put("name", JsonPrimitive("no-ui"))
                                put("manifest", buildJsonObject { put("name", JsonPrimitive("no-ui")) })
                                put("uiBundleUrl", JsonNull)
                            },
                        ),
                    ),
                )
                put("unavailableApps", JsonArray(emptyList()))
            },
        ),
    )

    /** The fixture's settings page as an add-on page (custom block in its frame). */
    fun settingsState(m: JsonObject = manifest): AppSettingsState =
        AppSettingsState.INITIAL.copy(loading = false, page = SettingsPage.parse("parity-fixture", m["settings"]!!, frames = true))
}
