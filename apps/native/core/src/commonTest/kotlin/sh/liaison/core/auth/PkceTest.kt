// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.auth

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

class PkceTest {
    private val urlSafe = Regex("^[A-Za-z0-9_-]{43}$")

    @Test
    fun theChallengeIsTheRfc7636S256OfTheVerifier() {
        // RFC 7636, Appendix B.
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", Pkce.challengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"))
    }

    @Test
    fun aFreshPairIs43UrlSafeCharactersEachAndMatches() {
        val pair = Pkce.create()
        assertTrue(urlSafe.matches(pair.verifier), pair.verifier)
        assertTrue(urlSafe.matches(pair.challenge), pair.challenge)
        assertEquals(Pkce.challengeOf(pair.verifier), pair.challenge)
    }

    @Test
    fun everyPairIsNew() {
        val verifiers = List(32) { Pkce.create().verifier }.toSet()
        assertEquals(32, verifiers.size)
        assertNotEquals(Pkce.create().challenge, Pkce.create().challenge)
    }
}
