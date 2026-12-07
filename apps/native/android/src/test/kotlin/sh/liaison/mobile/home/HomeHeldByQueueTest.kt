// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.home

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.approvals.DecisionKind
import sh.liaison.core.approvals.DecisionQueue
import sh.liaison.core.contract.ListScopeRequestsDataItem
import sh.liaison.mobile.agent.ApprovalsState
import sh.liaison.mobile.agent.heldByQueue
import sh.liaison.mobile.app.AttentionDecision
import sh.liaison.mobile.app.AttentionRow
import sh.liaison.core.routing.Destination

/**
 * Home's "N need you now" counts approvals the way iOS does (P8-F81): the feed lists every
 * approval row, including requests waiting on other people, so while the Approvals list (the
 * requests this person can decide) could be read, those rows leave Home and count once, as the
 * list's own count. Android said "180 need you now" where iOS said 67 for the same person.
 */
class HomeHeldByQueueTest {
    private fun row(id: String, kind: String = "x", app: String = "tickets", urgency: Double = 10.0, decision: AttentionDecision? = null, entity: String = "ticket") =
        AttentionRow(id, "row $id", app, "2026-12-07T09:00:00Z", Destination.Home, kind, entity, "e-$id", urgency, decision)

    private fun access(id: String) =
        ListScopeRequestsDataItem(
            createdAt = "2026-12-07T09:00:00Z",
            id = id,
            orgId = "org",
            requestedBy = "u2",
            requestedByType = "user",
            requestedScopes = listOf("tickets:tickets:read"),
            status = "pending",
            targetUserId = "u2",
            updatedAt = "2026-12-07T09:00:00Z",
        )

    private val feed = listOf(
        // Mine: the inline card's decision.
        row("mine", kind = "approval_pending", app = "kernel", entity = "approval_request", decision = AttentionDecision("ap1", "h1")),
        // Waiting on someone else: an approval row with no decision for this person.
        row("theirs1", kind = "approval_pending", app = "kernel", entity = "approval_request"),
        row("theirs2", kind = "approval_request", app = "kernel", entity = "approval_request"),
        row("scope", kind = "scope_request", app = "kernel", entity = "scope_request"),
        row("run", kind = "routine_mailbox_wait", app = "kernel"),
        row("hot", urgency = 80.0),
        row("t1"),
    )

    @Test
    fun theQueueHoldsApprovalsAndAccessRequestsAndCountsOnlyItsOwnList() {
        val s = HomeSections.of(feed, held = 2)
        assertEquals("a run waiting on the person stays a decision row", listOf("run"), s.decisions.map { it.id })
        assertEquals(listOf("hot"), s.alerts.map { it.id })
        assertEquals("the run, the alert and the queue's two", 4, s.needsCount)
        assertTrue(s.has(HomeSlice.NEEDS_YOU))
        assertTrue("no approval row is listed twice", s.rows(null).none(HomeSections::isHeldByQueue))
    }

    @Test
    fun anEmptyQueueStillCountsNoRequestWaitingOnSomeoneElse() {
        val s = HomeSections.of(feed.filter { it.kind.startsWith("approval") }, held = 0)
        assertEquals(0, s.needsCount)
        assertTrue(s.isEmpty)
    }

    @Test
    fun whileTheQueueCannotBeReadEveryRowStays() {
        val s = HomeSections.of(feed, held = null)
        assertEquals(listOf("mine", "theirs1", "theirs2", "scope", "run").sorted(), s.decisions.map { it.id }.sorted())
        assertEquals(6, s.needsCount)
    }

    @Test
    fun heldIsTheApprovalsListCountAndNullUntilItIsRead() {
        assertNull("not loaded yet", heldByQueue(ApprovalsState(), emptySet()))
        val loaded = ApprovalsState(approvals = emptyList(), access = listOf(access("s1"), access("s2")), loading = false)
        assertEquals(2, heldByQueue(loaded, emptySet()))
        assertEquals("a decision being sent no longer waits", 1, heldByQueue(loaded, setOf(DecisionQueue.keyOf(DecisionKind.SCOPE_REQUEST, "s1"))))
        assertNull("a failed load keeps the rows", heldByQueue(loaded.copy(failed = true), emptySet()))
    }
}
