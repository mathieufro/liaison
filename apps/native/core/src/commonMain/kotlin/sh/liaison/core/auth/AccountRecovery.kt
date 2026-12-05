// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.auth

/**
 * Joining from an invitation and resetting a forgotten password (web Register, ResetPassword,
 * ResetPasswordConfirm): the outcomes [SignIn] answers and the catalog key each refusal shows,
 * so both apps word them the same.
 */
sealed interface JoinOutcome {
    /** The account exists and is signed in. */
    data object Joined : JoinOutcome

    data class Refused(val problem: JoinProblem) : JoinOutcome
}

/** Why a join did not happen, as catalog keys (the web's Register messages). */
enum class JoinProblem(val key: String) {
    NAME_REQUIRED("native.join.nameRequired"),
    /** 400/422: the invitation is invalid, expired or spent, or its address already has an account. */
    INVITE_INVALID("kernel.thisInvitationLinkIsInvalidOr"),
    /** 409 (the web's wording for it; today's servers answer that case as a 400). */
    ACCOUNT_EXISTS("native.join.accountExists"),
    RATE_LIMITED("native.join.rateLimited"),
    ;

    internal companion object {
        fun of(status: Int): JoinProblem? = when (status) {
            400, 404, 422 -> INVITE_INVALID
            409 -> ACCOUNT_EXISTS
            429 -> RATE_LIMITED
            else -> null
        }
    }
}

/** What asking for a reset link did. [Sent] whether or not the address has an account. */
enum class PasswordResetRequest(val key: String) {
    Sent("kernel.auth.resetSent"),
    MailUnavailable("kernel.auth.emailProviderUnavailable"),
    RateLimited("native.join.rateLimited"),
}

sealed interface PasswordResetOutcome {
    /** The password is changed and every session of the account ended: sign in with it. */
    data object Done : PasswordResetOutcome

    data class Refused(val problem: PasswordProblem) : PasswordResetOutcome
}

/** Why a new password was not set, as catalog keys. */
enum class PasswordProblem(val key: String) {
    TOO_SHORT("native.passwordReset.tooShort"),
    TOO_LONG("native.passwordReset.tooLong"),
    MISMATCH("native.passwordReset.mismatch"),
    LINK_INVALID("kernel.invalidResetLink"),
    LINK_USED("native.passwordReset.linkUsed"),
    RATE_LIMITED("native.join.rateLimited"),
}

/** The server's password rule (`passwordResetConfirmSchema`: 8 to 128 characters) and the confirm field. */
object PasswordRules {
    const val MIN: Int = 8
    const val MAX: Int = 128

    fun problem(password: String, confirm: String): PasswordProblem? = when {
        password.length < MIN -> PasswordProblem.TOO_SHORT
        password.length > MAX -> PasswordProblem.TOO_LONG
        password != confirm -> PasswordProblem.MISMATCH
        else -> null
    }
}

/** The `error.code` of a server that cannot send mail now (the same for every address). */
internal const val EMAIL_PROVIDER_UNAVAILABLE: String = "EMAIL_PROVIDER_UNAVAILABLE"

/**
 * A password reset link (`https://<server>/reset-password/confirm?token=<token>`, as the
 * server's email builds it): the token, or null when the text is not one.
 */
object PasswordResetLink {
    private const val PATH = "/reset-password/confirm?token="
    private val TOKEN = Regex("^[A-Za-z0-9_-]{16,256}$")

    fun token(link: String): String? {
        val text = link.trim()
        val at = text.indexOf(PATH)
        if (at < 0) return if (TOKEN.matches(text)) text else null
        val token = text.substring(at + PATH.length).substringBefore('&').substringBefore('#')
        return token.takeIf { TOKEN.matches(it) }
    }
}
