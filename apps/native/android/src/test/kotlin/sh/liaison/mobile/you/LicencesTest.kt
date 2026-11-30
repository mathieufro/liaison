// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.you

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The open-source licences list (apps/native/licences/licences.json, shown by both apps)
 * cannot fall behind the dependencies: every module the release APK ships, transitive
 * ones included (the `licenceModules` task resolves releaseRuntimeClasspath), is named by
 * an Android component; every library of the version catalog is shipped, build/test only
 * or listed as not shipped yet.
 */
class LicencesTest {
    private val file = File("../licences/licences.json")
    private val root: JsonObject = Json.parseToJsonElement(file.readText()).jsonObject

    private fun list(key: String) = root[key]!!.jsonArray.map { it.jsonPrimitive.content }

    private fun componentPatterns(platform: String? = null): List<String> =
        root["components"]!!.jsonArray.map { it.jsonObject }
            .filter { c -> platform == null || c["platforms"]!!.jsonArray.any { it.jsonPrimitive.content == platform } }
            .flatMap { c -> c["maven"]!!.jsonArray.map { it.jsonPrimitive.content } }

    private fun covered(module: String, patterns: List<String>) =
        patterns.any { p -> if (p.endsWith(":") || p.endsWith(".") || p.endsWith("-")) module.startsWith(p) else module == p }

    @Test
    fun everyModuleTheApkShipsIsListed() {
        val path = System.getProperty("liaison.licenceModules")
        val modules = File(requireNotNull(path) { "run through Gradle: the licenceModules task writes the list" }).readLines().filter { it.isNotBlank() }
        assertTrue("the release runtime classpath resolved to nothing", modules.size > 50)
        val patterns = componentPatterns("android")
        val missing = modules.filterNot { covered(it, patterns) }
        assertTrue("add these shipped modules to apps/native/licences/licences.json: $missing", missing.isEmpty())
    }

    @Test
    fun everyCatalogLibraryIsListedOrMarkedBuildOnly() {
        val modules = Regex("""module\s*=\s*"([^"]+)"""").findAll(File("../gradle/libs.versions.toml").readText()).map { it.groupValues[1] }.toList()
        assertTrue(modules.isNotEmpty())
        val known = componentPatterns() + list("buildOnly") + list("notShipped")
        val missing = modules.filterNot { covered(it, known) }
        assertTrue("add these to apps/native/licences/licences.json: $missing", missing.isEmpty())
    }

    @Test
    fun androidShowsItsOwnComponentsOnly() {
        val android = Licences.parse(file.readText())
        assertTrue(android.any { it.name == "OkHttp" })
        assertFalse("SKIE is an iOS-only component", android.any { it.name == "SKIE" })
        assertFalse("LiveKit is not linked by the app", android.any { it.name.startsWith("LiveKit") })
        assertTrue(android.all { it.licence.isNotBlank() && it.url.startsWith("https://") })
    }
}
