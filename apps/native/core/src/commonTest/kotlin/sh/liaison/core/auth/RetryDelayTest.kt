// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.auth

import kotlin.test.Test
import kotlin.test.assertEquals

/** The web's formatRetryDelay units (format-retry.ts); P8-F34: never "3525 seconds". */
class RetryDelayTest {
    @Test
    fun picksTheUnitAPersonReads() {
        assertEquals(RetryDelay("kernel.retryDelay.moment"), RetryDelay.of(null))
        assertEquals(RetryDelay("kernel.retryDelay.moment"), RetryDelay.of(0))
        assertEquals(RetryDelay("kernel.retryDelay.oneSecond"), RetryDelay.of(1))
        assertEquals(RetryDelay("kernel.retryDelay.seconds", 89), RetryDelay.of(89))
        assertEquals(RetryDelay("kernel.retryDelay.minutes", 2), RetryDelay.of(90))
        assertEquals(RetryDelay("kernel.retryDelay.minutes", 59), RetryDelay.of(3525))
        assertEquals(RetryDelay("kernel.retryDelay.hours", 2), RetryDelay.of(5400))
        assertEquals(RetryDelay("kernel.retryDelay.minutes", 89), RetryDelay.of(5340))
    }
}
