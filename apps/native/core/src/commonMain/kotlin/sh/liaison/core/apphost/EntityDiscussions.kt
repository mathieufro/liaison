// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import kotlin.coroutines.cancellation.CancellationException
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.OpenEntityDiscussionRequest

/**
 * Opens a record's discussion (a frame's discussion anchor, host API 1.6; the web draws the
 * EntityDiscussionPanel over it): POST /api/threads/entity-discussion answers its thread,
 * created the first time, with the caller enrolled. Who may open it is the server's call
 * (the record seen under the caller's own access); the phone then shows the thread screen.
 */
class EntityDiscussions(private val api: LiaisonApi) {
    @Throws(ApiError::class, CancellationException::class)
    suspend fun open(anchor: DiscussionAnchor): DiscussionOpen = try {
        DiscussionOpen.Thread(
            api.openEntityDiscussion(
                OpenEntityDiscussionRequest(app = anchor.app, entityId = anchor.entityId, entityType = anchor.entityType),
            ).threadId,
        )
    } catch (e: ApiError.Http) {
        when (e.status) {
            404 -> DiscussionOpen.Refused(DiscussionProblem.NOT_VISIBLE)
            422 -> DiscussionOpen.Refused(DiscussionProblem.NOT_DECLARED)
            403 -> DiscussionOpen.Refused(DiscussionProblem.NOT_VISIBLE)
            else -> throw e
        }
    }
}

sealed interface DiscussionOpen {
    data class Thread(val threadId: String) : DiscussionOpen

    data class Refused(val problem: DiscussionProblem) : DiscussionOpen
}

enum class DiscussionProblem(val key: String) {
    /** The record is gone or not visible to the caller (nothing was created). */
    NOT_VISIBLE("native.discussion.notVisible"),
    /** That kind of record holds no discussion. */
    NOT_DECLARED("native.discussion.notDeclared"),
}
