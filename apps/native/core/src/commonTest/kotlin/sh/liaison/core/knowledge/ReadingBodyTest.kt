// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.knowledge

import kotlin.test.Test
import kotlin.test.assertEquals

class ReadingBodyTest {
    @Test
    fun aLeadingHeadingEqualToTheTitleIsNotShownTwice() {
        val body = "# Cash forecast, next 6 months\n\nRolling forecast, October to March.\n"
        assertEquals("Rolling forecast, October to March.\n", ReadingBody.of("Cash forecast, next 6 months", body))
    }

    @Test
    fun spacingCaseAndATrailingFullStopDoNotMatter() {
        assertEquals("Body", ReadingBody.of("Returns  policy", "\n#   returns policy.\nBody"))
    }

    @Test
    fun anotherHeadingOrAHeadingFurtherDownStays() {
        val other = "# Assumptions\n\nText"
        assertEquals(other, ReadingBody.of("Cash forecast", other))
        val second = "Intro\n\n# Cash forecast\n"
        assertEquals(second, ReadingBody.of("Cash forecast", second))
        val sub = "## Cash forecast\n\nText"
        assertEquals(sub, ReadingBody.of("Cash forecast", sub))
    }

    @Test
    fun anUntitledPageKeepsItsBody() {
        assertEquals("# Notes\n", ReadingBody.of("", "# Notes\n"))
    }
}
