// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.server

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import sh.liaison.core.platform.SecureStore

/** One server the user added (self-hosted URL; Cloud workspaces join in P2). */
@Serializable
data class SavedServer(
    val origin: String,
    /** A display name (the workspace or org name) once known. */
    val name: String? = null,
)

/** The saved servers, in the order added, and the one in use. */
@Serializable
data class ServerList(
    val servers: List<SavedServer> = emptyList(),
    val current: String? = null,
)

/**
 * The servers this device knows and which is current. A server is current only once it
 * is saved: the app never switches to a server a link merely named (S12, confirm first).
 * Removing a server does not sign it out: the caller ends its session first
 * (`SignIn.logout`), then removes it.
 *
 * [allowEmulatorHost] is the build's policy for plain http to the emulator host (debug
 * builds only, [ServerOrigin.parse]): the saved current server is read back with it, so a
 * debug build signed in to `http://10.0.2.2:<port>` reopens on that server after a cold
 * start (P8-F41). The one-argument constructor (release builds, iOS) keeps https and
 * loopback only.
 */
class ServerRegistry(private val store: SecureStore, private val allowEmulatorHost: Boolean) {
    constructor(store: SecureStore) : this(store, false)

    private val json = Json { ignoreUnknownKeys = true }
    private val list = MutableStateFlow(load())

    val state: StateFlow<ServerList> = list.asStateFlow()

    fun servers(): List<SavedServer> = list.value.servers

    fun current(): ServerOrigin? = list.value.current?.let { ServerOrigin.parse(it, allowEmulatorHost) }

    fun contains(origin: ServerOrigin): Boolean = list.value.servers.any { it.origin == origin.origin }

    /** Saves [origin] (keeping its place when already saved) and, by default, makes it current. */
    fun add(origin: ServerOrigin, name: String? = null, makeCurrent: Boolean = true): SavedServer {
        val prior = list.value
        val existing = prior.servers.firstOrNull { it.origin == origin.origin }
        val saved = SavedServer(origin.origin, name ?: existing?.name)
        val servers = if (existing == null) prior.servers + saved else prior.servers.map { if (it.origin == origin.origin) saved else it }
        write(ServerList(servers, if (makeCurrent || prior.current == null) origin.origin else prior.current))
        return saved
    }

    fun setCurrent(origin: ServerOrigin) {
        require(contains(origin)) { "Not a saved server: ${origin.origin}" }
        write(list.value.copy(current = origin.origin))
    }

    /** Forgets [origin]; when it was current, the first remaining server becomes current. */
    fun remove(origin: ServerOrigin) {
        val prior = list.value
        val servers = prior.servers.filterNot { it.origin == origin.origin }
        val current = if (prior.current == origin.origin) servers.firstOrNull()?.origin else prior.current
        write(ServerList(servers, current))
    }

    private fun write(next: ServerList) {
        store.set(KEY, json.encodeToString(ServerList.serializer(), next))
        list.value = next
    }

    private fun load(): ServerList =
        store.get(KEY)?.let { runCatching { json.decodeFromString(ServerList.serializer(), it) }.getOrNull() } ?: ServerList()

    companion object {
        const val KEY: String = "liaison.native.servers"
    }
}
