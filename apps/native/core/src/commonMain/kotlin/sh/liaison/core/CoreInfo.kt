// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core

/** Facts about the shared core both apps link. */
object CoreInfo {
    /** The core's version, shown by both apps so a build proves which core it carries. */
    const val VERSION: String = "0.1.0"

    fun version(): String = VERSION
}
