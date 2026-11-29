// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.contract

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** Every instance synthesised from the contract's schemas decodes with the generated models. */
class ContractDecodeTest {
    @Test
    fun everyGeneratedSampleDecodes() {
        assertTrue(GeneratedSamples.all.isNotEmpty())
        val failures = GeneratedSamples.all.mapNotNull { sample ->
            try {
                sample.decode(sample.json)
                null
            } catch (e: Exception) {
                "${sample.name}: ${e.message?.lineSequence()?.firstOrNull()}"
            }
        }
        assertEquals(emptyList(), failures, "decode failures:\n" + failures.joinToString("\n"))
    }

    @Test
    fun routesAreListed() {
        assertEquals(Routes.all.map { it.operationId }.toSet().size, Routes.all.size)
    }
}
