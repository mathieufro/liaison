// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.signin

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The spam check's return is bound to the check that is open (P2F-11): a random state made
 * when the check opens, required on the return, spent once. Any other return is ignored.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class ChallengeReturnsTest {
    @After
    fun tearDown() = ChallengeReturns.reset()

    private fun back(token: String, state: String?) =
        "${ChallengeReturns.PREFIX}?token=$token" + (state?.let { "&state=$it" } ?: "")

    @Test
    fun theCheckUrlCarriesAFreshState() {
        val (first, _) = ChallengeReturns.begin()
        val (second, _) = ChallengeReturns.begin()
        assertTrue("a long url-safe random", Regex("^[A-Za-z0-9_-]{32,}$").matches(first))
        assertNotEquals(first, second)
        assertEquals("https://site.example/native-check/?lang=en&state=$second", ChallengeReturns.withState("https://site.example/native-check/?lang=en", second))
    }

    @Test
    fun aReturnWithTheOpenChecksStateCompletesIt() {
        val (state, wait) = ChallengeReturns.begin()
        ChallengeReturns.deliver(back("ts-token", state))
        assertTrue(wait.isCompleted)
        assertEquals("ts-token", kotlinx.coroutines.runBlocking { wait.await() })
    }

    @Test
    fun aReturnWithoutStateOrWithAnotherStateIsIgnored() {
        val (state, wait) = ChallengeReturns.begin()
        ChallengeReturns.deliver(back("forged", null))
        ChallengeReturns.deliver(back("forged", "x".repeat(43)))
        ChallengeReturns.deliver(back("forged", state.dropLast(1)))
        assertFalse("no other link completes the check", wait.isCompleted)
        ChallengeReturns.deliver(back("ts-token", state))
        assertEquals("ts-token", kotlinx.coroutines.runBlocking { wait.await() })
    }

    @Test
    fun aStateIsSpentOnce() {
        val (state, wait) = ChallengeReturns.begin()
        ChallengeReturns.deliver(back("ts-token", state))
        assertEquals("ts-token", kotlinx.coroutines.runBlocking { wait.await() })
        // The next check gets its own state: a replay of the first return does nothing.
        val (_, next) = ChallengeReturns.begin()
        ChallengeReturns.deliver(back("replayed", state))
        assertFalse(next.isCompleted)
    }

    @Test
    fun aReturnWithNoCheckOpenIsIgnored() {
        ChallengeReturns.deliver(back("stray", "a".repeat(43)))
        val (_, wait) = ChallengeReturns.begin()
        assertFalse(wait.isCompleted)
    }
}
