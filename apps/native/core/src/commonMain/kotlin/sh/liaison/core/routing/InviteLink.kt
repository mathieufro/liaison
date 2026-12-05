// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.routing

import sh.liaison.core.server.ServerOrigin

/**
 * An invitation link typed or pasted into the app's server field (S13a, the self-hosted way in:
 * "pasting the link into the app"): `<server>/register?token=<token>`, exactly as the invitation
 * email carries it. The app opens [joinPage] (the server's own join page) in the browser and
 * waits on that server's sign-in, where the new member signs in once the account exists.
 * Anything else (another path, a second parameter, a fragment) is not an invitation and the
 * field treats it as a plain address.
 */
data class InviteLink(val server: ServerOrigin, val token: String) {
    /** The server's join page for this invitation. */
    val joinPage: String get() = "${server.origin}$PATH$token"

    companion object {
        private const val PATH = "/register?token="

        /** An invite token: base64url, as the server's `generateToken` issues it. */
        internal val TOKEN = Regex("^[A-Za-z0-9_-]{16,256}$")

        fun parse(input: String, allowEmulatorHost: Boolean = false): InviteLink? {
            val text = input.trim()
            val at = text.indexOf(PATH)
            if (at <= 0) return null
            val server = ServerOrigin.parse(text.substring(0, at), allowEmulatorHost) ?: return null
            val token = text.substring(at + PATH.length)
            return if (TOKEN.matches(token)) InviteLink(server, token) else null
        }
    }
}
