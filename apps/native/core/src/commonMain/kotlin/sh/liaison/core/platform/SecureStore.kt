// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.platform

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update

/**
 * The platform's secret store, one string per key (spec S11). iOS: the Keychain,
 * implemented in Swift and injected (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`,
 * an access group the notification extension does not share). Android:
 * [AndroidSecureStore][sh.liaison.core.platform] in androidMain (an AndroidKeyStore
 * AES-GCM key wrapping a DataStore file kept out of backups).
 *
 * Calls may block briefly (disk, Keychain): the core calls them off the main thread.
 * A write returns only once the value is durable: a rotated refresh token that is
 * lost signs the user out.
 */
interface SecureStore {
    fun get(key: String): String?

    fun set(key: String, value: String)

    fun remove(key: String)
}

/** A [SecureStore] in memory: tests, previews, and nothing that ships. */
class InMemorySecureStore : SecureStore {
    private val values = MutableStateFlow<Map<String, String>>(emptyMap())

    override fun get(key: String): String? = values.value[key]

    override fun set(key: String, value: String) {
        values.update { it + (key to value) }
    }

    override fun remove(key: String) {
        values.update { it - key }
    }

    /** Every key currently held (tests). */
    fun keys(): Set<String> = values.value.keys
}
