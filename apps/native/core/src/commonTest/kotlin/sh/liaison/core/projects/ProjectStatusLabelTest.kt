// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class ProjectStatusLabelTest {
    @Test
    fun seededColumnsReadThroughTheCatalogAndNamedOnesAreTidied() {
        assertEquals("projects.statusDefault.in_progress", ProjectStatusLabel.catalogKey("in_progress"))
        assertEquals("projects.statusDefault.cancelled", ProjectStatusLabel.catalogKey("cancelled"))
        assertNull(ProjectStatusLabel.catalogKey("Qualified"))
        assertEquals("Needs review", ProjectStatusLabel.tidy("needs_review"))
        assertEquals("Won", ProjectStatusLabel.tidy("Won"))
    }
}
