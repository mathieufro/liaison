// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.licences

import java.io.File
import kotlin.test.Test
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * The iOS half of the licences guard (the Android half is the app's LicencesTest): every
 * klib the LiaisonCore framework links, transitive ones included (the `iosLicenceModules`
 * task resolves iosArm64CompileKlibraries), and every Swift package product the iOS app
 * links, are named by an iOS component of apps/native/licences/licences.json.
 */
class LicencesGuardTest {
    private val native = File("..")
    private val root: JsonObject = Json.parseToJsonElement(File(native, "licences/licences.json").readText()).jsonObject

    private fun iosComponents() =
        root["components"]!!.jsonArray.map { it.jsonObject }
            .filter { c -> c["platforms"]!!.jsonArray.any { it.jsonPrimitive.content == "ios" } }

    private fun covered(module: String, patterns: List<String>) =
        patterns.any { p -> if (p.endsWith(":") || p.endsWith(".") || p.endsWith("-")) module.startsWith(p) else module == p }

    /** A platform klib (`ktor-io-iosarm64`) is the same component as its common module. */
    private fun common(module: String) = module.removeSuffix("-iosarm64")

    @Test
    fun everyKlibTheIosFrameworkLinksIsListed() {
        val path = requireNotNull(System.getProperty("liaison.iosLicenceModules")) { "run through Gradle: iosLicenceModules writes the list" }
        val modules = File(path).readLines().filter { it.isNotBlank() }
        assertTrue(modules.size > 10, "the iOS klibs resolved to nothing")
        val patterns = iosComponents().flatMap { c -> c["maven"]!!.jsonArray.map { it.jsonPrimitive.content } }
        val missing = modules.filterNot { covered(common(it), patterns) }
        assertTrue(missing.isEmpty(), "add these iOS components to apps/native/licences/licences.json: $missing")
    }

    @Test
    fun everySwiftPackageTheIosAppLinksIsListed() {
        val project = File(native, "ios/Liaison.xcodeproj/project.pbxproj").readText()
        val remote = Regex("""repositoryURL = "?([^";]+)"?;""").findAll(project).map { it.groupValues[1].removeSuffix(".git") }.toList()
        // A local package (Packages/LiaisonCalls) ships what its Package.resolved pins.
        val local = Regex("""isa = XCLocalSwiftPackageReference;\s*relativePath = "?([^";]+)"?;""").findAll(project)
            .flatMap { m ->
                val resolved = File(native, "ios/${m.groupValues[1]}/Package.resolved")
                assertTrue(resolved.exists(), "the local Swift package ${m.groupValues[1]} has no Package.resolved")
                Regex(""""location" : "([^"]+)"""").findAll(resolved.readText()).map { it.groupValues[1].removeSuffix(".git") }
            }.toList()
        val packages = remote + local
        val products = Regex("""packageProductDependencies = \(([^)]*)\);""").findAll(project)
            .flatMap { Regex("""/\* ([^*]+) \*/""").findAll(it.groupValues[1]).map { m -> m.groupValues[1].trim() } }.toSet()
        val listed = iosComponents().flatMap { c -> c["swiftpm"]?.jsonArray?.map { it.jsonPrimitive.content.removeSuffix(".git") }.orEmpty() }
        val missing = packages.filterNot { it in listed }
        assertTrue(missing.isEmpty(), "add a component with \"swiftpm\": [<repository URL>] for: $missing")
        assertTrue(products.isEmpty() || packages.isNotEmpty(), "the app links Swift package products $products from no listed package")
    }
}
