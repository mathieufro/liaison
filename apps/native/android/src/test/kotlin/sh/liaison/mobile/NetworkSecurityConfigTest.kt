// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile

import org.junit.Assert.assertEquals
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

/**
 * Plain http (P2W-5), matching what iOS allows: a release build reaches servers over https
 * only; a debug build may also reach a server on this machine (localhost, 127.0.0.1) and the
 * emulator's host (10.0.2.2), the hosts the core lets a debug build name over http.
 */
class NetworkSecurityConfigTest {
    private val ns = "http://schemas.android.com/apk/res/android"

    private fun parse(path: String): Element =
        DocumentBuilderFactory.newInstance().apply { isNamespaceAware = true }.newDocumentBuilder().parse(File(path)).documentElement

    private fun Element.all(tag: String): List<Element> =
        getElementsByTagName(tag).let { list -> (0 until list.length).map { list.item(it) as Element } }

    @Test
    fun theManifestNamesTheConfigAndNeverAllowsCleartextItself() {
        val app = parse("src/main/AndroidManifest.xml").all("application").single()
        assertEquals("@xml/network_security_config", app.getAttributeNS(ns, "networkSecurityConfig"))
        assertEquals("", app.getAttributeNS(ns, "usesCleartextTraffic"))
    }

    @Test
    fun releaseIsHttpsOnly() {
        val config = parse("src/main/res/xml/network_security_config.xml")
        assertEquals("false", config.all("base-config").single().getAttribute("cleartextTrafficPermitted"))
        assertEquals("no host exception in release", emptyList<Element>(), config.all("domain-config"))
    }

    @Test
    fun debugAddsOnlyThisMachineAndTheEmulatorHost() {
        val config = parse("src/debug/res/xml/network_security_config.xml")
        assertEquals("false", config.all("base-config").single().getAttribute("cleartextTrafficPermitted"))
        val open = config.all("domain-config").single()
        assertEquals("true", open.getAttribute("cleartextTrafficPermitted"))
        val hosts = open.all("domain").map { it.textContent.trim() to it.getAttribute("includeSubdomains") }.toSet()
        assertEquals(setOf("localhost" to "false", "127.0.0.1" to "false", "10.0.2.2" to "false"), hosts)
    }
}
