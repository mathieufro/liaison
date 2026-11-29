// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core

import kotlin.test.Test
import kotlin.test.assertEquals

class CoreInfoTest {
    @Test
    fun versionIsTheCoreVersion() {
        assertEquals("0.1.0", CoreInfo.version())
    }
}
