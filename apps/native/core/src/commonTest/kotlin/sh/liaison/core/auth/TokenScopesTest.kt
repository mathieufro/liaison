// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.auth

import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class TokenScopesTest {
    @OptIn(ExperimentalEncodingApi::class)
    private fun jwt(payload: String): String =
        "e30." + Base64.UrlSafe.encode(payload.encodeToByteArray()).trimEnd('=') + ".sig"

    @Test
    fun readsTheScopesOfARealTokenPayload() {
        // The server's payload shape (userId, orgId, scopes, roles, exp, name), with a non-ASCII name.
        val token = jwt("""{"userId":"u1","orgId":"o1","scopes":["kernel:org:admin","tickets"],"roles":["admin"],"exp":1999999999,"name":"Élodie"}""")
        assertEquals(listOf("kernel:org:admin", "tickets"), TokenScopes.of(token))
    }

    @Test
    fun anUnreadableTokenGrantsNothing() {
        assertEquals(emptyList(), TokenScopes.of(null))
        assertEquals(emptyList(), TokenScopes.of("not-a-jwt"))
        assertEquals(emptyList(), TokenScopes.of("a.!!!.c"))
        assertEquals(emptyList(), TokenScopes.of(jwt("""{"scopes":"kernel"}""")))
    }

    @Test
    fun anExpiredTokenGrantsNothing() {
        val token = jwt("""{"userId":"u1","orgId":"o1","scopes":["kernel:org:admin"],"roles":["admin"],"exp":1700000000,"name":"A"}""")
        assertEquals(emptyList(), TokenScopes.of(token, nowEpochSec = 1_700_000_000))
        assertEquals(listOf("kernel:org:admin"), TokenScopes.of(token, nowEpochSec = 1_699_999_999))
        // Without a clock (or without exp) the scopes are read as they are.
        assertEquals(listOf("kernel:org:admin"), TokenScopes.of(token))
    }

    @Test
    fun grantedFollowsTheHierarchyAndTheWildcard() {
        assertTrue(TokenScopes.granted("kernel:org:admin", listOf("kernel:org:admin")))
        assertTrue(TokenScopes.granted("kernel:org:admin", listOf("kernel:org")))
        assertTrue(TokenScopes.granted("kernel:org:admin", listOf("*")))
        assertFalse(TokenScopes.granted("kernel:org:admin", listOf("kernel:org:read")))
        assertFalse(TokenScopes.granted("kernel:org:admin", listOf("kernel:or")), "a prefix that is not a parent")
    }

    @Test
    fun aTokenWithoutAScopesClaimGrantsNothing() {
        assertEquals(listOf("kernel:contacts", "kernel:portal:admin"), TokenScopes.of(jwt("""{"sub":"u","scopes":["kernel:contacts","kernel:portal:admin"]}""")))
        assertEquals(emptyList(), TokenScopes.of(jwt("""{"sub":"u"}""")))
    }

    @Test
    fun grantsTheContactAndCompanyScopesAsTheWebDoes() {
        assertTrue(TokenScopes.granted("kernel:companies:write", listOf("kernel:companies")))
        assertTrue(TokenScopes.granted("kernel:companies:write", listOf("*")))
        assertFalse(TokenScopes.granted("kernel:companies:write", listOf("kernel:companies:read")))
        assertFalse(TokenScopes.granted("kernel:companiesx", listOf("kernel:companies")))
    }
}
