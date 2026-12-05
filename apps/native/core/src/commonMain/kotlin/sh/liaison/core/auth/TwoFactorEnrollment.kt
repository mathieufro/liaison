// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.auth

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.ConfirmTotpRequest
import sh.liaison.core.contract.DeleteAccountRequest
import sh.liaison.core.contract.RequestStepUpCodeRequest
import sh.liaison.core.log.TraceId

/**
 * Turning two-step verification on (web SecondFactorEnrollment and Security's "Set up"): an
 * emailed code confirms it is the account holder, the authenticator app scans the
 * `otpauth://` link (or the secret is typed in), the recovery codes are kept, and a code from
 * the app finishes it. The same flow is the gate a session marked `secondFactorRequired`
 * shows before anything else ([TokenScopes.secondFactorRequired]); once enrolled, the
 * session is refreshed whole so it carries the person's access again.
 *
 * One instance per flow; every step updates [state]. Never logs or keeps the secret or the
 * codes beyond the flow.
 */
class TwoFactorEnrollment(private val api: LiaisonApi) {
    private val _state = MutableStateFlow(TwoFactorState())
    val state: StateFlow<TwoFactorState> = _state.asStateFlow()

    /** Email the confirmation code (no purpose: a two-step verification change). */
    @Throws(CancellationException::class)
    suspend fun sendCode() = step {
        api.requestStepUpCode(RequestStepUpCodeRequest(), TraceId.next())
        _state.update { it.copy(codeSent = true) }
    }

    /** The emailed code: the authenticator secret and the recovery codes come back. */
    @Throws(CancellationException::class)
    suspend fun submitEmailCode(code: String) {
        val digits = code.filter { it.isDigit() }
        if (digits.length != 6) return _state.update { it.copy(error = TwoFactorProblem.CODE_FORMAT) }
        step {
            val setup = api.setupTotp(DeleteAccountRequest(stepUpCode = digits), reset = true)
            _state.update {
                it.copy(
                    step = TwoFactorStep.SCAN,
                    otpauthUri = setup.otpauthUri,
                    secret = setup.secret,
                    recoveryCodes = setup.recoveryCodes.orEmpty(),
                )
            }
        }
    }

    /** "I've saved my recovery codes": on to the code from the app. */
    fun codesSaved() = _state.update { if (it.step == TwoFactorStep.SCAN) it.copy(step = TwoFactorStep.CONFIRM, error = null) else it }

    /** A code from the authenticator finishes it; a gated session is then refreshed whole. */
    @Throws(CancellationException::class)
    suspend fun confirm(code: String) {
        val digits = code.filter { it.isDigit() }
        if (digits.length != 6) return _state.update { it.copy(error = TwoFactorProblem.CODE_FORMAT) }
        step {
            api.confirmTotp(ConfirmTotpRequest(code = digits))
            // The next access token carries the person's full access (no longer gated).
            runCatching { api.refreshAccessToken() }
            _state.update { it.copy(step = TwoFactorStep.DONE, secret = null, otpauthUri = null, recoveryCodes = emptyList()) }
        }
    }

    private suspend fun step(block: suspend () -> Unit) {
        _state.update { it.copy(busy = true, error = null) }
        try {
            block()
            _state.update { it.copy(busy = false) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError) {
            _state.update { it.copy(busy = false, error = TwoFactorProblem.of(e)) }
        }
    }
}

enum class TwoFactorStep { VERIFY, SCAN, CONFIRM, DONE }

data class TwoFactorState(
    val step: TwoFactorStep = TwoFactorStep.VERIFY,
    /** The emailed code went out: the code field shows, with "Resend code". */
    val codeSent: Boolean = false,
    /** The link an authenticator app scans (shown as a QR code). */
    val otpauthUri: String? = null,
    /** The same secret, to type in by hand. */
    val secret: String? = null,
    /** Shown once, on the scan step. */
    val recoveryCodes: List<String> = emptyList(),
    val busy: Boolean = false,
    val error: TwoFactorProblem? = null,
)

/** Why a step did not go through, as catalog keys. */
enum class TwoFactorProblem(val key: String) {
    CODE_FORMAT("native.twoFactor.codeFormat"),
    INVALID_CODE("kernel.secondFactorRequired.invalidCode"),
    RATE_LIMITED("native.join.rateLimited"),
    OFFLINE("native.twoFactor.offline"),
    FAILED("kernel.secondFactorRequired.sendFailed"),
    ;

    internal companion object {
        fun of(e: ApiError): TwoFactorProblem = when (e) {
            is ApiError.Http -> if (e.status == 400 || e.status == 422) INVALID_CODE else FAILED
            is ApiError.RateLimited -> RATE_LIMITED
            is ApiError.Offline -> OFFLINE
            else -> FAILED
        }
    }
}
