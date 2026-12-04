// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.server

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import sh.liaison.core.platform.InMemorySecureStore

class ServerRegistryTest {
    @Test
    fun originsAreNormalised() {
        assertEquals("https://liaison.example.com", ServerOrigin.parse(" Liaison.Example.com/app?x=1#y ")?.origin)
        assertEquals("https://liaison.example.com", ServerOrigin.parse("https://liaison.example.com:443/")?.origin)
        assertEquals("https://liaison.example.com:8443", ServerOrigin.parse("https://liaison.example.com:8443")?.origin)
        assertEquals("http://localhost:3000", ServerOrigin.parse("http://localhost:3000")?.origin)
    }

    @Test
    fun theLabelKeepsANonDefaultPortSoTwoServersOnOneHostDiffer() {
        // P2W-8: two servers on one host read the same without their ports.
        assertEquals("localhost:3900", ServerOrigin.parse("http://localhost:3900")?.label)
        assertEquals("localhost:3901", ServerOrigin.parse("http://localhost:3901")?.label)
        assertEquals("liaison.example.com", ServerOrigin.parse("https://liaison.example.com:443")?.label)
        assertEquals("liaison.example.com:8443", ServerOrigin.parse("https://liaison.example.com:8443")?.label)
    }

    @Test
    fun plainHttpToTheEmulatorHostNeedsTheDebugFlag() {
        // On a real device 10.0.2.2 is an ordinary LAN host: no clear-text password to it.
        assertNull(ServerOrigin.parse("http://10.0.2.2:3000"))
        assertEquals("http://10.0.2.2:3000", ServerOrigin.parse("http://10.0.2.2:3000", allowEmulatorHost = true)?.origin)
        assertEquals("https://10.0.2.2", ServerOrigin.parse("https://10.0.2.2")?.origin)
    }

    @Test
    fun unsafeOrOddAddressesAreRefused() {
        for (bad in listOf("", "  ", "http://liaison.example.com", "ftp://liaison.example.com", "https://user:pw@liaison.example.com", "javascript:alert(1)", "liaison example.com")) {
            assertNull(ServerOrigin.parse(bad), bad)
        }
    }

    @Test
    fun cloudHostsAreRecognised() {
        assertTrue(ServerOrigin.parse("acme.liaison.sh")!!.isLiaisonCloud)
        assertFalse(ServerOrigin.parse("liaison.sh.evil.example")!!.isLiaisonCloud)
        assertFalse(ServerOrigin.parse("evilliaison.sh")!!.isLiaisonCloud)
    }

    @Test
    fun savedServersPersistWithTheCurrentOne() {
        val store = InMemorySecureStore()
        val a = ServerOrigin.parse("a.example.com")!!
        val b = ServerOrigin.parse("b.example.com")!!
        val registry = ServerRegistry(store)
        assertNull(registry.current())
        registry.add(a, name = "A")
        registry.add(b, makeCurrent = false)
        assertEquals(a, registry.current())
        registry.setCurrent(b)
        registry.add(a)
        assertEquals("A", registry.servers().first().name, "re-adding keeps the name")

        val reloaded = ServerRegistry(store)
        assertEquals(listOf("https://a.example.com", "https://b.example.com"), reloaded.servers().map { it.origin })
        assertEquals(a, reloaded.current())
    }

    @Test
    fun anUnsavedServerCannotBecomeCurrent() {
        val registry = ServerRegistry(InMemorySecureStore())
        assertFailsWith<IllegalArgumentException> { registry.setCurrent(ServerOrigin.parse("x.example.com")!!) }
    }

    @Test
    fun removingTheCurrentServerFallsBackToTheNext() {
        val registry = ServerRegistry(InMemorySecureStore())
        val a = ServerOrigin.parse("a.example.com")!!
        val b = ServerOrigin.parse("b.example.com")!!
        registry.add(a)
        registry.add(b, makeCurrent = false)
        registry.remove(a)
        assertEquals(b, registry.current())
        registry.remove(b)
        assertNull(registry.current())
        assertEquals(emptyList(), registry.servers())
    }

    @Test
    fun aDebugBuildReopensOnItsEmulatorHostServer() {
        // P8-F41: a debug build signed in to the emulator host came back on the sign-in after
        // a cold start, because current() parsed the saved origin without the build's policy.
        val store = InMemorySecureStore()
        val emulator = ServerOrigin.parse("http://10.0.2.2:3905", allowEmulatorHost = true)!!
        ServerRegistry(store, allowEmulatorHost = true).add(emulator)

        assertEquals(emulator, ServerRegistry(store, allowEmulatorHost = true).current())
        assertNull(ServerRegistry(store).current(), "a release build still refuses plain http to the emulator host")
        val https = ServerOrigin.parse("a.example.com")!!
        val release = ServerRegistry(InMemorySecureStore())
        release.add(https)
        assertEquals(https, release.current(), "https servers are unchanged")
    }
}
