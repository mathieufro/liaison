// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox

import java.math.BigInteger
import java.security.Key
import java.security.KeyFactorySpi
import java.security.PrivateKey
import java.security.Provider
import java.security.PublicKey
import java.security.Security
import java.security.SignatureSpi
import java.security.spec.InvalidKeySpecException
import java.security.spec.KeySpec
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import sh.liaison.core.mailbox.crypto.JcaMailboxCrypto

/**
 * The mailbox's Ed25519 on the JCA target (the Android app and the JVM tests) is
 * one implementation, Tink's pure-Java RFC 8032, whatever provider answers the
 * name "Ed25519". On Android that name resolves to the Android Keystore, which
 * imports no PKCS#8/SPKI: here a provider that behaves like it is put FIRST, and
 * signing must still give the RFC's bytes without ever handing it the seed.
 */
class MailboxEd25519Test {
    private val crypto = JcaMailboxCrypto()

    private class Rfc8032(val seed: String, val public: String, val message: String, val signature: String)

    // RFC 8032 section 7.1, TEST 1, 2 and 3.
    private val vectors = listOf(
        Rfc8032(
            "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
            "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
            "",
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
        ),
        Rfc8032(
            "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
            "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
            "72",
            "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
        ),
        Rfc8032(
            "c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7",
            "fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025",
            "af82",
            "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a",
        ),
    )

    @BeforeTest
    fun putAKeystoreLikeProviderFirst() {
        Security.insertProviderAt(KeystoreLikeEd25519Provider(), 1)
        calls.set(0)
    }

    @AfterTest
    fun removeIt() {
        Security.removeProvider(KeystoreLikeEd25519Provider.NAME)
    }

    @Test
    fun signsAndVerifiesTheRfcVectorsWithoutTouchingTheProvider() {
        for (v in vectors) {
            val seed = hex(v.seed)
            assertContentEquals(hex(v.public), crypto.ed25519PublicKey(seed), "public key of ${v.seed.take(8)}")
            assertContentEquals(hex(v.signature), crypto.ed25519Sign(seed, hex(v.message)), "signature of ${v.seed.take(8)}")
            assertTrue(crypto.ed25519Verify(hex(v.public), hex(v.message), hex(v.signature)))
        }
        assertEquals(0, calls.get(), "no Ed25519 key, private or public, is handed to a platform provider")
    }

    @Test
    fun verifyIsFalseOnEveryRefusal() {
        val v = vectors[2]
        val public = hex(v.public)
        val message = hex(v.message)
        val signature = hex(v.signature)
        // A changed message, signature or key.
        assertFalse(crypto.ed25519Verify(public, hex("af83"), signature))
        assertFalse(crypto.ed25519Verify(public, message, signature.copyOf().also { it[0] = (it[0].toInt() xor 1).toByte() }))
        assertFalse(crypto.ed25519Verify(hex(vectors[1].public), message, signature))
        // Wrong lengths answer false, they do not throw.
        assertFalse(crypto.ed25519Verify(public.copyOf(31), message, signature))
        assertFalse(crypto.ed25519Verify(public, message, signature.copyOf(63)))
        assertFalse(crypto.ed25519Verify(ByteArray(0), message, ByteArray(0)))
        // Not a point at all (y = 2 has no x on the curve): an error inside, false outside.
        assertFalse(crypto.ed25519Verify(ByteArray(32).also { it[0] = 2 }, message, signature))
        // The malleable twin (S + L, same R): RFC 8032 5.1.7 requires S < L, as WebCrypto does.
        val s = BigInteger(1, signature.copyOfRange(32, 64).reversedArray())
        val twin = s.add(GROUP_ORDER).toByteArray().reversedArray().copyOf(32)
        assertFalse(crypto.ed25519Verify(public, message, signature.copyOfRange(0, 32) + twin))
        assertEquals(0, calls.get())
    }

    private fun hex(s: String): ByteArray = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

    companion object {
        val calls = AtomicInteger()
        val GROUP_ORDER: BigInteger = BigInteger.ONE.shiftLeft(252).add(BigInteger("27742317777372353535851937790883648493"))
    }
}

/** Answers "Ed25519" like the Android Keystore does for software keys: refuses every import. */
class KeystoreLikeEd25519Provider : Provider(NAME, "1.0", "refuses Ed25519 key imports") {
    init {
        put("KeyFactory.Ed25519", RefusingEd25519KeyFactory::class.java.name)
        put("Signature.Ed25519", RefusingEd25519Signature::class.java.name)
    }

    companion object {
        const val NAME = "KeystoreLikeEd25519"
    }
}

class RefusingEd25519KeyFactory : KeyFactorySpi() {
    private fun refuse(): Nothing {
        MailboxEd25519Test.calls.incrementAndGet()
        throw InvalidKeySpecException("this provider imports no Ed25519 key")
    }

    override fun engineGeneratePublic(keySpec: KeySpec?): PublicKey = refuse()
    override fun engineGeneratePrivate(keySpec: KeySpec?): PrivateKey = refuse()
    override fun <T : KeySpec?> engineGetKeySpec(key: Key?, keySpec: Class<T>?): T = refuse()
    override fun engineTranslateKey(key: Key?): Key = refuse()
}

class RefusingEd25519Signature : SignatureSpi() {
    private fun refuse(): Nothing {
        MailboxEd25519Test.calls.incrementAndGet()
        throw java.security.InvalidKeyException("this provider holds no Ed25519 key")
    }

    override fun engineInitVerify(publicKey: PublicKey?) = refuse()
    override fun engineInitSign(privateKey: PrivateKey?) = refuse()
    override fun engineUpdate(b: Byte) = refuse()
    override fun engineUpdate(b: ByteArray?, off: Int, len: Int) = refuse()
    override fun engineSign(): ByteArray = refuse()
    override fun engineVerify(sigBytes: ByteArray?): Boolean = refuse()

    @Deprecated("SignatureSpi") override fun engineSetParameter(param: String?, value: Any?) = refuse()

    @Deprecated("SignatureSpi") override fun engineGetParameter(param: String?): Any = refuse()
}
