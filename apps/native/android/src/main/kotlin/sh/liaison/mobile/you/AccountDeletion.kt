// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.you

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.WorkspaceDeletionTiming
import sh.liaison.core.auth.AccountDeletion
import sh.liaison.core.auth.SignIn
import sh.liaison.mobile.R

/**
 * The deletion calls of one server (S15): the emailed step-up code, then the delete; or the
 * account's password instead of the code, when the profile allows it.
 */
interface AccountDeleter {
    /** Emails the code (purpose `account_delete`); answers the demo code a demo server shows. */
    suspend fun requestCode(): String?

    suspend fun deleteAccount(code: String): AccountDeletion

    suspend fun deleteWorkspaceAndAccount(code: String): AccountDeletion

    suspend fun deleteAccountWithPassword(password: String): AccountDeletion

    suspend fun deleteWorkspaceAndAccountWithPassword(password: String): AccountDeletion
}

/** [AccountDeleter] on the core's [SignIn]; the core forgets the session after a delete. */
class CoreAccountDeleter(private val signIn: SignIn) : AccountDeleter {
    override suspend fun requestCode(): String? = signIn.requestDeletionCode().demoCode

    override suspend fun deleteAccount(code: String): AccountDeletion = signIn.deleteAccount(code)

    override suspend fun deleteWorkspaceAndAccount(code: String): AccountDeletion = signIn.deleteWorkspaceAndAccount(code)

    override suspend fun deleteAccountWithPassword(password: String): AccountDeletion = signIn.deleteAccountWithPassword(password)

    override suspend fun deleteWorkspaceAndAccountWithPassword(password: String): AccountDeletion =
        signIn.deleteWorkspaceAndAccountWithPassword(password)
}

/** The notice shown over sign-in once the account is gone. */
data class DeletionNotice(val host: String, val outcome: AccountDeletion)

enum class DeletionMode { ACCOUNT, WORKSPACE }

enum class DeletionStep {
    /** What is deleted and when; "Email me a code". */
    INTRO,

    /** The code was sent: enter it. */
    CODE,

    /** The person chose to confirm with the account's password instead of a code. */
    PASSWORD,

    /** The last admin with other members: the way out, nothing else to do here. */
    LAST_ADMIN,
}

data class DeletionUi(
    val mode: DeletionMode = DeletionMode.ACCOUNT,
    val step: DeletionStep = DeletionStep.INTRO,
    /** The workspace deletion's timing on this server, from its SOLE_MEMBER refusal. */
    val workspaceTiming: WorkspaceDeletionTiming? = null,
    val working: Boolean = false,
    /** The sentence under the field (a string resource), or null. */
    val error: Int? = null,
    val demoCode: String? = null,
    val code: String = "",
    /** Never saved across a process death. */
    val password: String = "",
) {
    /** Never prints the password (a log line or crash report must not carry it). */
    override fun toString(): String =
        "DeletionUi(mode=$mode, step=$step, workspaceTiming=$workspaceTiming, working=$working, error=$error, demoCode=$demoCode, code=$code, password=${if (password.isEmpty()) "" else "***"})"

    /** Six digits typed (or a password, on the password step) and nothing running. */
    val canDelete: Boolean
        get() = !working && if (step == DeletionStep.PASSWORD) password.isNotEmpty() else code.count { it.isDigit() } == 6

    /** What survives a process death (rememberSaveable): where the flow was, and the code (never the password). */
    fun saved(): List<String> = listOf(
        mode.name,
        step.name,
        code,
        when (val t = workspaceTiming) {
            is WorkspaceDeletionTiming.Deferred -> t.afterDays.toString()
            WorkspaceDeletionTiming.Immediate -> "0"
            null -> ""
        },
    )

    companion object {
        fun restored(saved: List<String>): DeletionUi? = runCatching {
            DeletionUi(
                mode = DeletionMode.valueOf(saved[0]),
                step = DeletionStep.valueOf(saved[1]),
                code = saved[2],
                workspaceTiming = saved[3].toIntOrNull()?.let { if (it > 0) WorkspaceDeletionTiming.Deferred(it) else WorkspaceDeletionTiming.Immediate },
            )
        }.getOrNull()
    }
}

/** How a refused delete reads (server codes from account-delete.ts). */
sealed interface Refusal {
    /** Delete the workspace instead, with the timing the server stated (null: it did not). */
    data class SoleMember(val timing: WorkspaceDeletionTiming?) : Refusal

    data object LastAdmin : Refusal

    data object NotSoleMember : Refusal

    /** The server refuses this account's password (the profile changed): back to the code. */
    data object CodeOnly : Refusal

    data class Message(val res: Int) : Refusal
}

fun refusalOf(error: ApiError): Refusal = when {
    error is ApiError.Http && error.status == 409 && error.code == "SOLE_MEMBER" -> Refusal.SoleMember(error.workspaceDeletion)
    error is ApiError.Http && error.status == 409 && error.code == "LAST_ADMIN" -> Refusal.LastAdmin
    error is ApiError.Http && error.status == 409 && error.code == "NOT_SOLE_MEMBER" -> Refusal.NotSoleMember
    error is ApiError.Http && error.code == "OPERATOR_ORG" -> Refusal.Message(R.string.native_account_operatorOrg)
    error is ApiError.Http && error.code == "WORKSPACE_BUSY" -> Refusal.Message(R.string.native_account_busy)
    error is ApiError.Http && error.code == "WORKSPACE_CLOSE_UNAVAILABLE" -> Refusal.Message(R.string.native_account_closeUnavailable)
    error is ApiError.Http && error.status == 422 && error.code == "STEP_UP_CODE_VOIDED" -> Refusal.Message(R.string.kernel_deleteAccount_tooManyWrong)
    error is ApiError.Http && (error.status == 422 || error.status == 400) -> Refusal.Message(R.string.kernel_deleteAccount_wrongCode)
    error is ApiError.RateLimited -> Refusal.Message(rateLimitedRes(error))
    error is ApiError.Offline -> Refusal.Message(R.string.native_account_offline)
    else -> Refusal.Message(R.string.kernel_deleteAccount_failed)
}

/** A refused password: wrong (422/400) or locked by the sign-in's limits (429); the rest as for a code. */
fun passwordRefusalOf(error: ApiError): Refusal = when {
    error is ApiError.Http && error.status == 409 -> refusalOf(error)
    error is ApiError.Http && error.status == 400 -> Refusal.CodeOnly
    error is ApiError.Http && error.status == 422 -> Refusal.Message(R.string.kernel_deleteAccount_wrongPassword)
    error is ApiError.RateLimited -> Refusal.Message(R.string.kernel_deleteAccount_passwordLocked)
    else -> refusalOf(error)
}

/** The day's wrong-code ceiling says "tomorrow"; any other limit "an hour". */
fun rateLimitedRes(error: ApiError.RateLimited): Int =
    if (error.code == "STEP_UP_CODES_EXHAUSTED") R.string.native_account_tooManyWrongToday else R.string.kernel_deleteAccount_tooManyAttempts

/**
 * You > Security > Delete my account (S15, Play account deletion policy): explain, email a
 * code, enter it, confirm once, delete. The sole member moves to "delete this workspace and
 * my account" with the same code (the server refuses before it spends the code).
 */
class AccountDeletionModel(
    val host: String,
    /** The account's address, or "" when no profile is loaded (the screen then says "your email address"). */
    val email: String,
    private val deleter: AccountDeleter,
    private val scope: CoroutineScope,
    private val isOffline: () -> Boolean,
    private val onDeleted: (AccountDeletion) -> Unit,
    /** The delete went out but no answer came back: the app checks whether the session still exists. */
    private val onUnconfirmed: () -> Unit = {},
    /** The profile says this account may confirm with its password: offered beside the code. */
    passwordOffered: Boolean = false,
) {
    /** Set when the server refused the password path (the profile changed since it loaded). */
    private var passwordRefused = false

    /** Offered beside the code: the profile allows it and the server has not refused it. */
    val passwordOffered: Boolean get() = offeredByProfile && !passwordRefused
    private val offeredByProfile = passwordOffered

    private val _state = MutableStateFlow(DeletionUi())
    val state: StateFlow<DeletionUi> = _state.asStateFlow()

    /** Back where a process death left the flow (nothing running). */
    fun restore(saved: List<String>) {
        // A password step comes back only while the profile still offers it.
        DeletionUi.restored(saved)?.let { ui ->
            _state.value = if (ui.step == DeletionStep.PASSWORD && !passwordOffered) ui.copy(step = DeletionStep.INTRO) else ui
        }
    }

    fun setCode(code: String) = _state.update { it.copy(code = code.filter { c -> c.isDigit() }.take(6)) }

    fun setPassword(password: String) = _state.update { it.copy(password = password) }

    /** The password instead of a code (only when [passwordOffered]). */
    fun usePassword() {
        if (!passwordOffered) return
        _state.update { it.copy(step = DeletionStep.PASSWORD, error = null) }
    }

    /** Back to the emailed code from the password step. */
    fun useCode() = _state.update { it.copy(step = DeletionStep.INTRO, password = "", error = null) }

    fun sendCode() {
        if (_state.value.working) return
        if (isOffline()) return _state.update { it.copy(error = R.string.native_account_offline) }
        _state.update { it.copy(working = true) }
        scope.launch {
            try {
                val demo = deleter.requestCode()
                _state.update { it.copy(working = false, step = DeletionStep.CODE, demoCode = demo, error = null) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                val res = when (e) {
                    is ApiError.Offline -> R.string.native_account_offline
                    is ApiError.RateLimited -> rateLimitedRes(e)
                    else -> R.string.kernel_deleteAccount_sendFailed
                }
                _state.update { it.copy(working = false, error = res) }
            }
        }
    }

    /** The delete, after the person confirmed it once. */
    fun delete() {
        val now = _state.value
        if (!now.canDelete) return
        if (isOffline()) return _state.update { it.copy(error = R.string.native_account_offline) }
        _state.update { it.copy(working = true) }
        scope.launch {
            try {
                val byPassword = now.step == DeletionStep.PASSWORD
                val outcome = when (now.mode) {
                    DeletionMode.ACCOUNT ->
                        if (byPassword) deleter.deleteAccountWithPassword(now.password) else deleter.deleteAccount(now.code)
                    DeletionMode.WORKSPACE ->
                        if (byPassword) deleter.deleteWorkspaceAndAccountWithPassword(now.password) else deleter.deleteWorkspaceAndAccount(now.code)
                }
                _state.update { it.copy(working = false, error = null) }
                onDeleted(outcome)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError.Offline) {
                // The delete may have reached the server and only its answer got lost.
                _state.update { it.copy(working = false, error = R.string.native_account_checkDeleted) }
                onUnconfirmed()
            } catch (e: ApiError) {
                apply(if (now.step == DeletionStep.PASSWORD) passwordRefusalOf(e) else refusalOf(e))
            }
        }
    }

    private fun apply(refusal: Refusal) = _state.update {
        when (refusal) {
            // Same code: the refusal came before the server checked it.
            is Refusal.SoleMember -> it.copy(working = false, mode = DeletionMode.WORKSPACE, workspaceTiming = refusal.timing, error = null)
            Refusal.LastAdmin -> it.copy(working = false, step = DeletionStep.LAST_ADMIN, error = null)
            Refusal.NotSoleMember -> it.copy(working = false, mode = DeletionMode.ACCOUNT, error = R.string.kernel_deleteAccount_failed)
            Refusal.CodeOnly -> {
                passwordRefused = true
                it.copy(working = false, step = DeletionStep.INTRO, password = "", error = R.string.kernel_deleteAccount_codeOnly)
            }
            is Refusal.Message -> it.copy(working = false, error = refusal.res)
        }
    }
}
