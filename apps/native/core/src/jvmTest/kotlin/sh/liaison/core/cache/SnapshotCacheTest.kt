// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.cache

import app.cash.sqldelight.driver.jdbc.sqlite.JdbcSqliteDriver
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import sh.liaison.core.cache.db.LiaisonDb
import sh.liaison.core.server.ServerOrigin
import sh.liaison.core.server.SessionScope

/** P4 screen snapshots: keyed per server + org + user, stale offline, wiped with the session. */
class SnapshotCacheTest {
    private val driver = JvmCacheDriverFactory().create()
    private var clock = 1_000_000L
    private val cache = LiaisonCache(driver, now = { clock }, maxAgeMillis = 60_000)
    private val a = ServerOrigin.parse("https://acme.liaison.sh")!!
    private val b = ServerOrigin.parse("https://liaison.example.com")!!
    private val sa = SessionScope(a, "o1", "u1")

    @AfterTest
    fun close() = driver.close()

    @Test
    fun aSnapshotReadsBackFreshThenStaleOfflineAndWhenOld() {
        assertNull(cache.snapshot(sa, "contacts:list"))
        cache.putSnapshot(sa, "contacts:list", """{"rows":[]}""")
        val fresh = cache.snapshot(sa, "contacts:list")!!
        assertEquals("""{"rows":[]}""", fresh.value)
        assertFalse(fresh.stale)
        cache.setOnline(false)
        assertTrue(cache.snapshot(sa, "contacts:list")!!.stale)
        cache.setOnline(true)
        clock += 61_000
        assertTrue(cache.snapshot(sa, "contacts:list")!!.stale)
    }

    @Test
    fun snapshotsAreKeyedPerUserAndWipedWithTheSession() {
        val other = SessionScope(a, "o1", "u2")
        cache.putSnapshot(sa, "contact:c1", "1")
        cache.putSnapshot(other, "contact:c1", "2")
        cache.putSnapshot(SessionScope(b, "o1", "u1"), "contact:c1", "3")
        assertEquals("1", cache.snapshot(sa, "contact:c1")!!.value)
        cache.keepOnly(other)
        assertNull(cache.snapshot(sa, "contact:c1"))
        assertEquals("2", cache.snapshot(other, "contact:c1")!!.value)
        cache.clearSessions(a)
        assertNull(cache.snapshot(other, "contact:c1"))
        assertEquals("3", cache.snapshot(SessionScope(b, "o1", "u1"), "contact:c1")!!.value)
        cache.clearServer(b)
        assertNull(cache.snapshot(SessionScope(b, "o1", "u1"), "contact:c1"))
        cache.putSnapshot(sa, "contact:c2", "x")
        cache.removeSnapshot(sa, "contact:c2")
        assertNull(cache.snapshot(sa, "contact:c2"))
    }

    @Test
    fun aVersionOneDatabaseGainsTheSnapshotTable() {
        val old = JdbcSqliteDriver(JdbcSqliteDriver.IN_MEMORY)
        try {
            // The v1 schema had every table but `snapshot`: create v2, drop it, migrate 1 -> 2.
            LiaisonDb.Schema.create(old)
            old.execute(null, "DROP TABLE snapshot", 0)
            LiaisonDb.Schema.migrate(old, 1, LiaisonDb.Schema.version)
            val migrated = LiaisonCache(old, now = { clock }, maxAgeMillis = 60_000)
            migrated.putSnapshot(sa, "k", "v")
            assertEquals("v", migrated.snapshot(sa, "k")!!.value)
            assertEquals(2L, LiaisonDb.Schema.version)
        } finally {
            old.close()
        }
    }
}
