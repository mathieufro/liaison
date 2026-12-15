// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.approvals

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class OutsideTextCautionTest {
    @Test
    fun theCautionLeavesTheSummary() {
        val split = OutsideTextCaution.split(listOf(OutsideTextCaution.LINE, "To: a@b.example", "Last message: today"))
        assertEquals(OutsideTextCaution.LINE, split.caution)
        assertEquals(listOf("To: a@b.example", "Last message: today"), split.lines)
    }

    @Test
    fun aCardWithoutItIsUntouched() {
        val split = OutsideTextCaution.split(listOf("To: a@b.example"))
        assertNull(split.caution)
        assertEquals(listOf("To: a@b.example"), split.lines)
    }
}
