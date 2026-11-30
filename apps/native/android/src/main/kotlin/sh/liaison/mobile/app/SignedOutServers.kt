// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.app

import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import sh.liaison.core.platform.SecureStore
import sh.liaison.core.server.ServerOrigin

/**
 * The servers this device was signed in to and is not any more, in the order they left,
 * so You > Servers lists them as signed out (charter ui:servers, as iOS does). Origins
 * only: no account, token or row of them stays.
 */
class SignedOutServers(private val store: SecureStore, private val allowEmulatorHost: Boolean = false) {
    private val json = Json { ignoreUnknownKeys = true }

    fun servers(): List<ServerOrigin> = origins().mapNotNull { ServerOrigin.parse(it, allowEmulatorHost) }

    fun add(server: ServerOrigin) {
        val now = origins()
        if (server.origin !in now) write(now + server.origin)
    }

    fun remove(server: ServerOrigin) = write(origins() - server.origin)

    private fun origins(): List<String> =
        store.get(KEY)?.let { runCatching { json.decodeFromString(ListSerializer(String.serializer()), it) }.getOrNull() }.orEmpty()

    private fun write(origins: List<String>) = store.set(KEY, json.encodeToString(ListSerializer(String.serializer()), origins))

    companion object {
        const val KEY = "liaison.native.signedOutServers"
    }
}
