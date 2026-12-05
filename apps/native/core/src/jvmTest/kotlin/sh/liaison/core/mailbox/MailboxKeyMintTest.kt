// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox

import java.io.File
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.mail.MailboxPasswordCheck
import sh.liaison.core.mail.MailboxPasswordProblem
import sh.liaison.core.mailbox.crypto.AttestedIdentity
import sh.liaison.core.mailbox.crypto.JcaMailboxCrypto
import sh.liaison.core.mailbox.crypto.KeyringEntryPayload
import sh.liaison.core.mailbox.crypto.MailboxAad
import sh.liaison.core.mailbox.crypto.MailboxBlob
import sh.liaison.core.mailbox.crypto.MailboxBytes
import sh.liaison.core.mailbox.crypto.MailboxCryptoException
import sh.liaison.core.mailbox.crypto.MailboxDer
import sh.liaison.core.mailbox.crypto.MailboxErrorCode
import sh.liaison.core.mailbox.crypto.MailboxKeyMint
import sh.liaison.core.mailbox.crypto.MailboxProtocol
import sh.liaison.core.mailbox.crypto.MailboxSession
import sh.liaison.core.mailbox.crypto.MailboxUnlockMethod
import sh.liaison.core.mailbox.crypto.MailboxUnlockRequest
import sh.liaison.core.mailbox.crypto.MintWrapRequest
import sh.liaison.core.mailbox.crypto.MintedWrap
import sh.liaison.core.mailbox.crypto.WrapBlobPayload
import sh.liaison.core.mailbox.crypto.WrapKdfParamsPayload

/**
 * What a phone WRITES when it sets a mailbox up or adds an unlock method, held to
 * the web in both directions:
 *
 *  - web to native: every deterministic step re-run on the web vectors' own inputs
 *    gives the web's bytes (the PKCS#8 and SPKI framings, the keyring wraps under
 *    the web's IVs, the password and passkey wraps under the web's salts, the
 *    Ed25519 attestation);
 *  - native to web: a setup made here with fresh platform keys is written to
 *    `mailbox-native-enrollment.json`, which the WEB code opens in
 *    apps/web/src/modules/mailbox/native-enrollment-vectors.test.ts (and which
 *    every run re-opens here).
 */
class MailboxKeyMintTest {
    private val json = Json { ignoreUnknownKeys = true; prettyPrint = true }
    private val v: JsonObject by lazy { json.parseToJsonElement(File(System.getProperty("liaison.mailboxVectors")).readText()).jsonObject }
    private val crypto = JcaMailboxCrypto()
    private val mint = MailboxKeyMint(crypto)
    private val userId get() = v["userId"]!!.jsonPrimitive.content
    private val accountKey get() = MailboxBytes.fromBase64(v["accountKey"]!!.jsonPrimitive.content)
    private val keyring: List<KeyringEntryPayload> by lazy { json.decodeFromJsonElement(v["keyring"]!!) }
    private fun wrap(name: String): WrapBlobPayload = json.decodeFromJsonElement(v["wraps"]!!.jsonObject[name]!!)

    /** The web's exported PKCS#8 of one keyring half, opened under the vectors' Account Key. */
    private fun webPkcs8(entry: KeyringEntryPayload, part: String): ByteArray {
        val header = MailboxBlob.header(MailboxBlob.ENC_VERSION, entry.keyId)
        val (wrapped, iv) = if (part == "ecdh") entry.wrappedEcdhPrivate to entry.ecdhWrapIv else entry.wrappedSignPrivate to entry.signWrapIv
        return assertNotNull(
            crypto.aesGcmDecrypt(
                accountKey, MailboxBytes.fromBase64(iv), MailboxBlob.aad(header, MailboxAad.keyringWrap(userId, entry.keyId, part)),
                MailboxBytes.fromBase64(wrapped),
            ),
        )
    }

    @Test
    fun theKeyFramingsAreWebCryptosExports() {
        val entry = keyring.single()
        val ecdh = webPkcs8(entry, "ecdh")
        assertEquals(138, ecdh.size)
        val d = ecdh.copyOfRange(36, 68)
        val xy = ecdh.copyOfRange(74, 138)
        assertContentEquals(ecdh, MailboxDer.p256Pkcs8(d, xy), "P-256 PKCS#8 as WebCrypto exports it")
        assertContentEquals(MailboxBytes.fromBase64(entry.ecdhSpki), MailboxDer.p256Spki(xy), "P-256 SPKI")
        val sign = webPkcs8(entry, "sign")
        val seed = assertNotNull(MailboxDer.ed25519Seed(sign))
        assertContentEquals(sign, MailboxDer.ed25519Pkcs8(seed), "Ed25519 PKCS#8")
        assertContentEquals(MailboxBytes.fromBase64(entry.signSpki), MailboxDer.ed25519Spki(crypto.ed25519PublicKey(seed)), "Ed25519 public of the seed")
    }

    @Test
    fun theKeyringWrapsAreTheWebsBytes() {
        val entry = keyring.single()
        val ecdh = webPkcs8(entry, "ecdh")
        val seed = MailboxDer.ed25519Seed(webPkcs8(entry, "sign"))!!
        val native = mint.wrapIdentity(
            accountKey, userId, entry.keyId, entry.status, ecdh, MailboxBytes.fromBase64(entry.ecdhSpki), seed,
            MailboxBytes.fromBase64(entry.signSpki), MailboxBytes.fromBase64(entry.ecdhWrapIv), MailboxBytes.fromBase64(entry.signWrapIv),
        )
        assertEquals(entry, native)
    }

    @Test
    fun thePasswordAndPasskeyWrapsAreTheWebsBytes() {
        val web = wrap("passphrase")
        val salt = MailboxBytes.fromBase64(web.kdfParams!!.salt!!)
        val native = mint.wrapWithPassphrase(accountKey, v["passphrase"]!!.jsonPrimitive.content, salt, userId)
        assertEquals(web.wrappedAccountKey, native.wrappedAccountKey)
        assertEquals(WrapKdfParamsPayload(salt = web.kdfParams!!.salt, kdf = "pbkdf2-sha256", iterations = 600_000), native.kdfParams)
        assertEquals(web.kdfParams, native.kdfParams, "the row's KDF parameters: same KDF, same 600 000 iterations")

        val passkey = wrap("passkey")
        val prf = MailboxBytes.fromBase64(v["prfSecret"]!!.jsonPrimitive.content)
        val credentialId = MailboxBytes.fromBase64(v["credentialId"]!!.jsonPrimitive.content)
        val minted = mint.provenPasskeyWrap(accountKey, prf, MailboxBytes.fromBase64(passkey.kdfParams!!.salt!!), userId, credentialId)
        assertEquals(passkey.wrappedAccountKey, minted.wrappedAccountKey)
        assertEquals(passkey.kdfParams!!.salt, minted.kdfParams.salt)
        assertEquals(passkey.kdfParams!!.credentialId, minted.kdfParams.credentialId)
    }

    @Test
    fun theAttestationIsTheWebsSignature() {
        val entry = keyring.single()
        val seed = MailboxDer.ed25519Seed(webPkcs8(entry, "sign"))!!
        val identities = listOf(AttestedIdentity(entry.keyId, entry.status, MailboxBytes.fromBase64(entry.ecdhSpki), MailboxBytes.fromBase64(entry.signSpki)))
        val signature = mint.signKeyringAttestation(seed, userId, identities)
        assertEquals(v["attestation"]!!.jsonObject["signature"]!!.jsonPrimitive.content, MailboxBytes.toBase64(signature))
    }

    @Test
    fun freshKeysWrapAttestAndAgree() {
        val key = mint.generateAccountKey()
        val a = mint.generateIdentity(key, userId, 1)
        val b = mint.generateIdentity(key, userId, 2)
        val protocol = MailboxProtocol(crypto)
        val reopened = protocol.unwrapIdentity(key, userId, a.entry)
        assertContentEquals(a.identity.signSeed, reopened.signSeed)
        // ECDH both ways gives one secret: each private half belongs to its public half.
        val ab = crypto.p256Agree(a.identity.ecdhPkcs8, MailboxDer.p256PublicXy(MailboxBytes.fromBase64(b.entry.ecdhSpki))!!)
        val ba = crypto.p256Agree(b.identity.ecdhPkcs8, MailboxDer.p256PublicXy(MailboxBytes.fromBase64(a.entry.ecdhSpki))!!)
        assertContentEquals(assertNotNull(ab), ba)
        val identities = listOf(AttestedIdentity(1, "active", MailboxBytes.fromBase64(a.entry.ecdhSpki), MailboxBytes.fromBase64(a.entry.signSpki)))
        val signature = mint.signKeyringAttestation(a.identity.signSeed, userId, identities)
        assertTrue(protocol.verifyKeyringAttestation(MailboxBytes.fromBase64(a.entry.signSpki), userId, identities, signature))
        // A wrong Account Key does not open it.
        assertFailsWith<Exception> { protocol.unwrapIdentity(ByteArray(32), userId, a.entry) }
        assertFailsWith<Exception> { protocol.unwrapIdentity(key, "someone-else", a.entry) }
    }

    @Test
    fun aSessionMintsOnlyInsideItsWindow() = runBlocking {
        val session = MailboxSession(crypto, Dispatchers.Unconfined)
        val request = MailboxUnlockRequest(userId, MailboxUnlockMethod.PASSPHRASE, v["passphrase"]!!.jsonPrimitive.content, wrap("passphrase"), keyring)
        assertEquals(MailboxErrorCode.MAILBOX_LOCKED, assertFailsWith<MailboxCryptoException> { session.mintWrap(MintWrapRequest.Passphrase("x")) }.code)
        session.unlock(request)
        assertEquals(MailboxErrorCode.MAILBOX_LOCKED, assertFailsWith<MailboxCryptoException> { session.mintWrap(MintWrapRequest.Passphrase("x")) }.code, "a plain unlock cannot mint")
        session.unlock(request, mintWraps = true)
        val minted = session.mintWrap(MintWrapRequest.Passphrase("a brand new mailbox password"))
        assertEquals(16, MailboxBytes.fromBase64(minted.kdfParams.salt!!).size)
        // The new row opens the same mailbox.
        val reopened = MailboxSession(crypto, Dispatchers.Unconfined)
        reopened.unlock(MailboxUnlockRequest(userId, MailboxUnlockMethod.PASSPHRASE, "a brand new mailbox password", blob(minted), keyring))
        assertTrue(reopened.isUnlocked())
        // A passkey output that does not reproduce is refused, a good one is minted.
        val prf = v["prfSecret"]!!.jsonPrimitive.content
        val passkey = session.mintWrap(MintWrapRequest.PasskeyPrf(prf, v["credentialId"]!!.jsonPrimitive.content, MailboxBytes.toBase64(ByteArray(32) { 7 })))
        val byPasskey = MailboxSession(crypto, Dispatchers.Unconfined)
        byPasskey.unlock(MailboxUnlockRequest(userId, MailboxUnlockMethod.PASSKEY_PRF, prf, blob(passkey), keyring))
        assertTrue(byPasskey.isUnlocked())
        session.endMinting()
        assertEquals(MailboxErrorCode.MAILBOX_LOCKED, assertFailsWith<MailboxCryptoException> { session.mintWrap(MintWrapRequest.Passphrase("x")) }.code)
        session.unlock(request, mintWraps = true)
        session.lock()
        assertEquals(MailboxErrorCode.MAILBOX_LOCKED, assertFailsWith<MailboxCryptoException> { session.mintWrap(MintWrapRequest.Passphrase("x")) }.code, "a lock ends the window")
    }

    @Test
    fun aPasskeyWrapThatDoesNotReproduceIsRefused() {
        val broken = object : sh.liaison.core.mailbox.crypto.MailboxCrypto by crypto {
            override fun aesKeyUnwrap(kek: ByteArray, wrapped: ByteArray): ByteArray? = ByteArray(32)
        }
        val e = assertFailsWith<MailboxCryptoException> {
            MailboxKeyMint(broken).provenPasskeyWrap(accountKey, ByteArray(32) { 1 }, ByteArray(32), userId, ByteArray(16))
        }
        assertEquals(MailboxErrorCode.MAILBOX_DEVICE_PRF_MISMATCH, e.code)
    }

    @Test
    fun theNewPasswordFloorIsTheWebs() {
        assertEquals(MailboxPasswordProblem.EMPTY, MailboxPasswordCheck.check(crypto, ""))
        assertEquals(MailboxPasswordProblem.TOO_SHORT, MailboxPasswordCheck.check(crypto, "short one"))
        assertEquals(MailboxPasswordProblem.TOO_COMMON, MailboxPasswordCheck.check(crypto, "Password-1234!"))
        assertEquals(MailboxPasswordProblem.TOO_COMMON, MailboxPasswordCheck.check(crypto, "abcabcabcabcabc"))
        assertEquals(MailboxPasswordProblem.TOO_COMMON, MailboxPasswordCheck.check(crypto, "aaaabbbbaaaabbbb"))
        assertNull(MailboxPasswordCheck.check(crypto, "correct horse field batterie 7"))
        // An emoji is neither letter nor digit, as `[^\p{L}\p{N}]` on the web.
        assertEquals(MailboxPasswordProblem.TOO_COMMON, MailboxPasswordCheck.check(crypto, "password1234\uD83D\uDE42"))
        // NFKC first: the ligature counts as two letters, as in the browser.
        assertNull(MailboxPasswordCheck.check(crypto, v["passphrase"]!!.jsonPrimitive.content))
    }

    private fun blob(minted: MintedWrap) = WrapBlobPayload("new", minted.wrapType, minted.wrappedAccountKey, minted.kdfParams)

    /** The setup a phone makes, as the web code reads it (see the class comment). */
    @Serializable
    private data class NativeEnrollment(
        val format: Int,
        val note: String,
        val userId: String,
        val passphrase: String,
        val prfSecret: String,
        val credentialId: String,
        val keyring: List<KeyringEntryPayload>,
        val attestation: String,
        val wraps: Map<String, MintedWrap>,
    )

    @Test
    fun aNativeSetupForTheWebToOpen() {
        val file = File(System.getProperty("liaison.nativeEnrollment"))
        if (System.getProperty("liaison.writeNativeEnrollment") == "1" || !file.exists()) {
            val nativeUser = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
            val key = mint.generateAccountKey()
            val generated = mint.generateIdentity(key, nativeUser, 1)
            val entry = generated.entry
            val passphrase = "native ﬁeld password 2026"
            val prf = crypto.randomBytes(32)
            val credentialId = crypto.randomBytes(20)
            val identities = listOf(AttestedIdentity(1, "active", MailboxBytes.fromBase64(entry.ecdhSpki), MailboxBytes.fromBase64(entry.signSpki)))
            val enrollment = NativeEnrollment(
                format = 1,
                note = "Written by MailboxKeyMintTest (JcaMailboxCrypto, fresh platform keys) with -Pliaison.writeNativeEnrollment; " +
                    "opened by the web code in apps/web/src/modules/mailbox/native-enrollment-vectors.test.ts. Test keys only.",
                userId = nativeUser,
                passphrase = passphrase,
                prfSecret = MailboxBytes.toBase64(prf),
                credentialId = MailboxBytes.toBase64(credentialId),
                keyring = listOf(entry),
                attestation = MailboxBytes.toBase64(mint.signKeyringAttestation(generated.identity.signSeed, nativeUser, identities)),
                wraps = mapOf(
                    "passphrase" to mint.wrapWithPassphrase(key, passphrase, crypto.randomBytes(MailboxKeyMint.PASSPHRASE_SALT_BYTES), nativeUser),
                    "passkey" to mint.provenPasskeyWrap(key, prf, crypto.randomBytes(MailboxKeyMint.PASSKEY_SALT_BYTES), nativeUser, credentialId),
                ),
            )
            file.writeText(json.encodeToString(NativeEnrollment.serializer(), enrollment) + "\n")
        }
        // Every run: the committed native setup still opens with the native code.
        val e = json.decodeFromString(NativeEnrollment.serializer(), file.readText())
        val session = MailboxSession(crypto, Dispatchers.Unconfined)
        runBlocking {
            session.unlock(MailboxUnlockRequest(e.userId, MailboxUnlockMethod.PASSPHRASE, e.passphrase, blob(e.wraps.getValue("passphrase")), e.keyring))
            assertTrue(session.isUnlocked())
            session.lock()
            session.unlock(MailboxUnlockRequest(e.userId, MailboxUnlockMethod.PASSKEY_PRF, e.prfSecret, blob(e.wraps.getValue("passkey")), e.keyring))
            assertTrue(session.isUnlocked())
        }
        val entry = e.keyring.single()
        assertTrue(
            MailboxProtocol(crypto).verifyKeyringAttestation(
                MailboxBytes.fromBase64(entry.signSpki), e.userId,
                listOf(AttestedIdentity(1, "active", MailboxBytes.fromBase64(entry.ecdhSpki), MailboxBytes.fromBase64(entry.signSpki))),
                MailboxBytes.fromBase64(e.attestation),
            ),
        )
    }
}
