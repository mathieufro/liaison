// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.mail

import android.app.Activity
import android.util.Base64
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import java.security.SecureRandom
import org.json.JSONArray
import org.json.JSONObject
import sh.liaison.core.mailbox.crypto.MailboxBytes
import sh.liaison.core.mailbox.crypto.WrapBlobPayload

/**
 * The mailbox passkey on Android: Credential Manager's WebAuthn assertion with the
 * PRF extension, the web's `evaluatePrfSecret` (passkey-ceremony.ts). The wrap's
 * own credential id is the only one allowed and its own salt is the PRF input, so
 * the authenticator answers the same secret it gave the web. User verification is
 * required, as on the web.
 *
 * The relying party is the server's host: the passkey the web registered there.
 * The app may use it once the server's `assetlinks.json` names the app with
 * `get_login_creds`.
 *
 * Returns the PRF output in base64 (the shape the session takes), or throws: the
 * caller words that as "the passkey prompt was cancelled or did not answer".
 */
class MailboxPasskey(private val activity: Activity, private val rpId: String) {
    private fun b64url(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

    private fun fromB64url(value: String): ByteArray = Base64.decode(value, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

    /** The request JSON (WebAuthn `PublicKeyCredentialRequestOptions`, base64url binaries). */
    fun requestJson(credentialId: ByteArray, salt: ByteArray): String {
        val challenge = ByteArray(32).also(SecureRandom()::nextBytes)
        return JSONObject()
            .put("challenge", b64url(challenge))
            .put("rpId", rpId)
            .put("allowCredentials", JSONArray().put(JSONObject().put("type", "public-key").put("id", b64url(credentialId))))
            .put("userVerification", "required")
            .put("extensions", JSONObject().put("prf", JSONObject().put("eval", JSONObject().put("first", b64url(salt)))))
            .toString()
    }

    suspend fun prfSecret(blob: WrapBlobPayload): String {
        val params = blob.kdfParams ?: error("this passkey wrap is incomplete")
        val salt = MailboxBytes.fromBase64(params.salt ?: error("this passkey wrap is incomplete"))
        val credentialId = MailboxBytes.fromBase64(params.credentialId ?: error("this passkey wrap is incomplete"))
        val option = GetPublicKeyCredentialOption(requestJson(credentialId, salt))
        val result = CredentialManager.create(activity).getCredential(activity, GetCredentialRequest(listOf(option)))
        val credential = result.credential as? PublicKeyCredential ?: error("not a passkey")
        return prfOf(credential.authenticationResponseJson)
    }

    /** `clientExtensionResults.prf.results.first` of the assertion, base64 (standard) for the session. */
    fun prfOf(responseJson: String): String {
        val first = JSONObject(responseJson)
            .optJSONObject("clientExtensionResults")
            ?.optJSONObject("prf")
            ?.optJSONObject("results")
            ?.optString("first")
            ?.takeIf { it.isNotEmpty() }
            ?: error("this authenticator returned no PRF output")
        val bytes = fromB64url(first)
        try {
            return MailboxBytes.toBase64(bytes)
        } finally {
            bytes.fill(0)
        }
    }
}
