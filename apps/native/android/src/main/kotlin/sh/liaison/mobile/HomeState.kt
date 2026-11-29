// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile

import sh.liaison.core.CoreInfo

/** What the first screen shows: the core version the app links (its copy is in res/values). */
data class HomeState(val coreVersion: String)

fun homeState(): HomeState = HomeState(coreVersion = CoreInfo.version())
