// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

/**
 * Default test tags of the kit's components. A screen passes its own tag
 * (e.g. "threads.row.<id>") when it shows several of one kind; the tags
 * double as UI Automator resource ids once the app root sets
 * `testTagsAsResourceId`. Names match the iOS kit's accessibility identifiers.
 */
object KitTags {
    const val LIST_ROW = "kit.listRow"
    const val LIST_ROW_UNREAD = "kit.listRow.unread"
    const val LIST_ROW_BADGE = "kit.listRow.badge"
    const val SECTION_HEADER = "kit.sectionHeader"
    const val EMPTY_STATE = "kit.emptyState"
    const val EMPTY_STATE_ACTION = "kit.emptyState.action"
    const val OFFLINE_BANNER = "kit.offlineBanner"
    const val WORKSPACE_UNREACHABLE = "kit.workspaceUnreachable"
    const val WORKSPACE_UNREACHABLE_RETRY = "kit.workspaceUnreachable.retry"
    const val ERROR_STATE = "kit.errorState"
    const val ERROR_STATE_RETRY = "kit.errorState.retry"
    const val APPROVAL_CARD = "kit.approvalCard"
    const val APPROVAL_APPROVE = "kit.approvalCard.approve"
    const val APPROVAL_DENY = "kit.approvalCard.deny"
    const val APPROVAL_EDIT = "kit.approvalCard.edit"
    const val APPROVAL_DENY_CONFIRM = "kit.approvalCard.denyConfirm"
    const val APPROVAL_DENY_CANCEL = "kit.approvalCard.denyCancel"
    const val TOOL_CALL_CARD = "kit.toolCallCard"
    const val TOOL_CALL_TOGGLE = "kit.toolCallCard.toggle"
    const val THINKING_BLOCK = "kit.thinkingBlock"
    const val THINKING_TOGGLE = "kit.thinkingBlock.toggle"
    const val AVATAR = "kit.avatar"
    const val TOAST = "kit.toast"
    const val TOAST_ACTION = "kit.toast.action"
    const val TOAST_DISMISS = "kit.toast.dismiss"
    const val PRIMARY_BUTTON = "kit.primaryButton"
    const val SECONDARY_BUTTON = "kit.secondaryButton"
    const val COMPOSER = "kit.composer"
    const val COMPOSER_FIELD = "kit.composer.field"
    const val COMPOSER_SEND = "kit.composer.send"
    const val COMPOSER_ATTACH = "kit.composer.attach"
}
