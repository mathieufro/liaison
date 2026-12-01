-- SPDX-License-Identifier: FSL-1.1-ALv2
-- "Waiting more than 24 hours for a decision" reminders (`agent_notification` rows with
-- `metadata.routedReminder`) written before their request's end marked them read stayed unread
-- for good: Home hides them while nobody can decide the request, but the unread count and the
-- digest still counted them. Every such reminder whose request is decided, expired, cancelled or
-- withdrawn is marked read now, as the event of its end does for newer ones (translator.ts). A
-- request still waiting (pending, approving, deferred) keeps its reminder.
UPDATE kernel.attention_events e
   SET read_at = now()
 WHERE e.read_at IS NULL
   AND e.kind = 'agent_notification'
   AND e.metadata ? 'routedReminder'
   AND EXISTS (
     SELECT 1 FROM kernel.approval_requests a
      WHERE a.org_id = e.org_id
        AND a.id::text = e.metadata -> 'routedReminder' ->> 'approvalId'
        AND a.status NOT IN ('pending', 'approving', 'deferred')
   );
