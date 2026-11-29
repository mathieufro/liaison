// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile

import org.junit.Assert.assertEquals
import org.junit.Test

class HomeStateTest {
    @Test
    fun homeShowsTheLinkedCoreVersion() {
        val state = homeState()
        assertEquals("0.1.0", state.coreVersion)
    }
}
