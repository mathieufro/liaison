// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.theme

import java.io.File
import kotlin.test.Test
import kotlin.test.assertTrue
import sh.liaison.core.approvals.OutsideTextCaution

/** The caution line the cards lift out is the one the API stages, word for word. */
class OutsideTextCautionApiParityTest {
    @Test
    fun theLineMatchesTheApi() {
        val api = File("../../api/src/modules/agent/tools/outside-text-tools.ts").readText()
        assertTrue(api.contains("\"${OutsideTextCaution.LINE}\""), "OUTSIDE_TEXT_CARD_LINE drifted from the API")
    }
}
