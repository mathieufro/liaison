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
import sh.liaison.core.api.ApiError
import sh.liaison.core.auth.Pkce
import sh.liaison.core.auth.SignInResult
import sh.liaison.core.server.ServerConnection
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

    /** "Use a self-hosted server": the org URL, probed before anything is kept. */
    data object SelfHosted : SignInStep

    /** A server that answered: email (code, primary) or the password alternate. */
    data class ServerEmail(val server: ServerOrigin) : SignInStep

    data class ServerCode(val server: ServerOrigin, val email: String, val challengeId: String) : SignInStep

    data class ServerPassword(val server: ServerOrigin, val email: String) : SignInStep

    data class Totp(val server: ServerOrigin, val challengeToken: String, val recovery: Boolean = false) : SignInStep

    /** A handoff sign-in: show the workspace and account, then repeat the verify with confirm. */
    data class Confirm(
        val server: ServerOrigin,
        val workspaceName: String,
        val accountEmail: String,
        val redo: Redo,
    ) : SignInStep

    /** Android only (D10): company, name, email. */
    data object Signup : SignInStep

    data class SignupCode(val signup: PendingSignup) : SignInStep

    data class SignupWaiting(val signup: PendingSignup, val expired: Boolean = false, val resent: Boolean = false) : SignInStep
}

/** What a [SignInStep.Confirm] repeats with `confirm = true`. */
sealed interface Redo {
    data class Code(val challengeId: String, val code: String) : Redo

    data class LinkToken(val challengeId: String, val token: String) : Redo
}

/** Why a step did not go through, shown under its field in the web's wording. */
sealed interface SignInError {
    data object InvalidEmail : SignInError

    data object InvalidAddress : SignInError

    data object Unreachable : SignInError

    data object CloudUnreachable : SignInError

    data object DidNotWork : SignInError

    data class TooManyAttempts(val retryAfterSeconds: Long?) : SignInError

    data object Offline : SignInError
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
    private val locale: () -> String,
    private val allowEmulatorHost: Boolean = false,
    /** Android offers create (D10); the flag keeps the flow honest in tests. */
    val offersCreate: Boolean = true,
    initial: SignInStep = SignInStep.CloudEmail,
) {
    private val _state = MutableStateFlow(SignInState(stack = listOf(initial)))
    val state: StateFlow<SignInState> = _state.asStateFlow()
    private var pkce: Pkce? = null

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
            val pair = Pkce.create().also { pkce = it }
            val sent = cloud.requestCode(e.lowercase(), pair.challenge, locale())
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
            val pair = Pkce.create().also { pkce = it }
            val sent = cloud.requestCode(step.email.lowercase(), pair.challenge, locale())
            replaceTop(step.copy(requestId = sent.requestId, resendAfterSeconds = sent.resendAfterSeconds))
        }
    }

    fun chooseWorkspace(workspace: CloudWorkspace) {
        val step = _state.value.step as? SignInStep.CloudWorkspaces ?: return
        run { selectCloud(step.requestId, step.selectToken, workspace) }
    }

    private suspend fun selectCloud(requestId: String, selectToken: String, workspace: CloudWorkspace) {
        val token = cloud.select(requestId, selectToken, workspace.slug)
        val server = ServerOrigin.parse("https://${token.host}")?.takeIf { it.isLiaisonCloud }
            ?: return fail(SignInError.DidNotWork)
        // The verifier of the challenge Control got binds the token to this app (S12).
        val verifier = pkce?.verifier ?: return fail(SignInError.DidNotWork)
        val result = host.connection(server).signIn.verifyCloudToken(token.challengeId, token.token, verifier)
        settle(server, result, Redo.LinkToken(token.challengeId, token.token))
    }

    // ---- self-hosted ----------------------------------------------------------------------

    /**
     * The typed org URL: refused when it is not one; otherwise the server is asked for its
     * client policy (8 s) and only a Liaison that answers moves on. Nothing is saved yet.
     */
    fun submitAddress(text: String) {
        val server = ServerOrigin.parse(text, allowEmulatorHost) ?: return fail(SignInError.InvalidAddress)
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
            val result = if (step.recovery) signIn.verifyTotp(step.challengeToken, recoveryCode = c) else signIn.verifyTotp(step.challengeToken, code = c)
            settle(step.server, result, null)
        }
    }

    fun confirm() {
        val step = _state.value.step as? SignInStep.Confirm ?: return
        run {
            val signIn = host.connection(step.server).signIn
            val result = when (val r = step.redo) {
                is Redo.Code -> signIn.verifyCode(r.challengeId, r.code, confirm = true)
                is Redo.LinkToken -> signIn.verifyLinkToken(r.challengeId, r.token, confirm = true)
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
        run { push(SignInStep.SignupCode(signup.start(company.trim(), name.trim(), e.lowercase(), locale()))) }
    }

    fun submitSignupCode(code: String) {
        val step = _state.value.step as? SignInStep.SignupCode ?: return
        run {
            when (signup.verify(step.signup, code.trim())) {
                SignupState.EXPIRED -> push(SignInStep.SignupWaiting(step.signup, expired = true))
                SignupState.AWAITING_CODE -> fail(SignInError.DidNotWork)
                SignupState.WAITING_ACTIVATION, SignupState.ACTIVATED -> push(SignInStep.SignupWaiting(step.signup))
            }
        }
    }

    fun resendActivation() {
        val step = _state.value.step as? SignInStep.SignupWaiting ?: return
        run {
            if (signup.status(step.signup) == SignupState.EXPIRED) {
                replaceTop(step.copy(expired = true))
            } else {
                signup.resend(step.signup)
                replaceTop(step.copy(resent = true))
            }
        }
    }

    fun startSignupAgain() = _state.update { SignInState(stack = listOf(SignInStep.CloudEmail, SignInStep.Signup)) }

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
            } catch (_: CloudUnavailableException) {
                fail(SignInError.CloudUnreachable)
            } catch (e: CloudRefusedException) {
                fail(if (e.retryAfterSeconds != null) SignInError.TooManyAttempts(e.retryAfterSeconds) else SignInError.DidNotWork)
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    private fun push(step: SignInStep) = _state.update { it.copy(stack = it.stack + step, error = null) }

    private fun replaceTop(step: SignInStep) = _state.update { it.copy(stack = it.stack.dropLast(1) + step, error = null) }

    private fun fail(error: SignInError) = _state.update { it.copy(error = error) }

    companion object {
        const val PROBE_TIMEOUT_MS: Long = 8_000

        /** The same light check the web's email field does; the server decides the rest. */
        fun looksLikeEmail(text: String): Boolean {
            val at = text.indexOf('@')
            return at > 0 && at == text.lastIndexOf('@') && text.indexOf('.', at) > at + 1 && !text.endsWith('.') && text.none { it.isWhitespace() }
        }
    }
}
