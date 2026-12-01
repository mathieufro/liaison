// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.cache

import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.Serializable
import sh.liaison.core.server.ServerOrigin
import sh.liaison.core.server.SessionScope

/** The P4 entity rows: lists kept in order per search, details, staleness, and the sign-out wipe. */
class EntityRowsCacheTest {
    @Serializable
    data class Row(val id: String, val name: String)

    private val driver = JvmCacheDriverFactory().create()
    private var clock = 1_000_000L
    private val cache = LiaisonCache(driver, now = { clock }, maxAgeMillis = 60_000)
    private val a = ServerOrigin.parse("https://acme.liaison.sh")!!
    private val me = SessionScope(a, "o1", "u1")
    private val other = SessionScope(a, "o1", "u2")

    @AfterTest
    fun close() = driver.close()

    @Test
    fun keepsAListInItsOrderPerSearch() {
        cache.putEntityList(me, "contact", "", listOf(Row("b", "B"), Row("a", "A")), Row.serializer()) { it.id }
        cache.putEntityList(me, "contact", "q:ann", listOf(Row("a", "A")), Row.serializer()) { it.id }
        assertEquals(listOf("b", "a"), cache.entityList(me, "contact", "", Row.serializer()).value.map { it.id })
        assertEquals(listOf("a"), cache.entityList(me, "contact", "q:ann", Row.serializer()).value.map { it.id })
        assertFalse(cache.entityList(me, "contact", "", Row.serializer()).stale)
        clock += 120_000
        assertTrue(cache.entityList(me, "contact", "", Row.serializer()).stale, "an old list reads as stale")
    }

    @Test
    fun aDetailIsReadAloneAndRemovedEverywhere() {
        cache.putEntityList(me, "contact", "", listOf(Row("a", "A")), Row.serializer()) { it.id }
        cache.putEntity(me, "contact", "a", Row("a", "A2"), Row.serializer())
        assertEquals("A2", cache.entity(me, "contact", "a", Row.serializer())?.name)
        cache.removeEntity(me, "contact", "a")
        assertNull(cache.entity(me, "contact", "a", Row.serializer()))
        assertEquals(emptyList(), cache.entityList(me, "contact", "", Row.serializer()).value)
    }

    @Test
    fun anotherAccountNeverSeesTheRowsAndSignOutWipesThem() {
        cache.putEntity(me, "company", "c", Row("c", "C"), Row.serializer())
        assertNull(cache.entity(other, "company", "c", Row.serializer()))
        cache.keepOnly(other)
        assertNull(cache.entity(me, "company", "c", Row.serializer()))
        cache.putEntity(other, "company", "c", Row("c", "C"), Row.serializer())
        cache.clearSessions(a)
        assertNull(cache.entity(other, "company", "c", Row.serializer()))
    }
}
