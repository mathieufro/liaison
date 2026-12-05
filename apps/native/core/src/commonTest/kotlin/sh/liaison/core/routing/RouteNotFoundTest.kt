// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.routing

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** gate:route-not-found: what both apps call a path no page answers. */
class RouteNotFoundTest {
    @Test
    fun aPathOfAnAppThatIsNotInstalledIsNotFound() {
        assertTrue(RouteNotFound.isUnknown("/boxtal/shipments", installedApps = listOf("stripe")))
        assertTrue(RouteNotFound.isUnknown("/no-such-page", installedApps = emptyList()))
    }

    @Test
    fun anInstalledAppsOrTheKernelsPathIsFound() {
        assertFalse(RouteNotFound.isUnknown("/boxtal/shipments?x=1", installedApps = listOf("boxtal")))
        assertFalse(RouteNotFound.isUnknown("/settings/billing", installedApps = emptyList()))
        assertFalse(RouteNotFound.isUnknown("/tickets/42", installedApps = emptyList()))
        assertFalse(RouteNotFound.isUnknown("/", installedApps = emptyList()))
        assertFalse(RouteNotFound.isUnknown("", installedApps = emptyList()))
        assertFalse(RouteNotFound.isUnknown("/?route=attention/x", installedApps = emptyList()))
    }

    @Test
    fun withoutADirectoryNothingIsCalledNotFound() {
        assertFalse(RouteNotFound.isUnknownHere("/boxtal/x", directory = null))
        assertTrue(RouteNotFound.isUnknownHere("/boxtal/x", directory = sh.liaison.core.apphost.AddOnDirectory(emptyList())))
    }
}
