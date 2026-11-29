// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.server

/**
 * What the 1.0 (Capacitor) iOS app left on the device (S28): its saved servers and the
 * refresh token it kept per origin (`liaison.refreshToken@<origin>`). The migration that
 * moves them into [ServerRegistry] and per-server native storage lands in P2.
 */
data class Legacy10State(
    val servers: List<String>,
    val currentServer: String?,
    /** origin -> refresh token. */
    val refreshTokens: Map<String, String>,
)

/** Reads 1.0's state (iOS: the shared keychain group and Preferences); implemented in P2. */
interface Legacy10StateReader {
    /** 1.0's state, or null when there is none or it was already migrated. */
    fun read(): Legacy10State?

    /** Marks the state migrated so the next launch does not read it again. */
    fun markMigrated()
}
