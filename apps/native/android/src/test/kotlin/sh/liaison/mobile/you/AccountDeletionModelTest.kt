// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.you

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.WorkspaceDeletionTiming
import sh.liaison.core.auth.AccountDeletion
import sh.liaison.mobile.R

class FakeDeleter : AccountDeleter {
    var demo: String? = null
    var sendError: ApiError? = null
    var accountAnswer: () -> AccountDeletion = { AccountDeletion.AccountDeleted }
    var workspaceAnswer: () -> AccountDeletion = { AccountDeletion.WorkspaceDeleting }
    val sent = mutableListOf<Unit>()
    val accountCodes = mutableListOf<String>()
    val workspaceCodes = mutableListOf<String>()

    override suspend fun requestCode(): String? {
        sendError?.let { throw it }
        sent += Unit
        return demo
    }

    override suspend fun deleteAccount(code: String): AccountDeletion {
        accountCodes += code
        return accountAnswer()
    }

    override suspend fun deleteWorkspaceAndAccount(code: String): AccountDeletion {
        workspaceCodes += code
        return workspaceAnswer()
    }

    val accountPasswords = mutableListOf<String>()
    val workspacePasswords = mutableListOf<String>()

    override suspend fun deleteAccountWithPassword(password: String): AccountDeletion {
        accountPasswords += password
        return accountAnswer()
    }

    override suspend fun deleteWorkspaceAndAccountWithPassword(password: String): AccountDeletion {
        workspacePasswords += password
        return workspaceAnswer()
    }
}

fun http(status: Int, code: String?, timing: WorkspaceDeletionTiming? = null) = ApiError.Http(status, code, "refused", null, timing)

@OptIn(ExperimentalCoroutinesApi::class)
class AccountDeletionModelTest {
    private val deleter = FakeDeleter()
    private var offline = false
    private val outcomes = mutableListOf<AccountDeletion>()
    private var unconfirmed = 0

    private fun kotlinx.coroutines.test.TestScope.model(host: String = "acme.example.com", passwordOffered: Boolean = false) = AccountDeletionModel(
        host = host,
        email = "ada@acme.example",
        deleter = deleter,
        scope = kotlinx.coroutines.CoroutineScope(UnconfinedTestDispatcher(testScheduler)),
        isOffline = { offline },
        onDeleted = { outcomes += it },
        onUnconfirmed = { unconfirmed++ },
        passwordOffered = passwordOffered,
    )

    @Test
    fun theAccountPasswordDeletesInsteadOfACodeWhenOffered() = runTest {
        val m = model(passwordOffered = true)
        m.usePassword()
        assertEquals(DeletionStep.PASSWORD, m.state.value.step)
        assertFalse(m.state.value.canDelete)
        m.setPassword("correct horse")
        assertTrue(m.state.value.canDelete)
        m.delete()
        assertEquals(listOf("correct horse"), deleter.accountPasswords)
        assertTrue("no code was sent", deleter.sent.isEmpty())
        assertEquals(listOf<AccountDeletion>(AccountDeletion.AccountDeleted), outcomes)
        // The password never survives a process death.
        assertFalse(m.state.value.saved().contains("correct horse"))
    }

    @Test
    fun noPasswordStepWhenTheProfileDoesNotOfferIt() = runTest {
        val m = model()
        m.usePassword()
        assertEquals(DeletionStep.INTRO, m.state.value.step)
    }

    @Test
    fun aWrongOrLockedPasswordSaysSoAndTheCodeIsStillThere() = runTest {
        val m = model(passwordOffered = true)
        m.usePassword()
        m.setPassword("nope")
        deleter.accountAnswer = { throw http(422, null) }
        m.delete()
        assertEquals(R.string.kernel_deleteAccount_wrongPassword, m.state.value.error)
        deleter.accountAnswer = { throw ApiError.RateLimited(60, null) }
        m.delete()
        assertEquals(R.string.kernel_deleteAccount_passwordLocked, m.state.value.error)
        m.useCode()
        assertEquals(DeletionStep.INTRO, m.state.value.step)
        assertEquals("", m.state.value.password)
        assertTrue(outcomes.isEmpty())
    }

    @Test
    fun aPasswordTheServerRefusesForThisAccountGoesBackToTheCode() = runTest {
        val m = model(passwordOffered = true)
        m.usePassword()
        m.setPassword("x")
        deleter.accountAnswer = { throw http(400, null) }
        m.delete()
        assertEquals(DeletionStep.INTRO, m.state.value.step)
        assertEquals(R.string.kernel_deleteAccount_codeOnly, m.state.value.error)
        assertFalse(m.passwordOffered)
        assertEquals("", m.state.value.password)
    }

    @Test
    fun aRestoredPasswordStepNeedsTheProfileToStillOfferIt() = runTest {
        val saved = DeletionUi(step = DeletionStep.PASSWORD).saved()
        val m = model(passwordOffered = false)
        m.restore(saved)
        assertEquals(DeletionStep.INTRO, m.state.value.step)
        assertFalse(DeletionUi(password = "correct horse").toString().contains("correct horse"))
    }

    @Test
    fun theSoleMemberMovesToTheWorkspaceWithTheSamePassword() = runTest {
        val m = model(passwordOffered = true)
        m.usePassword()
        m.setPassword("correct horse")
        deleter.accountAnswer = { throw http(409, "SOLE_MEMBER", WorkspaceDeletionTiming.Immediate) }
        m.delete()
        assertEquals(DeletionMode.WORKSPACE, m.state.value.mode)
        m.delete()
        assertEquals(listOf("correct horse"), deleter.workspacePasswords)
    }

    @Test
    fun theCodeIsSentOnlyWhenAskedThenTheAccountIsDeletedWithIt() = runTest {
        val m = model()
        assertEquals(DeletionStep.INTRO, m.state.value.step)
        assertTrue("no code without the person asking", deleter.sent.isEmpty())
        m.sendCode()
        assertEquals(DeletionStep.CODE, m.state.value.step)
        assertFalse(m.state.value.canDelete)
        m.setCode("12 34 56")
        assertTrue(m.state.value.canDelete)
        m.delete()
        assertEquals(listOf("123456"), deleter.accountCodes)
        assertEquals(listOf<AccountDeletion>(AccountDeletion.AccountDeleted), outcomes)
    }

    @Test
    fun theSoleMemberMovesToWorkspaceDeletionWithTheSameCode() = runTest {
        deleter.accountAnswer = { throw http(409, "SOLE_MEMBER", WorkspaceDeletionTiming.Deferred(30)) }
        deleter.workspaceAnswer = { AccountDeletion.WorkspaceClosed("2026-12-30T10:00:00.000Z") }
        val m = model(host = "acme.liaison.sh")
        m.sendCode()
        m.setCode("123456")
        m.delete()
        assertEquals(DeletionMode.WORKSPACE, m.state.value.mode)
        assertEquals(WorkspaceDeletionTiming.Deferred(30), m.state.value.workspaceTiming)
        assertNull(m.state.value.error)
        assertEquals("the code was not spent by the refusal", "123456", m.state.value.code)
        assertTrue(outcomes.isEmpty())
        m.delete()
        assertEquals(listOf("123456"), deleter.workspaceCodes)
        assertEquals(listOf<AccountDeletion>(AccountDeletion.WorkspaceClosed("2026-12-30T10:00:00.000Z")), outcomes)
    }

    /** P2Y-1: the timing is the server's, whatever the host: a self-hosted `*.liaison.sh` box deletes at once. */
    @Test
    fun theWorkspaceTimingComesFromTheServerNotTheHost() = runTest {
        deleter.accountAnswer = { throw http(409, "SOLE_MEMBER", WorkspaceDeletionTiming.Immediate) }
        val m = model(host = "demo.liaison.sh")
        m.sendCode()
        m.setCode("123456")
        m.delete()
        assertEquals(DeletionMode.WORKSPACE, m.state.value.mode)
        assertEquals(WorkspaceDeletionTiming.Immediate, m.state.value.workspaceTiming)
    }

    @Test
    fun aLostAnswerAsksToCheckAndStartsTheSessionCheck() = runTest {
        deleter.accountAnswer = { throw ApiError.Offline(null, null) }
        val m = model()
        m.sendCode()
        m.setCode("123456")
        m.delete()
        assertEquals(R.string.native_account_checkDeleted, m.state.value.error)
        assertEquals(1, unconfirmed)
        assertTrue(outcomes.isEmpty())
    }

    @Test
    fun theFlowComesBackWhereItWasAfterAProcessDeath() = runTest {
        deleter.accountAnswer = { throw http(409, "SOLE_MEMBER", WorkspaceDeletionTiming.Deferred(30)) }
        val first = model()
        first.sendCode()
        first.setCode("123456")
        first.delete()
        val saved = first.state.value.saved()
        val again = model()
        again.restore(saved)
        assertEquals(DeletionStep.CODE, again.state.value.step)
        assertEquals(DeletionMode.WORKSPACE, again.state.value.mode)
        assertEquals("123456", again.state.value.code)
        assertEquals(WorkspaceDeletionTiming.Deferred(30), again.state.value.workspaceTiming)
    }

    @Test
    fun theLastAdminWithMembersIsShownTheWayOut() = runTest {
        deleter.accountAnswer = { throw http(409, "LAST_ADMIN") }
        val m = model()
        m.sendCode()
        m.setCode("123456")
        m.delete()
        assertEquals(DeletionStep.LAST_ADMIN, m.state.value.step)
        assertTrue(outcomes.isEmpty())
    }

    @Test
    fun aWrongCodeKeepsTheScreenAndSaysSo() = runTest {
        deleter.accountAnswer = { throw http(422, null) }
        val m = model()
        m.sendCode()
        m.setCode("000000")
        m.delete()
        assertEquals(R.string.kernel_deleteAccount_wrongCode, m.state.value.error)
        assertEquals(DeletionStep.CODE, m.state.value.step)
    }

    @Test
    fun offlineRefusesWithoutCallingTheServer() = runTest {
        offline = true
        val m = model()
        m.sendCode()
        assertEquals(R.string.native_account_offline, m.state.value.error)
        assertTrue(deleter.sent.isEmpty())
    }

    @Test
    fun theDemoCodeIsShown() = runTest {
        deleter.demo = "424242"
        val m = model()
        m.sendCode()
        assertEquals("424242", m.state.value.demoCode)
    }

    @Test
    fun refusalsReadAsSentencesNeverRawCodes() {
        assertEquals(Refusal.Message(R.string.native_account_busy), refusalOf(http(409, "WORKSPACE_BUSY")))
        assertEquals(Refusal.Message(R.string.native_account_operatorOrg), refusalOf(http(409, "OPERATOR_ORG")))
        assertEquals(Refusal.Message(R.string.native_account_closeUnavailable), refusalOf(http(503, "WORKSPACE_CLOSE_UNAVAILABLE")))
        assertEquals(Refusal.Message(R.string.kernel_deleteAccount_tooManyAttempts), refusalOf(ApiError.RateLimited(60, null)))
        assertEquals("the day's ceiling says tomorrow", Refusal.Message(R.string.native_account_tooManyWrongToday), refusalOf(ApiError.RateLimited(null, null, "STEP_UP_CODES_EXHAUSTED")))
        assertEquals(Refusal.Message(R.string.kernel_deleteAccount_tooManyWrong), refusalOf(http(422, "STEP_UP_CODE_VOIDED")))
        assertEquals(Refusal.SoleMember(null), refusalOf(http(409, "SOLE_MEMBER")))
        assertEquals(Refusal.Message(R.string.kernel_deleteAccount_failed), refusalOf(http(500, null)))
        assertEquals(Refusal.NotSoleMember, refusalOf(http(409, "NOT_SOLE_MEMBER")))
    }

    @Test
    fun termsAndPrivacyOpenTheRealPagesInTheDeviceLanguage() {
        assertEquals("https://liaison.sh/terms", ProductLinks.terms("en"))
        assertEquals("https://liaison.sh/fr/terms", ProductLinks.terms("fr"))
        assertEquals("https://liaison.sh/fr/privacy", ProductLinks.privacy("fr"))
    }
}
