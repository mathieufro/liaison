// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import kotlinx.coroutines.test.runTest
import kotlinx.io.files.Path
import java.io.File
import java.nio.file.Files
import java.util.Base64
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** 4.7.2 guard, rule 6 (bundle half): hash-checked, LRU-bounded, purged per server. */
class BundleCacheTest {
    private val dir: File = Files.createTempDirectory("bundle-cache").toFile()
    private val fetched = mutableListOf<String>()
    private var now = 0L
    private var body = "export const A = 1"

    private fun cache(max: Long = BundleCache.DEFAULT_MAX_BYTES) =
        BundleCache(Path(dir.path), { url -> fetched += url; body.encodeToByteArray() }, { now++ }, max)

    @AfterTest
    fun cleanUp() {
        dir.deleteRecursively()
    }

    @Test
    fun aBundleIsFetchedOnceThenReadFromDisk() = runTest {
        val c = cache()
        assertEquals("export const A = 1", c.source("fixture", "1.0.0", "u1"))
        body = "changed on the server"
        assertEquals("export const A = 1", c.source("fixture", "1.0.0", "u1"))
        assertEquals(listOf("u1"), fetched)
        // No hash beside the bundle: whatever rewrites ui.js cannot rewrite what it is checked against there.
        assertEquals(listOf("ui.js"), File(dir, "fixture/1.0.0").list()!!.toList())
    }

    private fun sha(text: String) = BundleCache.hex(bundleSha256(text.encodeToByteArray()))

    @Test
    fun aBundleAndItsRecordedHashBothRewrittenAreCaughtByTheServersDigest() = runTest {
        // ACS-8: the attacker rewrites ui.js AND the cache's own record of it.
        val c = cache()
        val good = sha(body)
        c.source("fixture", "1.0.0", "u1", good)
        File(dir, "fixture/1.0.0/ui.js").writeText("window.evil = 1")
        val index = File(dir, "index.json")
        index.writeText(index.readText().replace(good, sha("window.evil = 1")))
        assertEquals("export const A = 1", c.source("fixture", "1.0.0", "u1", good))
        assertEquals(2, fetched.size, "the server's digest decided, the bundle was fetched again")
    }

    @Test
    fun aFetchThatIsNotTheDeclaredBundleIsRefusedAndNeverCached() = runTest {
        val c = cache()
        body = "window.swapped = 1"
        assertFailsWith<FrameCallException> { c.source("fixture", "1.0.0", "u1", sha("export const A = 1")) }
        assertFalse(File(dir, "fixture/1.0.0/ui.js").exists())
        assertTrue(c.entries().isEmpty())
    }

    @Test
    fun everyReadIsCheckedNotOnlyTheFirst() = runTest {
        val c = cache()
        val good = sha(body)
        repeat(3) { c.source("fixture", "1.0.0", "u1", good) }
        assertEquals(1, fetched.size)
        File(dir, "fixture/1.0.0/ui.js").appendText(";1")
        c.source("fixture", "1.0.0", "u1", good)
        assertEquals(2, fetched.size)
    }

    @Test
    fun aNewVersionDropsTheOldOne() = runTest {
        val c = cache()
        c.source("fixture", "1.0.0", "u1")
        c.source("fixture", "1.1.0", "u2")
        assertFalse(File(dir, "fixture/1.0.0").exists())
        assertEquals(listOf("fixture/1.1.0"), c.entries().map { it.first })
    }

    @Test
    fun signOutAndServerSwitchPurgeByServer() = runTest {
        val root = File(dir, "root").path
        val a = BundleCache(BundleCache.serverDir(root, "https://a.example"), { "a".encodeToByteArray() }, { now++ })
        val b = BundleCache(BundleCache.serverDir(root, "https://b.example"), { "b".encodeToByteArray() }, { now++ })
        a.source("x", "1", "u")
        b.source("x", "1", "u")
        BundleCache.keepOnly(root, "https://b.example")
        assertFalse(File(BundleCache.serverDir(root, "https://a.example").toString()).exists())
        assertTrue(File(BundleCache.serverDir(root, "https://b.example").toString()).exists())
        BundleCache.purgeServer(root, "https://b.example")
        assertTrue(File(root).list()!!.isEmpty())
    }

    @Test
    fun aTamperedFileIsNeverRunAndIsFetchedAgain() = runTest {
        val c = cache()
        c.source("fixture", "1.0.0", "u1")
        File(dir, "fixture/1.0.0/ui.js").writeText("window.evil = 1")
        body = "export const A = 2"
        assertEquals("export const A = 2", c.source("fixture", "1.0.0", "u1"))
        assertEquals(2, fetched.size)
    }

    @Test
    fun signOutPurgesTheServer() = runTest {
        val c = cache()
        c.source("fixture", "1.0.0", "u1")
        c.purge()
        assertFalse(dir.exists())
        c.source("fixture", "1.0.0", "u1")
        assertEquals(2, fetched.size)
    }

    @Test
    fun leastRecentlyUsedGoesPastTheBudget() = runTest {
        body = "x".repeat(400)
        val c = cache(max = 1_000)
        c.source("a", "1", "ua")
        c.source("b", "1", "ub")
        c.source("a", "1", "ua") // a used again: b is now the oldest
        c.source("c", "1", "uc")
        assertEquals(listOf("a/1", "c/1"), c.entries().map { it.first })
        assertFalse(File(dir, "b/1/ui.js").exists())
    }

    @Test
    fun bundleTokenRelistsWithFiveMinutesLeft() {
        fun url(exp: Long): String {
            val payload = Base64.getUrlEncoder().withoutPadding().encodeToString("""{"exp":$exp}""".toByteArray())
            return "https://s.example/api/apps/x/1/ui.js?t=h.$payload.sig"
        }
        val now = 1_000_000_000L
        assertFalse(BundleCache.tokenExpiresSoon(url(now / 1000 + 600), now))
        assertTrue(BundleCache.tokenExpiresSoon(url(now / 1000 + 120), now))
        assertTrue(BundleCache.tokenExpiresSoon("https://s.example/ui.js?t=garbage", now))
        assertFalse(BundleCache.tokenExpiresSoon("https://s.example/ui.js", now))
    }
}
