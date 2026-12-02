// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * The host call table against the web host's sources (4.7.2 guard, rule 3): the same methods,
 * each with one capability class from the allowed five, no device capability anywhere; and the
 * lists the native host copies (reserved route segments, person-only tools) equal to the web's.
 * Paths are relative to apps/native/core (the jvmTest working directory).
 */
class HostTableTest {
    private val repo = File("../../..")

    private fun quotedList(file: String, start: String, end: String): List<String> {
        val text = File(repo, file).readText()
        val from = text.indexOf(start)
        check(from >= 0) { "$start not found in $file" }
        val body = text.substring(from + start.length, text.indexOf(end, from + start.length))
        return Regex("\"([^\"]+)\"").findAll(body.lines().filterNot { it.trim().startsWith("//") }.joinToString("\n")).map { it.groupValues[1] }.toList()
    }

    @Test
    fun methodTableIsTheWebFrameMethods() {
        val web = quotedList("apps/web/src/app-frame/protocol.ts", "export const FRAME_METHODS = [", "] as const")
        assertEquals(web, HostMethod.entries.map { it.wire })
    }

    @Test
    fun everyMethodCarriesOnlyAnAllowedCapabilityClass() {
        val allowed = setOf("liaison-api", "navigation", "ui-chrome", "file-out", "clipboard-write")
        assertEquals(allowed, HostCapability.entries.map { it.wire }.toSet())
        for (method in HostMethod.entries) assertTrue(method.capability.wire in allowed, method.wire)
    }

    @Test
    fun noMethodOrClassNamesADeviceCapability() {
        val banned = listOf(
            "camera", "microphone", "mic", "location", "geolocation", "contact", "photo", "gallery", "biometric",
            "faceid", "touchid", "fingerprint", "push", "notification", "bluetooth", "health", "motion", "sensor",
        )
        // `contact` is a Liaison record kind too, but no host call is named after it: keep it banned.
        val names = HostMethod.entries.flatMap { listOf(it.wire, it.name) } + HostCapability.entries.flatMap { listOf(it.wire, it.name) }
        for (name in names) {
            for (word in banned) assertTrue(!name.lowercase().contains(word), "$name names a device capability ($word)")
        }
    }

    @Test
    fun reservedSegmentsAreTheWebList() {
        val web = quotedList("packages/shared/src/reserved-web-routes.ts", "export const RESERVED_WEB_ROUTE_SEGMENTS = [", "] as const")
        assertEquals(web.toSet(), FramePaths.RESERVED_ROUTE_SEGMENTS)
    }

    @Test
    fun personOnlyToolsAreTheWebList() {
        val text = File(repo, "apps/web/src/framework/person-only-actions.ts").readText()
        val block = text.substringAfter("export const PERSON_ONLY_TOOLS").substringBefore("]\n")
        val web = Regex("app: \"([^\"]+)\", tool: \"([^\"]+)\"").findAll(block).map { it.groupValues[1] to it.groupValues[2] }.toList()
        assertTrue(web.isNotEmpty())
        assertEquals(web, PersonOnly.TOOLS.map { it.app to it.tool })
    }

    @Test
    fun androidNeverExposesAJavascriptInterface() {
        // Rule 1: the only bridge is the origin-scoped web message listener.
        val sources = File(repo, "apps/native/android/src").walkTopDown().filter { it.isFile && it.extension == "kt" }
        for (file in sources) {
            val code = file.readLines().filterNot { it.trim().startsWith("//") || it.trim().startsWith("*") }.joinToString("\n")
            assertTrue(!code.contains("addJavascriptInterface"), "${file.path} calls addJavascriptInterface")
        }
    }
}
