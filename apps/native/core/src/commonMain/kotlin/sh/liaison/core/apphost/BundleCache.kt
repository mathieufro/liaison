// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import kotlinx.io.buffered
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.io.readByteArray
import kotlinx.io.readString
import kotlinx.io.writeString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

/**
 * The add-ons' UI bundles on the device (4.7.2 guard, rule 6): one folder per server,
 * `<app>/<version>/ui.js`. The hash a bundle must have comes from outside the file (ACS-8): the
 * digest the add-on list declares over TLS (`uiBundleSha256`), and, for a server that declares
 * none, the SHA-256 recorded at fetch in the cache's index (never a file beside the bundle).
 * Every read checks it; a mismatch is deleted and fetched again, and a fetch whose bytes do not
 * match the declared digest is refused and never cached. A new version of an app drops its
 * older ones; least recently used bundles go past [maxBytes]; a server's folder goes at
 * sign-out and server switch ([purge]).
 *
 * [fetch] gets the bundle by its token URL (no bearer, no marker: the token is the grant).
 */
class BundleCache(
    private val serverDir: Path,
    private val fetch: suspend (url: String) -> ByteArray,
    private val clock: () -> Long,
    private val maxBytes: Long = DEFAULT_MAX_BYTES,
    private val hash: (ByteArray) -> ByteArray = ::bundleSha256,
) {
    private val fs = SystemFileSystem
    private val indexFile = Path(serverDir, INDEX)

    /**
     * The bundle's source: from the cache when its hash holds, else fetched from [url] and
     * cached. [expectedSha256] is the add-on list's digest (hex), or null when the server
     * declares none.
     */
    suspend fun source(app: String, version: String, url: String, expectedSha256: String? = null): String {
        require(SEGMENT.matches(app) && SEGMENT.matches(version)) { "bundle cache: bad app or version" }
        val declared = expectedSha256?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
        val key = "$app/$version"
        val dir = Path(Path(serverDir, app), version)
        val file = Path(dir, BUNDLE)
        dropOtherVersions(app, version)
        val recorded = readIndex()[key]?.hash
        val expected = declared ?: recorded
        if (fs.exists(file)) {
            val bytes = fs.source(file).buffered().use { it.readByteArray() }
            if (expected != null && hex(hash(bytes)) == expected) {
                touch(key, bytes.size.toLong(), expected)
                return bytes.decodeToString()
            }
            // Changed on disk since it was written (or not what the server declares): never run.
            forget(key)
        }
        val bytes = fetch(url)
        val digest = hex(hash(bytes))
        if (declared != null && digest != declared) throw FrameCallException("bundle: not the bundle the server declared")
        fs.createDirectories(dir)
        fs.sink(file).buffered().use { it.write(bytes) }
        touch(key, bytes.size.toLong(), digest)
        evict(keep = key)
        return bytes.decodeToString()
    }

    /** Every bundle of this server gone (sign-out, server switch). */
    fun purge() {
        if (fs.exists(serverDir)) deleteDir(serverDir)
    }

    /** The cached entries (`app/version`) and their sizes, most recently used last. */
    fun entries(): List<Pair<String, Long>> = readIndex().entries.sortedBy { it.value.used }.map { it.key to it.value.size }

    private class Entry(val used: Long, val size: Long, val hash: String?)

    private fun touch(key: String, size: Long, hash: String) {
        val index = readIndex()
        index[key] = Entry(clock(), size, hash)
        writeIndex(index)
    }

    private fun forget(key: String) {
        val (app, version) = key.split('/', limit = 2)
        deleteDir(Path(Path(serverDir, app), version))
        val index = readIndex()
        if (index.remove(key) != null) writeIndex(index)
    }

    /** A new version of [app] replaces the ones before it (never two versions on disk). */
    private fun dropOtherVersions(app: String, version: String) {
        val appDir = Path(serverDir, app)
        val index = readIndex()
        val stale = index.keys.filter { it.startsWith("$app/") && it != "$app/$version" }
        stale.forEach { index.remove(it) }
        if (fs.metadataOrNull(appDir)?.isDirectory == true) {
            fs.list(appDir).filter { it.name != version }.forEach(::deleteDir)
        }
        if (stale.isNotEmpty()) writeIndex(index)
    }

    private fun evict(keep: String) {
        val index = readIndex()
        var total = index.values.sumOf { it.size }
        for ((key, _) in index.entries.sortedBy { it.value.used }.toList()) {
            if (total <= maxBytes) break
            if (key == keep) continue
            val (app, version) = key.split('/', limit = 2)
            deleteDir(Path(Path(serverDir, app), version))
            total -= index.remove(key)?.size ?: 0
        }
        writeIndex(index)
    }

    private fun readIndex(): MutableMap<String, Entry> {
        if (!fs.exists(indexFile)) return mutableMapOf()
        val text = runCatching { fs.source(indexFile).buffered().use { it.readString() } }.getOrNull() ?: return mutableMapOf()
        val obj = runCatching { FrameProtocol.json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return mutableMapOf()
        val out = mutableMapOf<String, Entry>()
        for ((key, value) in obj) {
            val entry = value as? JsonObject ?: continue
            val used = (entry["u"] as? JsonPrimitive)?.longOrNull ?: continue
            val size = (entry["s"] as? JsonPrimitive)?.longOrNull ?: continue
            val hash = (entry["h"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            out[key] = Entry(used, size, hash)
        }
        return out
    }

    private fun writeIndex(index: Map<String, Entry>) {
        fs.createDirectories(serverDir)
        val json = buildJsonObject {
            for ((key, value) in index) {
                put(key, buildJsonObject { put("u", value.used); put("s", value.size); value.hash?.let { put("h", it) } })
            }
        }
        fs.sink(indexFile).buffered().use { it.writeString(json.toString()) }
    }

    private fun deleteDir(path: Path) = deleteTree(path)

    companion object {
        const val DEFAULT_MAX_BYTES: Long = 50L * 1024 * 1024
        private const val BUNDLE = "ui.js"
        private const val INDEX = "index.json"
        private val SEGMENT = Regex("^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$")

        /** How much life a bundle token must have left to be used as is (web `TOKEN_MARGIN_MS`). */
        const val TOKEN_MARGIN_MS: Long = 5 * 60_000

        /**
         * Whether the URL's bundle token (`?t=`, a JWT the add-on list issued) expires within
         * [TOKEN_MARGIN_MS]: then the list is read again for a fresh URL. Read only to decide
         * that; the server verifies the token. A URL without a token never does.
         */
        @OptIn(ExperimentalEncodingApi::class)
        fun tokenExpiresSoon(url: String, nowMs: Long): Boolean {
            val query = url.substringAfter('?', "").substringBefore('#')
            val token = query.split('&').firstOrNull { it.startsWith("t=") }?.removePrefix("t=") ?: return false
            val payload = token.split('.').getOrNull(1) ?: return true
            val text = runCatching {
                Base64.UrlSafe.withPadding(Base64.PaddingOption.ABSENT_OPTIONAL).decode(payload).decodeToString()
            }.getOrNull() ?: return true
            val exp = runCatching {
                ((FrameProtocol.json.parseToJsonElement(text) as JsonObject)["exp"] as JsonPrimitive).longOrNull
            }.getOrNull() ?: return true
            return exp * 1000 - nowMs < TOKEN_MARGIN_MS
        }

        /** A server's own folder name under the cache root: a digest of its origin. */
        fun serverFolder(origin: String): String = hex(bundleSha256(origin.trimEnd('/').lowercase().encodeToByteArray())).take(32)

        /** The folder of [origin]'s bundles under [root] (the platform's cache root for add-on bundles). */
        fun serverDir(root: String, origin: String): Path = Path(Path(root), serverFolder(origin))

        /** Sign-out of [origin]: its bundles go. */
        fun purgeServer(root: String, origin: String) = deleteTree(serverDir(root, origin))

        /** Server switch: every server's bundles go but [origin]'s (null: all of them). */
        fun keepOnly(root: String, origin: String?) {
            val dir = Path(root)
            if (SystemFileSystem.metadataOrNull(dir)?.isDirectory != true) return
            val keep = origin?.let(::serverFolder)
            SystemFileSystem.list(dir).filter { it.name != keep }.forEach(::deleteTree)
        }

        fun hex(bytes: ByteArray): String = bytes.joinToString("") { (it.toInt() and 0xFF).toString(16).padStart(2, '0') }
    }
}

/** SHA-256 through the core's platform digest (auth/Pkce). */
fun bundleSha256(bytes: ByteArray): ByteArray = sh.liaison.core.auth.sha256(bytes)

/** Deletes [path] and everything under it (no error when it is not there). */
internal fun deleteTree(path: Path) {
    val fs = SystemFileSystem
    if (!fs.exists(path)) return
    if (fs.metadataOrNull(path)?.isDirectory == true) fs.list(path).forEach(::deleteTree)
    fs.delete(path, mustExist = false)
}
