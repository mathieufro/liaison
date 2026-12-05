// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.signin

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import sh.liaison.core.auth.JoinOutcome
import sh.liaison.core.auth.PasswordResetLink
import sh.liaison.core.auth.PasswordResetOutcome
import sh.liaison.core.auth.PasswordResetRequest
import sh.liaison.core.api.ApiError
import sh.liaison.core.auth.TotpRefusalCodes
import sh.liaison.core.auth.Pkce
import sh.liaison.core.auth.SignInResult
import sh.liaison.core.cloud.CloudSignInException
import sh.liaison.core.cloud.redeem
import sh.liaison.core.cloud.select
import sh.liaison.core.server.ServerConnection
import sh.liaison.core.routing.InviteLink
import sh.liaison.core.server.ServerOrigin

/** One screen of the sign-in flow. Every step is a pushed screen (no modal, charter route:/login). */
sealed interface SignInStep {
    /** The default first screen: Liaison Cloud, email first (S12). */
    data object CloudEmail : SignInStep

    data class CloudCode(val email: String, val requestId: String, val resendAfterSeconds: Int) : SignInStep

    data class CloudWorkspaces(
        val email: String,
        val requestId: String,
        val selectToken: String,
        val workspaces: List<CloudWorkspace>,
    ) : SignInStep

    /** The password alternate, one tap from [CloudEmail]: the workspace name, email, password. */
    data class CloudPassword(val email: String) : SignInStep

    /** "Use a self-hosted server": the org URL, probed before anything is kept. */
    data object SelfHosted : SignInStep

    /** A server that answered: email (code, primary) or the password alternate. */
    data class ServerEmail(val server: ServerOrigin) : SignInStep

    data class ServerCode(val server: ServerOrigin, val email: String, val challengeId: String, val resendAfterSeconds: Int = sh.liaison.core.auth.DEFAULT_CODE_RESEND_SECONDS) : SignInStep

    data class ServerPassword(val server: ServerOrigin, val email: String) : SignInStep

    data class Totp(val server: ServerOrigin, val challengeToken: String, val recovery: Boolean = false) : SignInStep

    /** A handoff sign-in: show the workspace and account, then repeat the verify with confirm. */
    /** An invitation (S13a): the name to join [server] with; [valid] null while the link is checked. */
    data class Join(val server: ServerOrigin, val token: String, val valid: Boolean? = null) : SignInStep

    /** Forgot password: the email a reset link goes to. */
    data class ResetRequest(val server: ServerOrigin, val email: String) : SignInStep

    /** The reset link was sent: the link from the email pasted here (the server's mail says where it goes). */
    data class ResetLink(val server: ServerOrigin, val email: String) : SignInStep

    /** A new password for the reset [token]. */
    data class ResetConfirm(val server: ServerOrigin, val email: String, val token: String) : SignInStep

    /** The password was reset: sign in with the new one. */
    data class ResetDone(val server: ServerOrigin, val email: String) : SignInStep

    data class Confirm(
        val server: ServerOrigin,
        val workspaceName: String,
        val accountEmail: String,
        val redo: Redo,
    ) : SignInStep

    /** Android only (D10): company, name, email. */
    data object Signup : SignInStep

    data class SignupCode(val signup: PendingSignup) : SignInStep

    /**
     * "We've emailed you how to activate your workspace" (S13b, S14): Resend and Cancel only.
     * [expired]: gone, start again. [activated]: paid on the web, sign in.
     */
    data class SignupWaiting(
        val signup: PendingSignup,
        val expired: Boolean = false,
        val resent: Boolean = false,
        val activated: Boolean = false,
    ) : SignInStep
}

/** What a [SignInStep.Confirm] repeats with `confirm = true`. */
sealed interface Redo {
    data class Code(val challengeId: String, val code: String) : Redo
}

/** Why a step did not go through, shown under its field in the web's wording. */
sealed interface SignInError {
    data object InvalidEmail : SignInError

    data object InvalidAddress : SignInError

    data object Unreachable : SignInError

    data object CloudUnreachable : SignInError

    data object DidNotWork : SignInError

    /** The Cloud code is spent (expired, used, too many tries): send a new one. */
    data object CodeExpired : SignInError

    data object InvalidWorkspace : SignInError

    data class TooManyAttempts(val retryAfterSeconds: Long?) : SignInError

    /** The TOTP challenge is spent or expired: a new code (or the password) first. */
    data object SignInExpired : SignInError

    /** The day's wrong authenticator codes are used up: a recovery code still signs in. */
    data object TotpCodesExhausted : SignInError

    data object Offline : SignInError

    /** No device proof and the spam check did not finish: try again. */
    data object CheckNotFinished : SignInError

    /** A refusal the core names by its catalog key (join, password reset). */
    data class Problem(val key: String) : SignInError
}

data class SignInState(
    val stack: List<SignInStep> = listOf(SignInStep.CloudEmail),
    val busy: Boolean = false,
    val error: SignInError? = null,
) {
    val step: SignInStep get() = stack.last()
    val canGoBack: Boolean get() = stack.size > 1
}

/** What the flow hands back to the app. */
interface SignInHost {
    fun connection(server: ServerOrigin): ServerConnection

    /** A session for [server] is stored: the app makes it current and opens the workspace. */
    suspend fun signedIn(server: ServerOrigin)

    /** A 426 or a pre-native server: the app shows its update screen. */
    fun updateRequired(error: ApiError)

}

/**
 * The onboarding and sign-in state machine (S12, S13b; T2.4 self-hosted half, T2.7 UI).
 * Self-hosted: email code (primary), password (one tap away), TOTP and the handoff
 * confirm, all through the core's [sh.liaison.core.auth.SignIn]. Cloud: email first
 * through [CloudSignIn]; the token is redeemed on the workspace's own host.
 */
class SignInFlow(
    private val scope: CoroutineScope,
    private val host: SignInHost,
    private val cloud: CloudSignIn,
    private val signup: CloudSignup,
    private val signupMemory: SignupMemory = SignupMemory.InMemory(),
    private val locale: () -> String,
    private val allowEmulatorHost: Boolean = false,
    /** Android offers create (D10); the flag keeps the flow honest in tests. */
    val offersCreate: Boolean = true,
    initial: SignInStep = SignInStep.CloudEmail,
) {
    private val _state = MutableStateFlow(SignInState(stack = restored(initial)))
    val state: StateFlow<SignInState> = _state.asStateFlow()
    private var pkce: Pkce? = null

    /** A signup this device started comes back on the first screen it reached (D10). */
    private fun restored(initial: SignInStep): List<SignInStep> {
        val pending = signupMemory.load()?.takeIf { offersCreate && initial == SignInStep.CloudEmail } ?: return listOf(initial)
        val top = if (pending.verified) SignInStep.SignupWaiting(pending) else SignInStep.SignupCode(pending)
        return listOf(SignInStep.CloudEmail, SignInStep.Signup, top)
    }

    /** Back one screen; false at the first one (the system handles back then). */
    fun back(): Boolean {
        if (!_state.value.canGoBack || _state.value.busy) return false
        _state.update { it.copy(stack = it.stack.dropLast(1), error = null) }
        return true
    }

    fun clearError() = _state.update { it.copy(error = null) }

    // ---- Cloud ----------------------------------------------------------------------------

    fun useSelfHosted() = push(SignInStep.SelfHosted)

    fun useCloud() = _state.update { SignInState(stack = listOf(SignInStep.CloudEmail)) }

    fun submitCloudEmail(email: String) {
        val e = email.trim()
        if (!looksLikeEmail(e)) return fail(SignInError.InvalidEmail)
        run {
            // The pair is this request's only once the request went out (P2S-1).
            val pair = Pkce.create()
            val sent = cloud.requestCode(e.lowercase(), pair.challenge, locale())
            pkce = pair
            push(SignInStep.CloudCode(e, sent.requestId, sent.resendAfterSeconds))
        }
    }

    fun submitCloudCode(code: String) {
        val step = _state.value.step as? SignInStep.CloudCode ?: return
        run {
            val verified = cloud.verifyCode(step.requestId, step.email.lowercase(), code.trim())
            when (verified.workspaces.size) {
                0 -> fail(SignInError.DidNotWork)
                1 -> selectCloud(step.requestId, verified.selectToken, verified.workspaces.single())
                else -> push(SignInStep.CloudWorkspaces(step.email, step.requestId, verified.selectToken, verified.workspaces))
            }
        }
    }

    fun resendCloudCode() {
        val step = _state.value.step as? SignInStep.CloudCode ?: return
        run {
            // A fresh pair per code, kept only when the resend went out: a refused resend
            // (rate limit, check not finished, offline) leaves the first code's pair (P2S-1).
            val pair = Pkce.create()
            val sent = cloud.requestCode(step.email.lowercase(), pair.challenge, locale())
            pkce = pair
            replaceTop(step.copy(requestId = sent.requestId, resendAfterSeconds = sent.resendAfterSeconds))
        }
    }

    fun chooseWorkspace(workspace: CloudWorkspace) {
        val step = _state.value.step as? SignInStep.CloudWorkspaces ?: return
        run { selectCloud(step.requestId, step.selectToken, workspace) }
    }

    private suspend fun selectCloud(requestId: String, selectToken: String, workspace: CloudWorkspace) {
        // The token must be for the picked workspace (P2S-7).
        val token = cloud.select(requestId, selectToken, workspace)
        val server = ServerOrigin.parse("https://${token.host}")?.takeIf { it.isLiaisonCloud }
            ?: return fail(SignInError.DidNotWork)
        // The verifier of the challenge Control got binds the token to this app (S12).
        val verifier = pkce?.verifier ?: return fail(SignInError.DidNotWork)
        val result = token.redeem(host.connection(server).signIn, verifier)
        // No confirm replay: it would go without the verifier and the cell refuses it (P2S-8).
        settle(server, result, null)
    }

    /** One tap from the Cloud email screen (S12): a password in a named workspace. */
    fun useCloudPassword(email: String) = push(SignInStep.CloudPassword(email.trim()))

    fun submitCloudPassword(workspace: String, email: String, password: String) {
        if (_state.value.step !is SignInStep.CloudPassword) return
        val slug = cloudSlug(workspace) ?: return fail(SignInError.InvalidWorkspace)
        val e = email.trim()
        if (!looksLikeEmail(e)) return fail(SignInError.InvalidEmail)
        val server = ServerOrigin.parse("https://$slug.$CLOUD_DOMAIN") ?: return fail(SignInError.InvalidWorkspace)
        run { settle(server, host.connection(server).signIn.password(e, password), null) }
    }

    // ---- self-hosted ----------------------------------------------------------------------

    /**
     * The typed org URL: refused when it is not one; otherwise the server is asked for its
     * client policy (8 s) and only a Liaison that answers moves on. Nothing is saved yet.
     */
    fun submitAddress(text: String) {
        // A pasted invitation link (S13a): its server's sign-in, after its join page in the browser.
        val invite = InviteLink.parse(text, allowEmulatorHost)
        val server = invite?.server ?: ServerOrigin.parse(text, allowEmulatorHost) ?: return fail(SignInError.InvalidAddress)
        run {
            try {
                withTimeout(PROBE_TIMEOUT_MS) { host.connection(server).api.getClientPolicy() }
            } catch (_: TimeoutCancellationException) {
                return@run fail(SignInError.Unreachable)
            } catch (e: ApiError.Http) {
                return@run fail(if (e.isServerError) SignInError.Unreachable else SignInError.InvalidAddress)
            } catch (_: ApiError.Decode) {
                return@run fail(SignInError.InvalidAddress)
            } catch (_: ApiError.Offline) {
                return@run fail(SignInError.Unreachable)
            }
            push(SignInStep.ServerEmail(server))
            // A pasted invitation link (S13a): its join screen, over that server's sign-in.
            invite?.let { push(SignInStep.Join(server, it.token, host.connection(server).signIn.inviteIsValid(it.token))) }
        }
    }

    // ---- Join an invitation, reset a password -----------------------------------------------

    /** A tapped invitation link (S13a): its join screen, over that server's sign-in. */
    fun startJoin(server: ServerOrigin, token: String) {
        _state.value = SignInState(stack = listOf(SignInStep.CloudEmail, SignInStep.ServerEmail(server), SignInStep.Join(server, token)))
        run {
            val valid = host.connection(server).signIn.inviteIsValid(token)
            (_state.value.step as? SignInStep.Join)?.takeIf { it.token == token }?.let { replaceTop(it.copy(valid = valid)) }
        }
    }

    /** Join with [name]: the account is made (passwordless) and its session stored. */
    fun submitJoin(name: String) {
        val step = _state.value.step as? SignInStep.Join ?: return
        run {
            when (val r = host.connection(step.server).signIn.join(step.token, name)) {
                JoinOutcome.Joined -> host.signedIn(step.server)
                is JoinOutcome.Refused -> fail(SignInError.Problem(r.problem.key))
            }
        }
    }

    /** "Forgot password?" on the password screen. */
    fun forgotPassword(email: String) {
        val step = _state.value.step as? SignInStep.ServerPassword ?: return
        push(SignInStep.ResetRequest(step.server, email.trim()))
    }

    fun submitResetRequest(email: String) {
        val step = _state.value.step as? SignInStep.ResetRequest ?: return
        val e = email.trim()
        if (!looksLikeEmail(e)) return fail(SignInError.InvalidEmail)
        run {
            when (val r = host.connection(step.server).signIn.requestPasswordReset(e)) {
                PasswordResetRequest.Sent -> push(SignInStep.ResetLink(step.server, e))
                else -> fail(SignInError.Problem(r.key))
            }
        }
    }

    /** The link from the reset email (or its token), pasted. */
    fun submitResetLink(text: String) {
        val step = _state.value.step as? SignInStep.ResetLink ?: return
        val token = PasswordResetLink.token(text) ?: return fail(SignInError.Problem("kernel.invalidResetLink"))
        push(SignInStep.ResetConfirm(step.server, step.email, token))
    }

    fun submitNewPassword(password: String, confirm: String) {
        val step = _state.value.step as? SignInStep.ResetConfirm ?: return
        run {
            when (val r = host.connection(step.server).signIn.confirmPasswordReset(step.token, password, confirm)) {
                PasswordResetOutcome.Done -> _state.update { s ->
                    // The reset screens leave the stack: back from here is the password screen.
                    val kept = s.stack.filterNot { it is SignInStep.ResetRequest || it is SignInStep.ResetLink || it is SignInStep.ResetConfirm }
                    s.copy(stack = kept + SignInStep.ResetDone(step.server, step.email), error = null)
                }
                is PasswordResetOutcome.Refused -> fail(SignInError.Problem(r.problem.key))
            }
        }
    }

    /** After a reset: the password screen again, with the email. */
    fun signInAfterReset() {
        val step = _state.value.step as? SignInStep.ResetDone ?: return
        _state.update { s ->
            val kept = s.stack.dropLast(1).dropLastWhile { it is SignInStep.ServerPassword }
            s.copy(stack = kept + SignInStep.ServerPassword(step.server, step.email), error = null)
        }
    }

    /** A confirmed `liaison://connect` link (or a Cloud host): straight to that server's sign-in. */
    fun startAt(server: ServerOrigin) {
        _state.value = SignInState(stack = listOf(SignInStep.CloudEmail, SignInStep.ServerEmail(server)))
    }

    fun submitServerEmail(email: String) {
        val step = _state.value.step as? SignInStep.ServerEmail ?: return
        val e = email.trim()
        if (!looksLikeEmail(e)) return fail(SignInError.InvalidEmail)
        run {
            val sent = host.connection(step.server).signIn.requestCode(e)
            push(SignInStep.ServerCode(step.server, e, sent.challengeId))
        }
    }

    /** One tap from the email screen (charter route:/login). */
    fun usePassword(email: String) {
        val server = when (val step = _state.value.step) {
            is SignInStep.ServerEmail -> step.server
            is SignInStep.ServerCode -> step.server
            else -> return
        }
        push(SignInStep.ServerPassword(server, email.trim()))
    }

    fun useCodeInstead() {
        val step = _state.value.step as? SignInStep.ServerPassword ?: return
        _state.update { s ->
            val withoutPassword = s.stack.dropLast(1)
            val stack = if (withoutPassword.lastOrNull() is SignInStep.ServerEmail) withoutPassword else withoutPassword + SignInStep.ServerEmail(step.server)
            s.copy(stack = stack, error = null)
        }
    }

    fun submitServerCode(code: String) {
        val step = _state.value.step as? SignInStep.ServerCode ?: return
        val c = code.trim()
        run {
            val result = host.connection(step.server).signIn.verifyCode(step.challengeId, c)
            settle(step.server, result, Redo.Code(step.challengeId, c))
        }
    }

    fun resendServerCode() {
        val step = _state.value.step as? SignInStep.ServerCode ?: return
        run {
            val sent = host.connection(step.server).signIn.requestCode(step.email)
            replaceTop(step.copy(challengeId = sent.challengeId))
        }
    }

    fun submitPassword(email: String, password: String) {
        val step = _state.value.step as? SignInStep.ServerPassword ?: return
        val e = email.trim()
        if (!looksLikeEmail(e)) return fail(SignInError.InvalidEmail)
        run {
            val result = host.connection(step.server).signIn.password(e, password)
            settle(step.server, result, null)
        }
    }

    fun toggleRecovery() {
        val step = _state.value.step as? SignInStep.Totp ?: return
        replaceTop(step.copy(recovery = !step.recovery))
    }

    fun submitTotp(code: String) {
        val step = _state.value.step as? SignInStep.Totp ?: return
        val c = code.trim()
        run {
            val signIn = host.connection(step.server).signIn
            val result = try {
                if (step.recovery) signIn.verifyTotp(step.challengeToken, recoveryCode = c) else signIn.verifyTotp(step.challengeToken, code = c)
            } catch (e: ApiError) {
                if (totpRefused(step, e)) return@run
                throw e
            }
            settle(step.server, result, null)
        }
    }

    /**
     * The server's named TOTP refusals: a spent challenge (expired, or the lockout that
     * spends it) cannot be retried on this screen, so the person goes back to the step
     * before it (a new code, or the password again) with the reason and the wait; the
     * day's wrong-code ceiling keeps the challenge, so the screen turns to a recovery code.
     */
    private fun totpRefused(step: SignInStep.Totp, e: ApiError): Boolean {
        val code = (e as? ApiError.RateLimited)?.code ?: (e as? ApiError.Http)?.code
        val error = when (code) {
            TotpRefusalCodes.CHALLENGE_EXPIRED -> SignInError.SignInExpired
            TotpRefusalCodes.LOCKED -> SignInError.TooManyAttempts((e as? ApiError.RateLimited)?.retryAfterSeconds)
            TotpRefusalCodes.CODES_EXHAUSTED -> {
                _state.update { it.copy(stack = it.stack.dropLast(1) + step.copy(recovery = true), error = SignInError.TotpCodesExhausted) }
                return true
            }
            else -> return false
        }
        _state.update { s -> s.copy(stack = s.stack.dropLast(1).ifEmpty { s.stack }, error = error) }
        return true
    }

    fun confirm() {
        val step = _state.value.step as? SignInStep.Confirm ?: return
        run {
            val signIn = host.connection(step.server).signIn
            val result = when (val r = step.redo) {
                is Redo.Code -> signIn.verifyCode(r.challengeId, r.code, confirm = true)
            }
            settle(step.server, result, null)
        }
    }

    // ---- create a workspace (Android, D10) ------------------------------------------------

    fun createWorkspace() {
        if (offersCreate) push(SignInStep.Signup)
    }

    fun submitSignup(company: String, name: String, email: String) {
        if (!offersCreate || _state.value.step != SignInStep.Signup) return
        val e = email.trim()
        if (company.isBlank() || name.isBlank() || !looksLikeEmail(e)) return fail(SignInError.InvalidEmail)
        run {
            val pending = signup.start(company.trim(), name.trim(), e.lowercase(), locale())
            signupMemory.save(pending)
            push(SignInStep.SignupCode(pending))
        }
    }

    fun submitSignupCode(code: String) {
        val step = _state.value.step as? SignInStep.SignupCode ?: return
        run {
            when (signup.verify(step.signup, code.trim())) {
                SignupState.EXPIRED -> {
                    signupMemory.clear()
                    replaceTop(SignInStep.SignupWaiting(step.signup, expired = true))
                }
                SignupState.AWAITING_CODE -> fail(SignInError.DidNotWork)
                SignupState.WAITING_ACTIVATION -> waitForActivation(step.signup)
                SignupState.ACTIVATED -> {
                    signupMemory.clear()
                    replaceTop(SignInStep.SignupWaiting(step.signup.copy(verified = true), activated = true))
                }
            }
        }
    }

    /** The code again (before verification). */
    fun resendSignupCode() {
        val step = _state.value.step as? SignInStep.SignupCode ?: return
        run { settleSignup(step.signup, signup.resend(step.signup, locale()), resent = false) }
    }

    private fun waitForActivation(pending: PendingSignup) {
        val verified = pending.copy(verified = true)
        signupMemory.save(verified)
        replaceTop(SignInStep.SignupWaiting(verified))
    }

    fun resendActivation() {
        val step = _state.value.step as? SignInStep.SignupWaiting ?: return
        if (step.expired || step.activated) return
        run { settleSignup(step.signup, signup.resend(step.signup, locale()), resent = true) }
    }

    /** Ends the unpaid signup now (S15). */
    fun cancelSignup() {
        val step = _state.value.step
        val pending = when (step) {
            is SignInStep.SignupWaiting -> step.signup
            is SignInStep.SignupCode -> step.signup
            else -> return
        }
        // Before the code: "use a different email" returns to the form; after it, to the start.
        val stack = if (step is SignInStep.SignupCode) listOf(SignInStep.CloudEmail, SignInStep.Signup) else listOf(SignInStep.CloudEmail)
        run {
            signup.cancel(pending)
            signupMemory.clear()
            _state.update { SignInState(stack = stack) }
        }
    }

    /** The app came back to the front: a waiting signup may have been paid or expired. */
    fun onResume() {
        val step = _state.value.step as? SignInStep.SignupWaiting ?: return
        if (step.expired || step.activated || _state.value.busy) return
        scope.launch {
            val state = try {
                signup.status(step.signup)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                return@launch // Quietly: the next return tries again.
            }
            if (_state.value.step == step) settleSignup(step.signup, state, resent = false)
        }
    }

    private fun settleSignup(pending: PendingSignup, state: SignupState, resent: Boolean) {
        when (state) {
            SignupState.AWAITING_CODE -> replaceTop(SignInStep.SignupCode(pending))
            SignupState.WAITING_ACTIVATION -> replaceTop(SignInStep.SignupWaiting(pending.copy(verified = true), resent = resent))
            SignupState.ACTIVATED -> {
                signupMemory.clear()
                replaceTop(SignInStep.SignupWaiting(pending, activated = true))
            }
            SignupState.EXPIRED -> {
                signupMemory.clear()
                replaceTop(SignInStep.SignupWaiting(pending, expired = true))
            }
        }
    }

    /** Activated on the web: the email-first sign-in with the signup's email. */
    fun signInAfterActivation() {
        val step = _state.value.step as? SignInStep.SignupWaiting ?: return
        if (!step.activated) return
        _state.update { SignInState(stack = listOf(SignInStep.CloudEmail)) }
        submitCloudEmail(step.signup.email)
    }

    /** Expired: a neutral fresh start on the form. */
    fun startSignupAgain() {
        signupMemory.clear()
        _state.update { SignInState(stack = listOf(SignInStep.CloudEmail, SignInStep.Signup)) }
    }

    // ---- shared ---------------------------------------------------------------------------

    private suspend fun settle(server: ServerOrigin, result: SignInResult, redo: Redo?) {
        when (result) {
            SignInResult.Session -> host.signedIn(server)
            is SignInResult.TotpRequired -> push(SignInStep.Totp(server, result.challengeToken))
            is SignInResult.ConfirmRequired ->
                if (redo == null) fail(SignInError.DidNotWork) else push(SignInStep.Confirm(server, result.workspaceName, result.accountEmail, redo))
        }
    }

    /** Runs one step: busy while it runs, its failure mapped onto the screen's error line. */
    private fun run(block: suspend () -> Unit) {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, error = null) }
        scope.launch {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError.ClientUpdateRequired) {
                host.updateRequired(e)
            } catch (e: ApiError.ServerUpdateRequired) {
                host.updateRequired(e)
            } catch (e: ApiError.RateLimited) {
                fail(SignInError.TooManyAttempts(e.retryAfterSeconds))
            } catch (e: ApiError.Http) {
                fail(if (e.status == 429) SignInError.TooManyAttempts(null) else SignInError.DidNotWork)
            } catch (_: ApiError.Offline) {
                fail(SignInError.Offline)
            } catch (_: ApiError) {
                fail(SignInError.DidNotWork)
            } catch (_: HumanCheckNotFinishedException) {
                fail(SignInError.CheckNotFinished)
            } catch (e: CloudSignInException) {
                fail(cloudError(e))
            } catch (_: CloudUnavailableException) {
                fail(SignInError.CloudUnreachable)
            } catch (e: CloudRefusedException) {
                fail(if (e.retryAfterSeconds != null) SignInError.TooManyAttempts(e.retryAfterSeconds) else SignInError.DidNotWork)
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    private fun cloudError(e: CloudSignInException): SignInError = when (e) {
        is CloudSignInException.Offline, is CloudSignInException.Unavailable -> SignInError.CloudUnreachable
        is CloudSignInException.WrongCode, is CloudSignInException.Refused -> SignInError.DidNotWork
        is CloudSignInException.NewCodeNeeded -> SignInError.CodeExpired
        is CloudSignInException.RateLimited -> SignInError.TooManyAttempts(e.retryAfterSeconds)
        is CloudSignInException.CheckNotFinished -> SignInError.CheckNotFinished
    }

    private fun push(step: SignInStep) = _state.update { it.copy(stack = it.stack + step, error = null) }

    private fun replaceTop(step: SignInStep) = _state.update { it.copy(stack = it.stack.dropLast(1) + step, error = null) }

    private fun fail(error: SignInError) = _state.update { it.copy(error = error) }

    companion object {
        const val PROBE_TIMEOUT_MS: Long = 8_000

        private const val CLOUD_DOMAIN = "liaison.sh"

        /** `acme`, `acme.liaison.sh` or `https://acme.liaison.sh/...` to `acme`, or null. */
        fun cloudSlug(input: String): String? {
            var t = input.trim().lowercase()
            t = t.substringAfter("://")
            t = t.substringBefore('/')
            t = t.removeSuffix(".$CLOUD_DOMAIN")
            val ok = t.length in 1..63 && t.all { it in 'a'..'z' || it in '0'..'9' || it == '-' } && !t.startsWith('-') && !t.endsWith('-')
            return t.takeIf { ok }
        }

        /** The same light check the web's email field does; the server decides the rest. */
        fun looksLikeEmail(text: String): Boolean {
            val at = text.indexOf('@')
            return at > 0 && at == text.lastIndexOf('@') && text.indexOf('.', at) > at + 1 && !text.endsWith('.') && text.none { it.isWhitespace() }
        }
    }
}
