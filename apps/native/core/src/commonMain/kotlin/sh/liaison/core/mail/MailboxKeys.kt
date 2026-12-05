// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mail

import sh.liaison.core.mailbox.crypto.GeneratedIdentity
import sh.liaison.core.mailbox.crypto.MailboxCrypto
import sh.liaison.core.mailbox.crypto.MintedWrap

/**
 * A mailbox setup in progress (web MailboxEnrollment's closure): the Account Key,
 * the first key id and the password wrap, held in memory only until
 * [MailboxController.finishEnrollment] sends them or [discard] drops them.
 * Nothing is persisted before the one POST, so abandoning costs nothing.
 */
class MailboxEnrollmentDraft internal constructor(
    internal var accountKey: ByteArray?,
    internal val generated: GeneratedIdentity,
    internal val passwordWrap: MintedWrap,
) {
    internal var passkeyWrap: MintedWrap? = null

    /** [MailboxController.finishEnrollment] is running: it owns the keys, a discard waits for it. */
    internal var finishing = false

    /** True once a passkey for this device joined the setup. */
    val hasPasskey: Boolean get() = passkeyWrap != null

    /** Zero what the draft holds. Idempotent. */
    fun discard() {
        if (finishing) return
        accountKey?.fill(0)
        accountKey = null
        generated.identity.wipe()
    }
}

/** Why a setup did not start. */
enum class MailboxEnrollmentProblem(val key: String) {
    /** MailboxEnrollment `alreadyEnrolled`. */
    ALREADY_SET_UP("kernel.mailboxEncryption.enrollment.existingKeyring"),

    /** The keyring could not be read: nothing is made until it can. */
    UNAVAILABLE("kernel.mailboxEncryption.enrollment.saveFailed"),
    EMPTY("kernel.mailboxEncryption.enrollment.emptyPassword"),
    TOO_SHORT("kernel.mailboxEncryption.enrollment.passwordTooShort"),
    TOO_COMMON("kernel.mailboxEncryption.enrollment.passwordTooCommon"),
    ;

    companion object {
        fun of(problem: MailboxPasswordProblem): MailboxEnrollmentProblem = when (problem) {
            MailboxPasswordProblem.EMPTY -> EMPTY
            MailboxPasswordProblem.TOO_SHORT -> TOO_SHORT
            MailboxPasswordProblem.TOO_COMMON -> TOO_COMMON
        }
    }
}

class MailboxEnrollmentRefusal(val problem: MailboxEnrollmentProblem) : Exception(problem.name)

/** What a change to the unlock methods did (the security panel words each). */
enum class MailboxKeyChange {
    DONE,

    /** The current password (or passkey) did not open the mailbox. */
    CURRENT_WRONG,

    /** The new password failed the check (web passphrase-strength.ts). */
    EMPTY,
    TOO_SHORT,
    TOO_COMMON,

    /** The passkey prompt was cancelled or failed. */
    PASSKEY_CANCELLED,

    /** The authenticator gave no PRF output, or one that does not reproduce: no row is saved. */
    PASSKEY_NO_PRF,

    FAILED,
    ;

    companion object {
        fun of(problem: MailboxPasswordProblem): MailboxKeyChange = when (problem) {
            MailboxPasswordProblem.EMPTY -> EMPTY
            MailboxPasswordProblem.TOO_SHORT -> TOO_SHORT
            MailboxPasswordProblem.TOO_COMMON -> TOO_COMMON
        }
    }
}

/** A passkey registered on this device with PRF, and its PRF output under the salt it was given (base64 each). */
class MailboxPasskeyCeremonyResult(val credentialIdBase64: String, val prfSecretBase64: String)

enum class MailboxPasswordProblem { EMPTY, TOO_SHORT, TOO_COMMON }

/**
 * web passphrase-strength.ts `checkPassphrase`: the floor a NEW mailbox password
 * passes before the Account Key is wrapped under it. A length minimum (after
 * NFKC, in code points) and a refusal of the commonest and patterned passwords.
 * Offline; an existing password still unlocks whatever it is.
 */
object MailboxPasswordCheck {
    const val MIN_LENGTH = 12

    private val COMMON = setOf(
        "password", "password1", "password12", "password123", "password1234", "password12345", "password123456",
        "passw0rd", "passw0rd1234", "123456789012", "1234567890123", "12345678901234", "123456789", "1234567890",
        "qwertyuiop", "qwertyuiopas", "qwertyuiopasdf", "qwertyuiop123", "qwerty123456", "qwertyazerty",
        "azertyuiop", "azertyuiopqs", "azerty123456", "iloveyou1234", "iloveyouforever", "letmein12345",
        "letmeinletmein", "welcome12345", "welcome1234567", "administrator", "administrator1", "admin1234567",
        "adminadmin123", "changeme1234", "changemechangeme", "monkey123456", "dragon123456", "football1234",
        "baseball1234", "superman1234", "trustno11234", "sunshine1234", "princess1234", "mailboxpassword",
        "mymailboxpassword", "mailbox123456", "liaison123456", "liaisonpassword", "motdepasse123", "motdepasse1234",
        "motdepasse12345", "bonjour123456", "aaaaaaaaaaaa", "abcdefghijkl", "abcdefghijklmnop", "abc123abc123",
    )

    private val RUNS = listOf("abcdefghijklmnopqrstuvwxyz", "0123456789", "qwertyuiopasdfghjklzxcvbnm", "azertyuiopqsdfghjklmwxcvbn")

    /** Null when [passphrase] may be the new mailbox password, else why not. */
    fun check(crypto: MailboxCrypto, passphrase: String): MailboxPasswordProblem? {
        if (passphrase.isEmpty()) return MailboxPasswordProblem.EMPTY
        val normalized = crypto.normalizeNfkc(passphrase)
        if (codePoints(normalized).size < MIN_LENGTH) return MailboxPasswordProblem.TOO_SHORT
        val canon = canonical(normalized)
        if (canon in COMMON || patterned(canon)) return MailboxPasswordProblem.TOO_COMMON
        return null
    }

    /** `normalize("NFKC").toLowerCase()`, letters and digits only (`[^\p{L}\p{N}]` dropped). */
    private fun canonical(normalized: String): String =
        codePoints(normalized.lowercase()).filter { isLetterOrDigit(it) }.joinToString("")

    /**
     * `\p{L}` or `\p{N}`. Outside the BMP: the symbol, emoji and tag blocks and the private
     * use planes are neither; every other supplementary code point (historic scripts, CJK
     * extensions) counts as a letter.
     */
    private fun isLetterOrDigit(cp: String): Boolean {
        if (cp.length == 1) return cp[0].isLetterOrDigit()
        val code = ((cp[0].code - 0xD800) shl 10) + (cp[1].code - 0xDC00) + 0x10000
        return code !in 0x1F000..0x1FBFF && code < 0xE0000
    }

    private fun codePoints(value: String): List<String> {
        val out = ArrayList<String>(value.length)
        var i = 0
        while (i < value.length) {
            val c = value[i]
            if (c.isHighSurrogate() && i + 1 < value.length && value[i + 1].isLowSurrogate()) {
                out += value.substring(i, i + 2)
                i += 2
            } else {
                out += c.toString()
                i += 1
            }
        }
        return out
    }

    private fun patterned(value: String): Boolean {
        val chars = codePoints(value)
        if (chars.toSet().size < 5) return true
        for (unit in 1..4) {
            if (chars.size >= unit * 3 && chars.indices.all { chars[it] == chars[it % unit] }) return true
        }
        val lowered = value.lowercase()
        return RUNS.any { it.contains(lowered) || it.reversed().contains(lowered) }
    }
}
