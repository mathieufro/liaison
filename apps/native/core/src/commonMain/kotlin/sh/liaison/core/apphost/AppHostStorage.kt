// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import kotlinx.io.buffered
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.io.readString
import kotlinx.io.writeString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject

/**
 * An add-on's own small store on this device (host API 1.6 `storage.{get,set,remove,keys}`),
 * port of the web's framework/app-storage.ts: one JSON object of strings per server, org,
 * person and app, at most [MAX_BYTES], keys of 1 to 200 letters, digits or `. _ : / -`.
 *
 * Files live under `<root>/<server folder>/<org>/<person>/<app>.json`: [purgeServer] at
 * sign-out and [keepOnly] at a server switch remove them with the server's other data, as the
 * web clears every app's store at sign-out or on another server.
 */
class AppHostStorage(
    private val root: String,
    private val serverOrigin: String,
    private val orgId: String,
    private val userId: String,
) {
    private val fs = SystemFileSystem

    fun get(app: String, key: String): String? {
        checkKey(key)
        return read(app)[key]
    }

    fun set(app: String, key: String, value: String) {
        checkKey(key)
        write(app, read(app) + (key to value))
    }

    fun remove(app: String, key: String) {
        checkKey(key)
        val data = read(app)
        if (key !in data) return
        write(app, data - key)
    }

    fun keys(app: String): List<String> = read(app).keys.sorted()

    private fun file(app: String): Path {
        if (!SEGMENT.matches(app) || !SEGMENT.matches(orgId) || !SEGMENT.matches(userId)) {
            throw FrameCallException("storage: not available here")
        }
        return Path(Path(Path(serverDir(root, serverOrigin), orgId), userId), "$app.json")
    }

    private fun read(app: String): Map<String, String> {
        val file = file(app)
        if (!fs.exists(file)) return emptyMap()
        val text = runCatching { fs.source(file).buffered().use { it.readString() } }.getOrNull() ?: return emptyMap()
        val obj = runCatching { FrameProtocol.json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return emptyMap()
        return obj.entries.mapNotNull { (k, v) -> (v as? JsonPrimitive)?.takeIf { it.isString }?.let { k to it.content } }.toMap()
    }

    private fun write(app: String, data: Map<String, String>) {
        val file = file(app)
        if (data.isEmpty()) {
            fs.delete(file, mustExist = false)
            return
        }
        val text = buildJsonObject { for ((k, v) in data) put(k, JsonPrimitive(v)) }.toString()
        // The web measures the JSON text in UTF-16 units; the same count here.
        if (text.length > MAX_BYTES) throw FrameCallException("storage: this app's store is full (${MAX_BYTES / 1024} KB)")
        file.parent?.let { fs.createDirectories(it) }
        fs.sink(file).buffered().use { it.writeString(text) }
    }

    private fun checkKey(key: String) {
        if (!KEY.matches(key)) throw FrameCallException("storage: a key of 1 to 200 letters, digits or . _ : / - is required")
    }

    companion object {
        /** web `APP_STORAGE_MAX_BYTES`. */
        const val MAX_BYTES: Int = 256 * 1024

        /** web `KEY` (`\w` is ASCII letters, digits and `_`). */
        private val KEY = Regex("^[A-Za-z0-9_.:/-]{1,200}$")
        private val SEGMENT = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")

        fun serverDir(root: String, origin: String): Path = Path(Path(root), BundleCache.serverFolder(origin))

        /** Sign-out of [origin]: every app's store of that server goes. */
        fun purgeServer(root: String, origin: String) = deleteTree(serverDir(root, origin))

        /** Server switch: every server's stores go but [origin]'s (null: all of them). */
        fun keepOnly(root: String, origin: String?) = BundleCache.keepOnly(root, origin)
    }
}
