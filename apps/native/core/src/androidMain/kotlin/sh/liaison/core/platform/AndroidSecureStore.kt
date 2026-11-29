// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.platform

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import java.io.File
import java.security.KeyStore
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking

/**
 * The Android [SecureStore] (spec S11): each value is sealed with AES-256-GCM under a
 * non-exportable AndroidKeyStore key (StrongBox when the device has one) and kept in a
 * DataStore file under `noBackupFilesDir`, which Auto Backup and device transfer skip;
 * the key never leaves the device either, so a copied file opens nowhere else. Not
 * `androidx.security:security-crypto` (deprecated).
 *
 * The key name is the GCM additional data, so a sealed value moved to another key does
 * not open. Create ONE instance per process (DataStore allows a single owner per file)
 * and call it off the main thread: reads and writes block until the file is durable.
 */
class AndroidSecureStore(context: Context, fileName: String = "liaison_secure") : SecureStore {
    private val dataStore: DataStore<Preferences> =
        PreferenceDataStoreFactory.create(
            produceFile = { File(context.applicationContext.noBackupFilesDir, "$fileName.preferences_pb") },
        )

    override fun get(key: String): String? {
        val sealed = runBlocking { dataStore.data.first()[stringPreferencesKey(key)] } ?: return null
        return runCatching { open(key, sealed) }.getOrNull()
    }

    override fun set(key: String, value: String) {
        val sealed = seal(key, value)
        runBlocking { dataStore.edit { it[stringPreferencesKey(key)] = sealed } }
    }

    override fun remove(key: String) {
        runBlocking { dataStore.edit { it.remove(stringPreferencesKey(key)) } }
    }

    private fun seal(key: String, value: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        cipher.updateAAD(key.encodeToByteArray())
        val body = cipher.doFinal(value.encodeToByteArray())
        return Base64.getEncoder().encodeToString(cipher.iv + body)
    }

    private fun open(key: String, sealed: String): String {
        val bytes = Base64.getDecoder().decode(sealed)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(TAG_BITS, bytes, 0, IV_BYTES))
        cipher.updateAAD(key.encodeToByteArray())
        return cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES).decodeToString()
    }

    /**
     * Get-or-generate under one lock (P1C-10): two first writes on two threads (two
     * servers' sessions, the push registrar) would each generate the alias, the second
     * replacing the first, and a value sealed with the first key would never open again.
     */
    @Synchronized
    private fun secretKey(): SecretKey {
        val keyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (keyStore.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        return try {
            generateKey(strongBox = true)
        } catch (_: StrongBoxUnavailableException) {
            generateKey(strongBox = false)
        }
    }

    private fun generateKey(strongBox: Boolean): SecretKey {
        val spec =
            KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setIsStrongBoxBacked(strongBox)
                .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).run {
            init(spec)
            generateKey()
        }
    }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val KEY_ALIAS = "sh.liaison.core.secure-store"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val IV_BYTES = 12
        const val TAG_BITS = 128
    }
}
