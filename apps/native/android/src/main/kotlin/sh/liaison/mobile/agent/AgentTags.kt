// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

/** Test tags (UI Automator resource ids) of the agent and approval surfaces; the iOS ids match. */
object AgentTags {
    const val APPROVALS = "approvals.screen"
    const val ANSWER_SURFACE = "agent.answerSurface"
    const val APPROVALS_COUNT = "approvals.count"
    const val APPROVALS_SUMMARY = "approvals.summary"
    const val APPROVALS_EMPTY = "approvals.empty"
    const val APPROVALS_FAILED = "approvals.failed"
    const val HOME_QUEUE = "home.decisions"
    const val HOME_QUEUE_ALL = "home.decisions.all"
    const val APPROVALS_RETRY = "approvals.retry"
    const val APPROVALS_STALE = "approvals.stale"

    fun approval(id: String) = "approval.$id"
    fun approve(id: String) = "approval.$id.approve"
    fun edit(id: String) = "approval.$id.edit"
    fun deny(id: String) = "approval.$id.deny"
    fun details(id: String) = "approval.$id.details"
    fun readNew(id: String) = "approval.$id.readNew"
    fun failure(id: String) = "approval.$id.failure"
    fun step(id: String) = "approval.step.$id"

    const val DENY_SHEET = "approval.denySheet"
    const val DENY_REASON = "approval.denySheet.reason"
    const val DENY_SUBMIT = "approval.denySheet.submit"
    const val DENY_CANCEL = "approval.denySheet.cancel"

    const val EDIT_SCREEN = "approval.editScreen"
    const val EDIT_SAVE = "approval.editScreen.save"
    const val EDIT_CANCEL = "approval.editScreen.cancel"
    const val EDIT_ERROR = "approval.editScreen.error"
    const val EDIT_RELOAD = "approval.editScreen.reload"
    fun editField(field: String) = "approval.editScreen.field.$field"

    fun access(id: String) = "access.$id"
    fun grant(id: String) = "access.$id.grant"
    fun accessDeny(id: String) = "access.$id.deny"

    const val TOASTS = "decisionToasts"
    const val TOAST_UNDO_ALL = "decisionToasts.undoAll"
    const val TOAST_TOGGLE = "decisionToasts.toggle"
    fun toastRow(key: String) = "decisionToasts.row.$key"
    fun toastUndo(key: String) = "decisionToasts.undo.$key"
    fun toastAnnounce(key: String) = "decisionToasts.announce.$key"

    fun turn(key: String) = "agentTurn.$key"
    const val TURN_WORKING = "agentTurn.working"
    /** Every spinner of a turn (a live stage or the working line): F125, only the live one spins. */
    const val STAGE_SPINNER = "agentTurn.spinner"
    const val TURN_ERROR = "agentTurn.error"
    fun thinking(key: String) = "agentTurn.thinking.$key"
    fun tool(id: String) = "agentTurn.tool.$id"
    fun toolToggle(id: String) = "agentTurn.tool.$id.toggle"
    fun toolGroup(id: String) = "agentTurn.toolGroup.$id"

    fun secret(id: String) = "secretRequest.$id"
    fun secretField(id: String, name: String) = "secretRequest.$id.field.$name"
    fun secretSave(id: String) = "secretRequest.$id.save"
    fun secretCancel(id: String) = "secretRequest.$id.cancel"
    fun secretConnect(id: String) = "secretRequest.$id.connect"
    fun secretCopy(id: String) = "secretRequest.$id.copy"
    fun secretStatus(id: String) = "secretRequest.$id.status"
    fun secretTakeover(id: String) = "secretRequest.$id.takeover"
    fun secretTakeoverConfirm(id: String) = "secretRequest.$id.takeover.confirm"
    fun secretTakeoverCancel(id: String) = "secretRequest.$id.takeover.cancel"
    fun secretError(id: String) = "secretRequest.$id.error"
    fun secretReconnect(id: String) = "secretRequest.$id.reconnectToMove"

    fun draft(id: String) = "bugDraft.$id"
    fun draftSend(id: String) = "bugDraft.$id.send"
    fun draftDiscard(id: String) = "bugDraft.$id.discard"
    fun draftOpen(id: String) = "bugDraft.$id.open"
    fun draftStatus(id: String) = "bugDraft.$id.status"
    const val DRAFT_SHEET = "bugDraft.fullReport"
    const val DRAFT_SHEET_SEND = "bugDraft.fullReport.send"
}
