// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.platform

/** The two native apps; [wire] is the name the server reads in `X-Liaison-Client`. */
enum class ClientPlatform(val wire: String) {
    IOS("ios"),
    ANDROID("android"),
}

/**
 * Who is calling: the platform and the app's own semantic version (iOS 2.0 reports
 * `ios/2.Y.Z`, spec S28). Both headers are version hints only: the server never
 * authorizes on them (they are trivially forged).
 */
data class ClientInfo(val platform: ClientPlatform, val appVersion: String) {
    init {
        require(SEMVER.matches(appVersion)) { "appVersion must be major.minor.patch, got \"$appVersion\"" }
    }

    /** `X-Liaison-Client`: `ios/2.0.0`. */
    val clientHeader: String get() = "${platform.wire}/$appVersion"

    /** A constant User-Agent per install (the server's lost-response rescue compares it). */
    val userAgent: String get() = "Liaison/$appVersion (${platform.wire})"

    private companion object {
        val SEMVER = Regex("^\\d+\\.\\d+\\.\\d+$")
    }
}
