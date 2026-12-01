-- SPDX-License-Identifier: FSL-1.1-ALv2
-- expand-only
-- A call's transcript and its summary are two Knowledge documents in the organization's
-- "Call transcripts" folder (calls/call-documents.ts). `calls.document_id` stays the
-- transcript document; `summary_document_id` is the summary document (null when the call has
-- no summary). `documents_at` is when the finaliser wrote both in this shape: the calls sweep
-- rewrites, a few at a time, every finalised call with a document and no `documents_at` (the
-- calls finalised before this release, whose single document held both), then stamps it.
--
-- Two nullable columns the previous release neither reads nor writes: every statement
-- re-runnable.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE kernel.calls ADD COLUMN IF NOT EXISTS summary_document_id uuid;
--> statement-breakpoint
ALTER TABLE kernel.calls ADD COLUMN IF NOT EXISTS documents_at timestamptz;
--> statement-breakpoint
-- index-build: kernel.calls 10000 50ms
CREATE INDEX IF NOT EXISTS calls_documents_pending_idx ON kernel.calls (finalised_at)
  WHERE document_id IS NOT NULL AND documents_at IS NULL;
